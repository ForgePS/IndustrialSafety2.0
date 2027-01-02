/**
 * Photos on inspection checklist items, in the browser (docs/INSPECTION_ITEM_PHOTOS.md).
 *
 * - Full site: No shows Take photo and Upload on that item only; several photos, a thumbnail each, one removed; a
 *   wrong file is refused; they survive a reload and an answer changed to Yes; submitted, they show on the completed
 *   inspection, its finding and the corrective action, and can't be changed or opened by someone without access.
 * - Field app, on a phone: both controls, a photo waiting on the phone without a connection, removal, the result page.
 * - An employee on a QR scan, without an account: photos on a Fail, kept with the employee's name; no one else's scan
 *   session opens them.
 *
 * Rows are tagged "PW-IP <run>"; clean-up removes them and their files.
 *
 * Run from apps/web (include the base path if there is one): SMOKE_BASE_URL=http://localhost:3000 npx playwright test tests/inspection-item-photos.spec.cjs --reporter=line --workers=1
 */
const crypto = require('crypto')
const fs = require('fs')
const path = require('path')
const { execSync } = require('child_process')
const { test, expect } = require('@playwright/test')

for (const file of ['../.env.local', '../.env']) {
  const envPath = path.join(__dirname, file)

  if (!fs.existsSync(envPath)) continue
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^([A-Z0-9_]+)=(.*)$/)

    if (match && !process.env[match[1]]) process.env[match[1]] = match[2]
  }
}

const baseURL = process.env.SMOKE_BASE_URL || 'http://127.0.0.1:3000'
const API_URL = process.env.API_URL || process.env.NEXT_PUBLIC_SUPABASE_URL
const SERVICE_ROLE_KEY = process.env.SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY
const DB_CONTAINER = process.env.SUPABASE_DB_CONTAINER || 'supabase_db_forge-industrial-safety-2-0'
const ORG = '20000000-0000-4000-8000-000000000100'
const LOCATION = '20000000-0000-4000-8000-000000000300'
const ADMIN = '20000000-0000-4000-8000-000000000001'
const RUN = crypto.randomInt(1e6, 1e7).toString()
const TAG = `PW-IP ${RUN}`
const TOKEN = crypto.randomBytes(24).toString('hex')
const SHOTS = process.env.ITEM_PHOTO_SHOTS
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1'
const PHONE = { userAgent: IPHONE, viewport: { width: 390, height: 844 }, hasTouch: true }
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64')
const photo = name => ({ name, mimeType: 'image/png', buffer: PNG })
const fx = {}

test.describe.configure({ mode: 'serial' })
test.setTimeout(600000)

const psql = sql =>
  execSync(`docker exec -i ${DB_CONTAINER} psql -U supabase_admin -d postgres -v ON_ERROR_STOP=1 -q -t -A`, { input: sql, stdio: ['pipe', 'pipe', 'pipe'] }).toString().trim()

const open = async (page, url) => {
  await page.goto(baseURL + url, { timeout: 240000 })
  await page.waitForLoadState('networkidle')
}

async function login(page, email) {
  await page.context().clearCookies()
  await page.goto(baseURL + '/auth/login', { timeout: 240000 })
  await page.locator('input[name="email"]').fill(email)
  await page.locator('input[name="password"]').fill('ForgeDev2!')
  await page.getByRole('button', { name: /Sign in to Forge Industrial Safety 2\.0/i }).click()
  await page.waitForURL(url => !url.pathname.includes('/auth/login'), { timeout: 240000 })
}

const shot = async (locator, name) => {
  if (SHOTS) await locator.screenshot({ path: path.join(SHOTS, `${name}.png`) })
}

const thumbs = within => within.locator('[data-item-photo]')

/** The thumbnail really is the picture, not a broken link. */
const drawn = async within => {
  for (const image of await thumbs(within).locator('img').all()) {
    await image.scrollIntoViewIfNeeded()
    await expect.poll(() => image.evaluate(node => node.complete && node.naturalWidth > 0)).toBe(true)
  }
}

const storedPhotos = inspection =>
  psql(`select i.item_key || ':' || e.file_name || ':' || coalesce(e.uploaded_by::text, e.uploaded_by_name) from public.forge_record_evidence e join public.forge_inspection_items i on i.id = e.inspection_item_id
        where e.resource_type = 'inspection' and e.resource_id = '${inspection}' and i.inspection_id = e.resource_id and e.archived_at is null order by 1;`)
    .split(/\r?\n/)
    .filter(Boolean)
const actionFor = inspection =>
  psql(`select c.id from public.forge_corrective_actions c join public.forge_inspection_findings f on f.id::text = c.source_id::text where f.inspection_id = '${inspection}';`)

