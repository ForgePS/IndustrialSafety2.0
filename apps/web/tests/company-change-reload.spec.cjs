/**
 * A page keeps the company it was opened for, and changing company loads a new one (docs/COMPANY_WRITE_GUARD.md). So
 * the rest of a save made of several requests can't go to the company that was opened in the meantime. When something
 * was typed or is still being saved, the person is warned before the company changes.
 *
 * Run from apps/web, after tests/setup-support-smoke.mjs (it puts the test employee in a second company):
 *   SMOKE_BASE_URL=http://localhost:3000 npx playwright test tests/company-change-reload.spec.cjs --reporter=line
 * For a build with BASEPATH=/v2, end the URL with /v2.
 */
const { execSync } = require('node:child_process')
const { randomBytes } = require('node:crypto')

const { test, expect } = require('@playwright/test')

const ROOT = (process.env.SMOKE_BASE_URL || 'http://localhost:3000').replace(/\/+$/, '')
const DB_CONTAINER = process.env.SUPABASE_DB_CONTAINER || 'supabase_db_forge-industrial-safety-2-0'
const HOME_ORG = '20000000-0000-4000-8000-000000000100'
const OUTSIDE_ORG = '30000000-0000-4000-8000-000000000100'
const OUTSIDE_NAME = 'Outside Tenant Smoke Test'
const ADMIN = '20000000-0000-4000-8000-000000000001'
const EMPLOYEE = '20000000-0000-4000-8000-000000000002'
const COOKIE = 'forge-active-organization'
const TAG = `PW-RELOAD ${Date.now().toString(36)}${Math.floor(Math.random() * 1000)}`
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64')

test.setTimeout(180000)
test.use({ serviceWorkers: 'block' })

const psql = sql =>
  execSync(`docker exec -i ${DB_CONTAINER} psql -U supabase_admin -d postgres -v ON_ERROR_STOP=1 -q -t -A`, { input: sql, stdio: ['pipe', 'pipe', 'pipe'] })
    .toString()
    .trim()

const granted = []

/** Lets the employees of both companies do this too, so an unguarded save really lands in the second one. */
const allow = keys => {
  const added = psql(`insert into public.forge_tenant_role_permissions (role_id, permission_id, allowed, scope, constraints)
    select r.id, p.id, true, 'organization', '{}' from public.forge_tenant_roles r, public.forge_permission_registry p
    where r.role_key = 'employee' and r.organization_id in ('${HOME_ORG}', '${OUTSIDE_ORG}') and p.permission_key in (${keys.map(key => `'${key}'`).join(',')})
    on conflict do nothing returning role_id || ' ' || permission_id;`)

  granted.push(...added.split('\n').filter(Boolean))
}

// Other tests check what employees can't do.
test.afterAll(() => {
  for (const pair of granted.splice(0)) {
    const [role, permission] = pair.split(' ')

    psql(`delete from public.forge_tenant_role_permissions where role_id = '${role}' and permission_id = '${permission}';`)
  }
})

const signIn = async page => {
  await page.goto(ROOT + '/auth/login')
  await page.locator('input[name="email"]').fill('user@forge2.local')
  await page.locator('input[name="password"]').fill('ForgeDev2!')
  await page.getByRole('button', { name: /Sign in to Forge Industrial Safety 2\.0/i }).click()
  await page.waitForURL(url => !url.pathname.includes('/auth/login'), { timeout: 60000 })
}

const box = page => page.locator('select[aria-label="Active company"]')
const dialogOf = page => page.getByRole('alertdialog')
const openNow = async page => (await page.context().cookies()).find(cookie => cookie.name === COOKIE)?.value
const files = count => Array.from({ length: count }, (_, index) => ({ name: `${TAG.replace(/\W/g, '-')}-${index + 1}.png`, mimeType: 'image/png', buffer: PNG }))
const visit = async (page, path) => {
  await page.goto(ROOT + path, { waitUntil: 'networkidle' })
  await expect(box(page)).toBeEnabled({ timeout: 45000 })
}

/** Marks the page in memory, so that a new page can be told from a redrawn one. */
const mark = page => page.evaluate(() => void (window.samePage = true))
const samePage = page => page.evaluate(() => Boolean(window.samePage))

const pickOutside = page => box(page).selectOption(OUTSIDE_ORG)
const carryOn = page => dialogOf(page).getByRole('button', { name: `Change to ${OUTSIDE_NAME}` }).click({ timeout: 15000 })

const opened = async page => {
  await expect(box(page)).toHaveValue(OUTSIDE_ORG, { timeout: 45000 })
  await expect(page.getByText('Page Not Found')).toHaveCount(0)
  await expect(dialogOf(page)).toHaveCount(0)
}

/** Keeps the answer to the first matching upload until `letGo`, and counts the uploads that got an answer. */
const holdFirst = async (page, pattern) => {
  const held = { answers: [] }
  const go = new Promise(resolve => (held.letGo = resolve))

  held.arrived = new Promise(resolve => {
    void page.route(pattern, async route => {
      if (route.request().method() !== 'POST' || route.request().headers()['next-action']) return route.continue()

      const first = !held.answers.length
      const response = await route.fetch()

      held.answers.push(response.status())

      if (first) {
        resolve()
        await go
      }

      await route.fulfill({ response }).catch(() => {})
    })
  })

  return held
}

const photosIn = () => psql(`select coalesce(string_agg(organization_id::text, ',' order by file_name), 'none') from public.forge_record_evidence where file_name like '${TAG.replace(/\W/g, '-')}-%' and resource_type = 'form_submission';`)

const fillTicket = async (page, subject, attached = 0) => {
  await visit(page, '/help-desk/tickets/new')
  await page.getByRole('radio', { name: /Technical Issue/ }).click()
  await page.getByRole('button', { name: 'Next' }).click()
  await page.locator('select').filter({ hasText: 'Not location-specific' }).selectOption('')
  await page.getByRole('button', { name: 'Next' }).click()
  await page.getByLabel('Subject').fill(subject)
  await page.getByLabel('What happened? What did you expect?').fill('Checking what a change of company does to a save.')
  if (attached) await page.locator('input[type="file"]').first().setInputFiles(files(attached))
}

const ticket = subject =>
  psql(`select coalesce(string_agg(t.organization_id::text || ' ' || (select count(*) from public.forge_support_attachments a where a.ticket_id = t.id), ','), 'none') from public.forge_support_tickets t where t.subject = '${subject}';`)