test.beforeAll(() => {
  fx.template = psql(`insert into public.forge_inspection_templates (organization_id, name, inspection_type) values ('${ORG}', '${TAG}', 'general') returning id;`)
  psql(`
    insert into public.forge_inspection_template_items (organization_id, template_id, item_key, prompt, response_type, sort_order, is_required, finding_on) values
      ('${ORG}', '${fx.template}', 'guards', 'Guards in place', 'yes_no_na', 1, true, array['no']),
      ('${ORG}', '${fx.template}', 'aisle', 'Aisle clear', 'pass_fail_na', 2, true, array['fail']);
  `)

  const start = number => {
    const id = psql(`insert into public.forge_inspections (organization_id, inspection_number, template_id, template_name_snapshot, status, inspection_date, location_id, inspector_user_id, created_by)
      values ('${ORG}', 'PWIP-${RUN}-${number}', '${fx.template}', '${TAG}', 'draft', current_date, '${LOCATION}', '${ADMIN}', '${ADMIN}') returning id;`)

    psql(`insert into public.forge_inspection_items (organization_id, inspection_id, template_item_id, item_key, section_key, section_label, prompt, response_type, sort_order, is_required, finding_on)
      select organization_id, '${id}', id, item_key, 'general', 'General', prompt, response_type, sort_order, is_required, finding_on from public.forge_inspection_template_items where template_id = '${fx.template}';`)

    return id
  }

  fx.desktop = start(1)
  fx.field = start(2)
  fx.person = psql(`insert into public.forge_personnel (organization_id, first_name, last_name, employee_number, employment_status) values ('${ORG}', 'Dana', 'Photos${RUN}', 'IP${RUN}', 'active') returning id;`)
  fx.qr = psql(`insert into public.forge_qr_codes (organization_id, qr_number, name, token, status, target_type, target_id, default_action, access_mode, action_config, created_by)
    values ('${ORG}', 'QR-IP-${RUN}', '${TAG}', '${TOKEN}', 'active', 'location', '${LOCATION}', 'scan_menu', 'employee_number', '{"inspectionTemplates": {"daily": "${fx.template}"}}', '${ADMIN}') returning id;`)
})

test.afterAll(async () => {
  const mine = `select id from public.forge_inspections where organization_id = '${ORG}' and template_id = '${fx.template}'`
  const files = psql(`select storage_path from public.forge_record_evidence where resource_type = 'inspection' and resource_id in (${mine});`).split(/\r?\n/).filter(Boolean)

  for (const file of files) {
    await fetch(`${API_URL}/storage/v1/object/forge-evidence/${file}`, { method: 'DELETE', headers: { apikey: SERVICE_ROLE_KEY, Authorization: 'Bearer ' + SERVICE_ROLE_KEY } }).catch(() => null)
  }

  psql(`
    create temp table ip_insp as ${mine};
    create temp table ip_capas as select c.id from public.forge_corrective_actions c join public.forge_inspection_findings f on f.id::text = c.source_id::text where f.inspection_id in (select id from ip_insp);
    delete from public.forge_record_evidence where resource_id in (select id from ip_insp);
    delete from public.forge_corrective_action_activity where corrective_action_id in (select id from ip_capas);
    delete from public.forge_corrective_actions where id in (select id from ip_capas);
    delete from public.forge_inspections where id in (select id from ip_insp);
    delete from public.forge_qr_codes where id = '${fx.qr}';
    delete from public.forge_personnel where id = '${fx.person}';
    delete from public.forge_inspection_templates where id = '${fx.template}';
  `)
})