test.describe('a save made of several requests', () => {
  let formId

  test.beforeAll(() => {
    allow(['forms.view', 'forms.submit'])

    const schema = JSON.stringify({ fields: [{ id: 'note', label: 'Note', type: 'text' }, { id: 'pics', label: 'Pictures', type: 'photo' }] })

    formId = psql(`insert into public.forge_form_templates (organization_id, title, status, schema, current_version, created_by) values ('${HOME_ORG}', '${TAG}', 'active', '${schema}', 1, '${ADMIN}') returning id;`)
    psql(`insert into public.forge_form_template_versions (organization_id, template_id, version, title, schema, published_by) values ('${HOME_ORG}', '${formId}', 1, '${TAG}', '${schema}', '${ADMIN}');`)
  })

  test('form photos: changed during the first, the others don’t go to the other company', async ({ page }) => {
    await signIn(page)
    await visit(page, `/forms/fill/${formId}`)

    const held = await holdFirst(page, '**/forms/submissions/photos')

    await page.locator('[data-form-field="pics"] input[type="file"]').setInputFiles(files(3))
    await held.arrived
    await pickOutside(page)

    // Unfixed, the page is redrawn as "Page not found" with the upload still running, and the person goes on from there.
    const warned = dialogOf(page).filter({ hasText: 'still being saved' })
    const lost = page.getByRole('link', { name: 'Back to home page' })

    await expect(warned.or(lost).first()).toBeVisible({ timeout: 45000 })

    if (await warned.count()) {
      await expect(warned).toContainText('what has already gone through stays in Cypress Bend Rice Mill')
      expect(await openNow(page), 'nothing has changed yet').not.toBe(OUTSIDE_ORG)
      await carryOn(page)
    } else await lost.click()

    await expect(box(page)).toHaveValue(OUTSIDE_ORG, { timeout: 45000 })
    held.letGo()
    await page.waitForTimeout(3000)
    expect(photosIn()).toBe(HOME_ORG)
    await opened(page)
    expect(new URL(page.url()).pathname.endsWith('/dashboard'), 'the address named a form of the first company').toBe(true)
  })

  test('form photos: when the new page can’t be reached, the refused ones are asked about and can still be saved', async ({ page }) => {
    psql(`delete from public.forge_record_evidence where file_name like '${TAG.replace(/\W/g, '-')}-%';`)
    await signIn(page)
    await visit(page, `/forms/fill/${formId}`)

    const held = await holdFirst(page, '**/forms/submissions/photos')
    let drop
    const dropped = new Promise(resolve => (drop = resolve))

    await page.locator('[data-form-field="pics"] input[type="file"]').setInputFiles(files(3))
    await held.arrived
    await page.route('**/dashboard', async route => {
      if (route.request().method() !== 'GET') return route.continue()
      await dropped
      await route.abort()
    })
    const asked = page.waitForRequest(request => request.method() === 'GET' && request.url().endsWith('/dashboard'))

    await pickOutside(page)
    await carryOn(page)
    await asked
    held.letGo()
    await expect.poll(() => held.answers.length).toBeGreaterThan(1)
    expect(held.answers[1], 'refused while the page was being left').toBe(409)
    await page.waitForTimeout(500)
    drop()

    await expect(dialogOf(page).filter({ hasText: 'this part has not been saved' })).toBeVisible({ timeout: 20000 })
    await expect(dialogOf(page)).toHaveCount(1)
    await dialogOf(page).getByRole('button', { name: /^Go back to .* and save$/ }).click()
    await expect.poll(photosIn, { timeout: 45000 }).toBe([HOME_ORG, HOME_ORG, HOME_ORG].join(','))

    // Nothing is left hanging: the next change doesn't say that something is still being saved.
    await expect(box(page)).toBeEnabled({ timeout: 45000 })
    await page.waitForTimeout(1000)
    await pickOutside(page)
    await expect(dialogOf(page)).toContainText('haven’t saved will be lost', { timeout: 15000 })
    await expect(dialogOf(page)).not.toContainText('still being saved')
  })

  test('a ticket with three files: staying finishes it', async ({ page }) => {
    const subject = `${TAG} stay`

    await signIn(page)
    await fillTicket(page, subject, 3)
    await page.getByRole('button', { name: 'Next' }).click()

    const held = await holdFirst(page, '**/api/helpdesk/tickets/*/attachments')

    await page.getByRole('button', { name: 'Submit ticket' }).click()
    await held.arrived
    await pickOutside(page)
    await expect(dialogOf(page)).toContainText('still being saved', { timeout: 15000 })
    await dialogOf(page).getByRole('button', { name: /^Stay in / }).click()
    await expect(box(page)).toHaveValue(HOME_ORG)
    held.letGo()
    await page.waitForURL(/\/help-desk\/tickets\/[0-9a-f-]{36}/, { timeout: 60000 })
    expect(page.url()).not.toContain('upload_failed')
    expect(ticket(subject)).toBe(`${HOME_ORG} 3`)
    expect(await openNow(page)).not.toBe(OUTSIDE_ORG)
  })

  test('a ticket with three files: carrying on says what is left behind, and ends on a page of the other company', async ({ page }) => {
    const subject = `${TAG} cut`

    await signIn(page)
    await fillTicket(page, subject, 3)
    await page.getByRole('button', { name: 'Next' }).click()

    const held = await holdFirst(page, '**/api/helpdesk/tickets/*/attachments')

    await page.getByRole('button', { name: 'Submit ticket' }).click()
    await held.arrived
    await pickOutside(page)
    await expect(dialogOf(page)).toContainText('the rest won’t be saved', { timeout: 15000 })
    await carryOn(page)
    await opened(page)
    held.letGo()
    await page.waitForTimeout(2000)
    await opened(page)
    expect(ticket(subject)).toBe(`${HOME_ORG} 1`)
  })

  test('changed in another tab during the first file: going back sends only the rest', async ({ page }) => {
    const subject = `${TAG} rest`

    await signIn(page)
    await fillTicket(page, subject, 3)
    await page.getByRole('button', { name: 'Next' }).click()

    const held = await holdFirst(page, '**/api/helpdesk/tickets/*/attachments')

    await page.getByRole('button', { name: 'Submit ticket' }).click()
    await held.arrived

    // Another tab, which this page doesn't hear of, and then this page is redrawn for the other company.
    await page.context().addCookies([{ name: COOKIE, value: OUTSIDE_ORG, domain: new URL(ROOT).hostname, path: '/' }])
    await page.evaluate(() => window.next.router.refresh())
    await expect(page.locator(`[data-page-company="${OUTSIDE_ORG}"]`)).toBeAttached({ timeout: 45000 })
    held.letGo()

    await expect(dialogOf(page)).toContainText('this part has not been saved', { timeout: 30000 })
    await expect(dialogOf(page)).toContainText('is in Cypress Bend Rice Mill')
    expect(ticket(subject)).toBe(`${HOME_ORG} 1`)
    await dialogOf(page).getByRole('button', { name: /^Go back to .* and save$/ }).click()
    await page.waitForURL(/\/help-desk\/tickets\/[0-9a-f-]{36}/, { timeout: 60000 })
    expect(ticket(subject), 'one ticket, each file once').toBe(`${HOME_ORG} 3`)
  })
})

test.describe('changing company', () => {
  test('with something typed: staying keeps everything, carrying on opens a new page', async ({ page }) => {
    const subject = `${TAG} typed`

    await signIn(page)
    await fillTicket(page, subject)
    await mark(page)
    await pickOutside(page)
    await expect(dialogOf(page)).toContainText('typed or chose here and haven’t saved will be lost', { timeout: 15000 })
    await expect(dialogOf(page)).not.toContainText('still being saved')
    expect(await openNow(page)).not.toBe(OUTSIDE_ORG)
    await dialogOf(page).getByRole('button', { name: /^Stay in / }).click()
    await expect(dialogOf(page)).toHaveCount(0)
    await expect(box(page)).toHaveValue(HOME_ORG)
    await expect(page.getByLabel('Subject')).toHaveValue(subject)
    expect(await openNow(page)).not.toBe(OUTSIDE_ORG)
    expect(await samePage(page)).toBe(true)

    await pickOutside(page)
    await carryOn(page)
    await opened(page)
    expect(await samePage(page)).toBe(false)
    await expect(page.getByLabel('Subject')).toHaveCount(0)
    expect(ticket(subject)).toBe('none')
  })

  test('on an untouched form: no warning', async ({ page }) => {
    await signIn(page)
    await visit(page, '/corrective-actions/create')
    await pickOutside(page)
    await opened(page)
  })

  test('with nothing typed: no warning, and a new page at the same address', async ({ page }) => {
    await signIn(page)
    await visit(page, '/corrective-actions?view=open')
    await mark(page)
    await pickOutside(page)
    await expect(box(page)).toHaveValue(OUTSIDE_ORG, { timeout: 45000 })
    await expect.poll(() => samePage(page).catch(() => true), { timeout: 45000 }).toBe(false)
    await opened(page)
    expect(page.url()).toContain('/corrective-actions?view=open')
  })

  test('without a connection after the warning: the page and the text stay', async ({ page }) => {
    await signIn(page)
    await fillTicket(page, `${TAG} offline`)
    await pickOutside(page)
    await page.context().setOffline(true)
    await carryOn(page)
    await expect(dialogOf(page)).toContainText('couldn’t confirm', { timeout: 30000 })
    await page.context().setOffline(false)
    await expect(dialogOf(page)).toHaveCount(0, { timeout: 30000 })
    await expect(page.getByLabel('Subject')).toHaveValue(`${TAG} offline`)
    expect(await openNow(page)).not.toBe(OUTSIDE_ORG)
  })

  test('redrawn after a change in another tab: replaced when nothing was typed, asked about when something was', async ({ page }) => {
    const changeAndRedraw = async () => {
      await page.context().addCookies([{ name: COOKIE, value: OUTSIDE_ORG, domain: new URL(ROOT).hostname, path: '/' }])
      await page.evaluate(() => window.next.router.refresh())
    }

    await signIn(page)
    await fillTicket(page, `${TAG} redrawn`)
    await changeAndRedraw()
    await expect(dialogOf(page)).toContainText('This page was opened for Cypress Bend Rice Mill', { timeout: 45000 })
    await dialogOf(page).getByRole('button', { name: /^Go back to / }).click()
    await expect(dialogOf(page)).toHaveCount(0, { timeout: 45000 })
    await expect(box(page)).toHaveValue(HOME_ORG, { timeout: 45000 })
    await expect(page.getByLabel('Subject')).toHaveValue(`${TAG} redrawn`)

    await visit(page, '/corrective-actions')
    await mark(page)
    await changeAndRedraw()
    await expect.poll(() => samePage(page).catch(() => true), { timeout: 45000 }).toBe(false)
    await opened(page)
  })
})