test('full site: photos on a No, through to the completed inspection, its finding and corrective action', async ({ page }) => {
  await login(page, 'admin@forge2.local')
  await open(page, `/inspections/${fx.desktop}`)

  const guards = page.locator('[data-inspection-item="guards"]')
  const aisle = page.locator('[data-inspection-item="aisle"]')
  const upload = guards.getByTestId('item-photo-upload')

  await expect(page.getByText('Take photo')).toHaveCount(0)
  await guards.getByRole('button', { name: 'No', exact: true }).click()
  await expect(guards.getByText('Take photo')).toBeVisible()
  await expect(guards.getByText('Upload', { exact: true })).toBeVisible()
  await expect(guards.getByTestId('item-photo-camera')).toHaveAttribute('capture', 'environment')
  await expect(aisle.getByText('Take photo')).toHaveCount(0)

  await upload.setInputFiles({ name: 'notes.png', mimeType: 'image/png', buffer: Buffer.from('not a picture') })
  await expect(guards.getByRole('alert')).toContainText('must be JPG, PNG or WebP')

  await guards.getByTestId('item-photo-camera').setInputFiles(photo('camera.png'))
  await expect(thumbs(guards)).toHaveCount(1)
  await upload.setInputFiles([photo('left.png'), photo('wrong.png')])
  await expect(thumbs(guards)).toHaveCount(3)
  await drawn(guards)
  await guards.getByRole('button', { name: /^Remove photo 3/ }).click()
  await expect(thumbs(guards)).toHaveCount(2)
  await expect(guards.getByRole('alert')).toHaveCount(0)
  await shot(guards, 'desktop-no')
  expect(storedPhotos(fx.desktop)).toEqual([`guards:camera.png:${ADMIN}`, `guards:left.png:${ADMIN}`])

  // Another answer hides the controls and keeps the photos, here and after a reload.
  await guards.getByRole('button', { name: 'Yes', exact: true }).click()
  await expect(guards.getByText('Take photo')).toHaveCount(0)
  await expect(thumbs(guards)).toHaveCount(2)
  await page.reload()
  await expect(thumbs(guards)).toHaveCount(2)

  await guards.getByRole('button', { name: 'No', exact: true }).click()
  await guards.getByRole('textbox').fill('Left guard is off')
  await guards.getByRole('button', { name: 'Save' }).click()
  await expect.poll(() => psql(`select response_value from public.forge_inspection_items where inspection_id = '${fx.desktop}' and item_key = 'guards';`)).toBe('no')
  await aisle.getByRole('button', { name: 'Pass' }).click()
  await aisle.getByRole('button', { name: 'Save' }).click()
  await expect.poll(() => psql(`select response_value from public.forge_inspection_items where inspection_id = '${fx.desktop}' and item_key = 'aisle';`)).toBe('pass')
  await page.getByRole('button', { name: /Submit/ }).first().click()
  await expect.poll(() => psql(`select status from public.forge_inspections where id = '${fx.desktop}';`), { timeout: 60000 }).toBe('submitted')

  await open(page, `/inspections/${fx.desktop}`)
  await expect(thumbs(guards)).toHaveCount(2)
  await expect(guards.getByText('Take photo')).toHaveCount(0)
  await expect(guards.getByRole('button', { name: /^Remove photo/ })).toHaveCount(0)
  await drawn(guards)
  await expect(thumbs(page.getByTestId('finding-photos'))).toHaveCount(2)
  await shot(guards, 'desktop-completed')

  // Finished: neither added to nor removed from, whatever the page shows.
  const id = await thumbs(guards).first().getAttribute('data-item-photo')
  const late = await page.evaluate(async address => (await fetch(address, { method: 'DELETE' })).status, `${new URL(baseURL).pathname.replace(/\/$/, '')}/inspections/photos/${id}`)

  expect(late).toBe(409)
  expect(storedPhotos(fx.desktop)).toHaveLength(2)

  const action = actionFor(fx.desktop)

  await open(page, `/corrective-actions/${action}`)
  await expect(page.getByText('Inspection Photos')).toBeVisible()
  await expect(thumbs(page)).toHaveCount(2)
  await drawn(page)
  await open(page, `/field/actions/${action}`)
  await expect(thumbs(page)).toHaveCount(2)

  // An employee who can see neither the inspection nor the action gets neither.
  const outside = await page.context().browser().newContext()
  const other = await outside.newPage()

  expect((await outside.request.get(`${baseURL}/inspections/photos/${id}`, { maxRedirects: 0 })).status()).toBeGreaterThanOrEqual(300)
  await login(other, 'user@forge2.local')
  for (const address of [`/inspections/photos/${id}`, `/inspections/photos/${id}?action=${action}`]) expect((await outside.request.get(baseURL + address, { maxRedirects: 0 })).status(), address).toBe(404)
  await outside.close()
})