test.describe('an address that names a record', () => {
  const TOKEN = randomBytes(24).toString('hex')
  const one = sql => psql(sql).split(/\s+/)[0]
  const block = state =>
    psql(`delete from public.forge_user_permission_overrides where organization_id = '${OUTSIDE_ORG}' and user_id = '${EMPLOYEE}' and permission_id = (select id from public.forge_permission_registry where permission_key = 'field.access');
      ${state ? `insert into public.forge_user_permission_overrides (organization_id, user_id, permission_id, override_state, scope) select '${OUTSIDE_ORG}', '${EMPLOYEE}', id, 'deny', null from public.forge_permission_registry where permission_key = 'field.access';` : ''}`)

  // One after the other: whether the person may use the Field app differs.
  test.describe.configure({ mode: 'serial' })

  test.beforeAll(() => {
    allow(['forms.view', 'forms.submit', 'field.access', 'inspections.view', 'inspections.create', 'inspections.edit', 'inspections.submit'])

    const location = one(`insert into public.locations (organization_id, name, code, country_code) values ('${OUTSIDE_ORG}', '${TAG} yard', '${TAG.slice(-8)}', 'US') returning id;`)
    const template = one(`insert into public.forge_inspection_templates (organization_id, name, inspection_type, is_active, created_by) values ('${OUTSIDE_ORG}', '${TAG} daily', 'general', true, '${EMPLOYEE}') returning id;`)

    psql(`insert into public.forge_inspection_template_items (organization_id, template_id, item_key, section_key, section_label, prompt, response_type, sort_order, is_required, finding_on)
      values ('${OUTSIDE_ORG}', '${template}', 'horn', 'general', 'General', 'Horn works', 'yes_no_na', 10, true, '{}');`)

    const asset = one(`insert into public.forge_assets (organization_id, asset_number, name, asset_type, status, location_id, created_by) values ('${OUTSIDE_ORG}', '${TAG.slice(-10)}', '${TAG} truck', 'equipment', 'active', '${location}', '${EMPLOYEE}') returning id;`)

    psql(`insert into public.forge_qr_codes (organization_id, qr_number, name, token, status, target_type, target_id, default_action, access_mode, action_config, created_by)
      values ('${OUTSIDE_ORG}', '${TAG.slice(-10)}', '${TAG} code', '${TOKEN}', 'active', 'asset', '${asset}', 'scan_menu', 'signed_in', '{"inspectionTemplates":{"daily":"${template}"}}', '${EMPLOYEE}');`)
  })

  test.afterAll(() => block(false))

  for (const [where, from, scanner, field] of [
    ['the Field app', '/field', '/field/scan', true],
    ['the full site', '/dashboard', '/scan', false]
  ]) {
    test(`${where}: an inspection started from the other company’s QR code stays open, and is saved there`, async ({ page }) => {
      psql(`delete from public.forge_inspections where organization_id = '${OUTSIDE_ORG}';`)
      block(!field)
      await signIn(page)
      await page.goto(ROOT + from, { waitUntil: 'networkidle' })
      await expect(page.locator(`[data-page-company="${HOME_ORG}"]`)).toBeAttached()
      await mark(page)

      // As the links and the camera do: without loading a new page.
      await page.evaluate(path => window.next.router.push(path), scanner)
      await page.locator('#qr-manual').fill(TOKEN)
      await page.getByTestId('qr-manual-entry').getByRole('button', { name: 'Open' }).click()
      await page.locator('a[href*="/inspect/daily"]').click()
      await page.getByTestId('scan-inspection-start').click()

      // It ends on a page of its own for that company.
      await expect.poll(() => samePage(page).catch(() => true), { timeout: 60000 }).toBe(false)
      await expect(page.locator(`[data-page-company="${OUTSIDE_ORG}"]`)).toBeAttached({ timeout: 45000 })
      await page.waitForLoadState('networkidle')

      const id = one(`select id from public.forge_inspections where organization_id = '${OUTSIDE_ORG}';`)

      expect(new URL(page.url()).pathname.endsWith(`${field ? '/field' : ''}/inspections/${id}`), page.url()).toBe(true)
      await expect(dialogOf(page)).toHaveCount(0)

      if (field) await page.getByRole('radio', { name: 'Yes', exact: true }).click()
      else {
        await page.getByRole('button', { name: 'Yes', exact: true }).click()
        await page.getByRole('button', { name: 'Save', exact: true }).click()
      }

      await expect
        .poll(() => psql(`select organization_id || ' ' || coalesce(response_value, '') from public.forge_inspection_items where inspection_id = '${id}';`), { timeout: 45000 })
        .toBe(`${OUTSIDE_ORG} yes`)
      await expect(dialogOf(page)).toHaveCount(0)
    })
  }

  for (const streamed of [false, true]) {
    test(`changed in another tab: a record that isn’t there gives the start page${streamed ? ', also when “not found” is answered with 200' : ''}`, async ({ page }) => {
      const form = one(`insert into public.forge_form_templates (organization_id, title, status, schema, current_version, created_by) values ('${HOME_ORG}', '${TAG} other', 'active', '{"fields":[{"id":"note","label":"Note","type":"text"}]}', 1, '${ADMIN}') returning id;`)

      psql(`insert into public.forge_form_template_versions (organization_id, template_id, version, title, schema, published_by) select organization_id, id, 1, title, schema, created_by from public.forge_form_templates where id = '${form}';`)
      await signIn(page)
      await visit(page, `/forms/fill/${form}`)
      await mark(page)

      const other = await page.context().newPage()

      await visit(other, '/dashboard')
      if (streamed) {
        await page.route(`**/forms/fill/${form}`, async route => {
          const response = await route.fetch()

          expect(response.status()).toBe(404)
          await route.fulfill({ status: 200, contentType: 'text/html', body: '<template data-dgst="NEXT_HTTP_ERROR_FALLBACK;404"></template>' })
        })
      }

      await pickOutside(other)
      await dialogOf(page).getByRole('button', { name: `Go to ${OUTSIDE_NAME}` }).click({ timeout: 45000 })
      await opened(page)
      expect(new URL(page.url()).pathname.endsWith('/dashboard'), page.url()).toBe(true)
      expect(await samePage(page)).toBe(false)
    })
  }
})

/**
 * How many sanitation photos a company has in this folder: rows in Supabase Storage, or objects in S3 off Supabase
 * (FORGE_STORAGE_PROVIDER=s3, keys <prefix><bucket>/<path>).
 */
const storedPhotos = async (organization, folder) => {
  const path = `${organization}/${folder}/`

  if (process.env.FORGE_STORAGE_PROVIDER !== 's3') {
    return Number(psql(`select count(*) from storage.objects where bucket_id = 'forge-sanitation' and name like '${path}%';`))
  }

  const { S3Client, ListObjectsV2Command } = require('@aws-sdk/client-s3')
  const client = new S3Client({ region: process.env.AWS_REGION || 'us-east-1', endpoint: process.env.FORGE_S3_ENDPOINT || undefined, forcePathStyle: Boolean(process.env.FORGE_S3_ENDPOINT) })

  try {
    const listed = await client.send(new ListObjectsV2Command({ Bucket: process.env.FORGE_S3_BUCKET, Prefix: `${process.env.FORGE_S3_KEY_PREFIX || ''}forge-sanitation/${path}` }))

    // One page holds 1,000. Past that a new photo wouldn't change the count.
    expect(listed.IsTruncated, 'too many photos to count').toBe(false)

    return listed.KeyCount
  } finally {
    client.destroy()
  }
}