test('Field app: photos from the camera and the library, without a connection too, then on the result', async ({ browser }) => {
  const context = await browser.newContext(PHONE)
  const page = await context.newPage()

  await login(page, 'admin@forge2.local')
  await open(page, `/field/inspections/${fx.field}`)

  const guards = page.locator('[data-item]').filter({ hasText: 'Guards in place' })

  await guards.getByRole('radio', { name: 'No', exact: true }).click()
  await guards.getByTestId('field-inspection-note').fill('Guard is bent')
  await guards.getByTestId('item-photo-upload').setInputFiles([photo('one.png'), photo('two.png')])
  await expect(thumbs(guards)).toHaveCount(2)
  await guards.getByRole('button', { name: /^Remove photo 1/ }).click()
  await expect(thumbs(guards)).toHaveCount(1)
  await expect.poll(() => storedPhotos(fx.field)).toEqual([`guards:two.png:${ADMIN}`])

  await context.setOffline(true)
  await guards.getByTestId('item-photo-camera').setInputFiles(photo('offline.png'))
  await expect(thumbs(guards)).toHaveCount(2)
  await expect(thumbs(guards).nth(1).locator('img')).toHaveAttribute('src', /^blob:/)
  await guards.getByTestId('item-photo-camera').setInputFiles(photo('mistake.png'))
  await expect(thumbs(guards)).toHaveCount(3)
  await guards.getByRole('button', { name: /^Remove photo 3/ }).click()
  await expect(thumbs(guards)).toHaveCount(2)
  await shot(guards, 'field-no')
  await context.setOffline(false)
  await page.reload()
  await expect.poll(() => storedPhotos(fx.field), { timeout: 90000 }).toEqual([`guards:offline.png:${ADMIN}`, `guards:two.png:${ADMIN}`])

  await page.locator('[data-item]').filter({ hasText: 'Aisle clear' }).getByRole('radio', { name: 'Pass' }).click()

  const pad = page.getByTestId('field-inspection-signature').locator('canvas')

  await pad.scrollIntoViewIfNeeded()
  const box = await pad.boundingBox()

  await page.mouse.move(box.x + 20, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + 160, box.y + box.height - 20, { steps: 8 })
  await page.mouse.up()
  await page.getByTestId('field-inspection-complete').click()

  const result = page.getByTestId('field-inspection-result')

  await expect(result).toBeVisible({ timeout: 120000 })
  await expect(thumbs(result)).toHaveCount(2)
  await drawn(result)
  await context.close()
})

test('QR scan: an employee without an account adds photos to a Fail', async ({ browser }) => {
  const context = await browser.newContext(PHONE)
  const page = await context.newPage()

  await page.goto(`${baseURL}/scan/${TOKEN}/inspect/daily`, { timeout: 240000 })
  await page.locator('#scan-employee-number').fill(`IP${RUN}`)
  await page.locator('[data-testid="scan-identify"] button[type="submit"]').click()
  await page.getByTestId('scan-inspection-start').click()
  await expect(page.getByTestId('scan-inspection-runner')).toBeVisible({ timeout: 60000 })

  const inspection = await page.getByTestId('scan-inspection-runner').getAttribute('data-inspection-id')
  const aisle = page.locator('[data-scan-item="aisle"]')

  await page.locator('[data-scan-item="guards"] [data-answer="yes"]').click()
  await expect(page.getByText('Take photo')).toHaveCount(0)
  await aisle.locator('[data-answer="fail"]').click()
  await aisle.getByTestId('item-photo-camera').setInputFiles(photo('pallet.png'))
  await expect(thumbs(aisle)).toHaveCount(1)
  await aisle.getByTestId('item-photo-upload').setInputFiles(photo('again.png'))
  await expect(thumbs(aisle)).toHaveCount(2)
  await aisle.getByRole('button', { name: /^Remove photo 2/ }).click()
  await expect(thumbs(aisle)).toHaveCount(1)
  await aisle.locator('[data-scan-notes="aisle"]').fill('Pallet in the aisle')
  await aisle.locator('[data-scan-notes="aisle"]').blur()
  await page.reload()
  await expect(thumbs(aisle)).toHaveCount(1)
  await drawn(aisle)
  await shot(aisle, 'scan-fail')
  expect(storedPhotos(inspection)).toEqual([`aisle:pallet.png:Dana Photos${RUN}`])

  const id = await thumbs(aisle).getAttribute('data-item-photo')
  const address = `${baseURL}/scan/${TOKEN}/inspect/photos/${id}?inspection=${inspection}`
  const stranger = await browser.newContext()

  expect((await stranger.request.get(address, { maxRedirects: 0 })).status()).toBe(403)
  expect((await stranger.request.delete(address)).status()).toBe(403)
  await stranger.close()

  await page.getByTestId('scan-inspection-complete').click()
  await expect(page.getByTestId('scan-inspection-result')).toBeVisible({ timeout: 60000 })
  expect((await context.request.delete(address)).status()).toBe(409)

  // The safety team sees it on the record.
  await login(page, 'admin@forge2.local')
  await open(page, `/inspections/${inspection}`)
  await expect(thumbs(page.locator('[data-inspection-item="aisle"]'))).toHaveCount(1)
  await drawn(page.locator('[data-inspection-item="aisle"]'))
  await context.close()
})