test.describe('photos that name no saved record', () => {
  test.beforeAll(() => allow(['sanitation.view', 'sanitation.inspect', 'sanitation.clean']))

  for (const [what, path, input, folder, fill] of [
    ['dust', '/sanitation/dust/new', '[data-dust-photo]', 'dust', 'input[name="depth"]'],
    ['a sanitation report', '/sanitation/concerns/new', 'input[name="concern_photo"]', 'reports', 'textarea[name="description"]']
  ]) {
    test(`${what}: on a page redrawn for the other company, the photo isn’t stored there`, async ({ page }) => {
      const stored = organization => storedPhotos(organization, folder)
      const before = [await stored(HOME_ORG), await stored(OUTSIDE_ORG)]

      await signIn(page)
      await visit(page, path)
      await page.locator(fill).fill('1')
      await page.context().addCookies([{ name: COOKIE, value: OUTSIDE_ORG, domain: new URL(ROOT).hostname, path: '/' }])
      await page.evaluate(() => window.next.router.refresh())
      await expect(page.locator(`[data-page-company="${OUTSIDE_ORG}"]`)).toBeAttached({ timeout: 45000 })

      const answered = page.waitForResponse(response => response.request().method() === 'POST' && response.url().endsWith('/photos'))

      await page.locator(input).setInputFiles(files(1))
      expect((await answered).status()).toBe(409)
      expect([await stored(HOME_ORG), await stored(OUTSIDE_ORG)], 'stored in neither company').toEqual(before)
      await dialogOf(page).getByRole('button', { name: /^Go back to .* and save$/ }).click()
      await expect.poll(() => stored(HOME_ORG), { timeout: 45000 }).toBe(before[0] + 1)
      expect(await stored(OUTSIDE_ORG)).toBe(before[1])
    })
  }
})

test.describe('the Field app', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

  test('Me: unsent work stays on the phone through a change of company, and goes to its own company once', async ({ page }) => {
    const title = `${TAG} unsent`
    const written = () => psql(`select coalesce(string_agg(organization_id::text, ','), 'none') from public.forge_observations where title = '${title}';`)
    const sending = '**/field/offline/sync'

    await signIn(page)
    await page.route(sending, route => route.abort())
    await page.goto(`${ROOT}/field/report/hazard`, { waitUntil: 'networkidle' })
    await page.locator('#report-title').fill(title)
    await page.locator('#report-description').fill('Loose floor plate by the lift.')

    for (let step = 0; step < 8 && !(await page.getByTestId('field-report-send').isVisible()); step++) {
      const location = page.locator('#report-location_id')

      if ((await location.count()) && !(await location.inputValue())) await location.selectOption('20000000-0000-4000-8000-000000000300')
      await page.getByTestId('field-report-next').click()
    }

    await page.getByTestId('field-report-send').click()
    await expect(page.getByTestId('field-queued')).toHaveAttribute('data-state', 'waiting', { timeout: 60000 })

    await page.goto(`${ROOT}/field/me`, { waitUntil: 'networkidle' })
    await page.getByRole('combobox', { name: /^Company/ }).selectOption(OUTSIDE_ORG, { timeout: 45000 })

    // Stays on Me, or goes to the dashboard when that company doesn't give this person the Field app.
    await expect(page.locator(`[data-page-company="${OUTSIDE_ORG}"]`)).toBeAttached({ timeout: 45000 })
    await expect(page.getByText('Page Not Found')).toHaveCount(0)
    await expect(dialogOf(page)).toHaveCount(0)
    await page.unroute(sending)
    await page.waitForTimeout(3000)
    expect(written(), 'not sent as the other company').toBe('none')

    await visit(page, '/dashboard')
    await box(page).selectOption(HOME_ORG)
    await expect(box(page)).toHaveValue(HOME_ORG, { timeout: 45000 })
    await expect.poll(() => openNow(page)).toBe(HOME_ORG)
    await page.goto(`${ROOT}/field`, { waitUntil: 'load' })
    await expect.poll(written, { timeout: 60000 }).toBe(HOME_ORG)
  })
})
