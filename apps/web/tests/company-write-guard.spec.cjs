/**
 * The company write guard (docs/COMPANY_WRITE_GUARD.md): a save from a page that shows another company than the open
 * one is refused by the server, writes nothing in either company, and can be sent again after going back.
 *
 * Run from apps/web, after tests/setup-support-smoke.mjs (it puts the test employee in a second company, where they may
 * also create help desk tickets, so an unguarded save really lands there):
 *   SMOKE_BASE_URL=http://localhost:3000 npx playwright test tests/company-write-guard.spec.cjs --reporter=line
 * For a build with BASEPATH=/v2, end the URL with /v2.
 */
const { execSync } = require('node:child_process')

const { test, expect } = require('@playwright/test')

const ROOT = (process.env.SMOKE_BASE_URL || 'http://localhost:3000').replace(/\/+$/, '')
const DB_CONTAINER = process.env.SUPABASE_DB_CONTAINER || 'supabase_db_forge-industrial-safety-2-0'
const HOME_ORG = '20000000-0000-4000-8000-000000000100'
const OUTSIDE_ORG = '30000000-0000-4000-8000-000000000100'
const OUTSIDE_NAME = 'Outside Tenant Smoke Test'
const ADMIN = '20000000-0000-4000-8000-000000000001'
const EMPLOYEE = '20000000-0000-4000-8000-000000000002'
const LOCATION = '20000000-0000-4000-8000-000000000300'
const TAG = `PW-GUARD ${Date.now().toString(36)}${Math.floor(Math.random() * 1000)}`
const COOKIE = 'forge-active-organization'

test.setTimeout(180000)
test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, serviceWorkers: 'block' })

const psql = sql =>
  execSync(`docker exec -i ${DB_CONTAINER} psql -U supabase_admin -d postgres -v ON_ERROR_STOP=1 -q -t -A`, { input: sql, stdio: ['pipe', 'pipe', 'pipe'] })
    .toString()
    .trim()

const signIn = async (page, email = 'user@forge2.local') => {
  await page.goto(ROOT + '/auth/login')
  await page.locator('input[name="email"]').fill(email)
  await page.locator('input[name="password"]').fill('ForgeDev2!')
  await page.getByRole('button', { name: /Sign in to Forge Industrial Safety 2\.0/i }).click()
  await page.waitForURL(url => !url.pathname.includes('/auth/login'), { timeout: 60000 })
}

/** The company changes in this browser without this page hearing of it, so only the server's check is at work. */
const changeSilently = (page, id = OUTSIDE_ORG) => page.context().addCookies([{ name: COOKIE, value: id, domain: new URL(ROOT).hostname, path: '/' }])
const openNow = async page => (await page.context().cookies()).find(cookie => cookie.name === COOKIE)?.value

const dialogOf = page => page.getByRole('alertdialog')

/** In which companies a ticket with this subject was written. */
const ticketsIn = subject => psql(`select coalesce(string_agg(organization_id::text, ','), 'none') from public.forge_support_tickets where subject = '${subject}';`)

const fillTicket = async (page, subject) => {
  await page.goto(ROOT + '/help-desk/tickets/new', { waitUntil: 'load' })
  await expect(page.locator('select[aria-label="Active company"]')).toBeEnabled({ timeout: 45000 })
  await page.getByRole('radio', { name: /Technical Issue/ }).click()
  await page.getByRole('button', { name: 'Next' }).click()

  // With a location the other company happens to reject the ticket; without one it would really be saved there.
  await page.locator('select').filter({ hasText: 'Not location-specific' }).selectOption('')
  await page.getByRole('button', { name: 'Next' }).click()
  await page.getByLabel('Subject').fill(subject)
  await page.getByLabel('What happened? What did you expect?').fill('Checking which company a save goes to.')
  await page.getByRole('button', { name: 'Next' }).click()
  await expect(page.getByRole('button', { name: 'Submit ticket' })).toBeVisible()
}

const goBackAndSave = async page => {
  await dialogOf(page).getByRole('button', { name: /^Go back to .* and save$/ }).click()
  await expect.poll(() => openNow(page), { timeout: 45000 }).toBe(HOME_ORG)
  await expect(dialogOf(page)).toHaveCount(0)
}

test.describe('the full site', () => {
  test('a normal save works', async ({ page }) => {
    const subject = `${TAG} normal`

    await signIn(page)
    await fillTicket(page, subject)
    await page.getByRole('button', { name: 'Submit ticket' }).click()
    await page.waitForURL(/\/help-desk\/tickets\/[0-9a-f-]{36}/, { timeout: 60000 })
    expect(ticketsIn(subject)).toBe(HOME_ORG)
  })

  test('changed elsewhere: the save is refused, then saved after going back', async ({ page }) => {
    const subject = `${TAG} elsewhere`

    await signIn(page)
    await fillTicket(page, subject)
    await changeSilently(page)
    await page.getByRole('button', { name: 'Submit ticket' }).click()

    await expect(dialogOf(page)).toContainText(`${OUTSIDE_NAME} is open now`, { timeout: 30000 })
    await expect(dialogOf(page)).toContainText('not been saved')
    expect(ticketsIn(subject), 'nothing written in either company').toBe('none')
    await expect(page.getByText(subject).first()).toBeAttached()

    await goBackAndSave(page)
    await page.waitForURL(/\/help-desk\/tickets\/[0-9a-f-]{36}/, { timeout: 60000 })
    expect(ticketsIn(subject), 'saved once, where it was typed').toBe(HOME_ORG)
  })

  test('changed elsewhere: going to the open company saves nothing', async ({ page }) => {
    const subject = `${TAG} go`

    await signIn(page)
    await fillTicket(page, subject)
    await changeSilently(page)
    await page.getByRole('button', { name: 'Submit ticket' }).click()
    await dialogOf(page).getByRole('button', { name: `Go to ${OUTSIDE_NAME}` }).click({ timeout: 30000 })
    await expect(page.locator('select[aria-label="Active company"]')).toHaveValue(OUTSIDE_ORG, { timeout: 45000 })
    await expect(dialogOf(page)).toHaveCount(0)
    expect(ticketsIn(subject)).toBe('none')
  })

  test('going back without a connection keeps the save waiting', async ({ page }) => {
    const subject = `${TAG} offline`

    await signIn(page)
    await fillTicket(page, subject)
    await changeSilently(page)
    await page.getByRole('button', { name: 'Submit ticket' }).click()
    await expect(dialogOf(page)).toBeVisible({ timeout: 30000 })
    await page.context().setOffline(true)
    await dialogOf(page).getByRole('button', { name: /^Go back to / }).click()
    await expect(dialogOf(page).getByRole('alert')).toContainText('Check your connection')
    await dialogOf(page).getByRole('button', { name: /^Go to / }).click()
    await expect(dialogOf(page).getByRole('alert')).toContainText('Check your connection')
    await page.context().setOffline(false)
    await goBackAndSave(page)
    await page.waitForURL(/\/help-desk\/tickets\/[0-9a-f-]{36}/, { timeout: 60000 })
    expect(ticketsIn(subject)).toBe(HOME_ORG)
  })

  test('a save while a slow change goes through is refused, then saved after going back', async ({ page }) => {
    const subject = `${TAG} slow`

    await signIn(page)
    await fillTicket(page, subject)

    // Only the change of company is slow.
    await page.route('**/help-desk/tickets/new', async route => {
      const request = route.request()

      if (!request.headers()['next-action'] || !(request.postData() || '').includes(OUTSIDE_ORG)) return route.continue()
      await new Promise(resolve => setTimeout(resolve, 3000))
      await route.continue()
    })
    await page.locator('select[aria-label="Active company"]').selectOption(OUTSIDE_ORG)
    await page.getByRole('button', { name: 'Submit ticket' }).click()

    await expect(dialogOf(page)).toContainText('not been saved', { timeout: 30000 })
    expect(await openNow(page)).toBe(OUTSIDE_ORG)
    expect(ticketsIn(subject), 'nothing written in either company').toBe('none')
    await goBackAndSave(page)
    await expect.poll(() => ticketsIn(subject), { timeout: 45000 }).toBe(HOME_ORG)
  })

  test('another tab hears of the change and says so before a save', async ({ page }) => {
    await signIn(page)
    await page.goto(ROOT + '/corrective-actions/create', { waitUntil: 'load' })
    await page.locator('input[name="title"]').fill('Typed here')

    const other = await page.context().newPage()

    await other.goto(ROOT + '/dashboard', { waitUntil: 'load' })
    await expect(other.locator('select[aria-label="Active company"]')).toBeEnabled({ timeout: 45000 })
    await other.locator('select[aria-label="Active company"]').selectOption(OUTSIDE_ORG)
    await expect(dialogOf(page)).toContainText('changed somewhere else', { timeout: 45000 })
    await expect(dialogOf(other)).toHaveCount(0)
    await dialogOf(page).getByRole('button', { name: /^Go back to / }).click()
    await expect.poll(() => openNow(page), { timeout: 45000 }).toBe(HOME_ORG)
    await expect(dialogOf(page)).toHaveCount(0)
    await expect(page.locator('input[name="title"]')).toHaveValue('Typed here')
    await expect(dialogOf(other), 'and now the other tab is told').toContainText('changed somewhere else', { timeout: 45000 })
  })

  test('a form sent before the page’s code has loaded waits for it, and is guarded too', async ({ page }) => {
    const id = psql(`insert into public.forge_corrective_actions (organization_id, action_number, title, description, status, source_type, root_cause_required, assigned_user_id, location_id, due_at, created_by)
      values ('${HOME_ORG}', '${TAG.slice(9)}', '${TAG} early', 'Guard test.', 'open', 'manual', false, '${EMPLOYEE}', '${LOCATION}', now() + interval '3 days', '${ADMIN}') returning id;`)

    const comments = () => psql(`select count(*) from public.forge_corrective_action_comments where corrective_action_id = '${id}';`)

    await signIn(page)

    let loadCode
    const loaded = new Promise(resolve => (loadCode = resolve))

    await page.route('**/_next/static/**/*.js', async route => {
      await loaded
      await route.continue()
    })
    await page.goto(`${ROOT}/corrective-actions/${id}`, { waitUntil: 'commit' })
    await page.locator('#capa-comment').fill('Sent early')
    await changeSilently(page)
    await page.getByRole('button', { name: 'Add Comment', exact: true }).click()
    await page.waitForTimeout(500)
    await expect(page.locator('#capa-comment'), 'still on the page').toHaveValue('Sent early')
    loadCode()
    await expect(dialogOf(page)).toContainText('not been saved', { timeout: 60000 })
    expect(comments()).toBe('0')
    await goBackAndSave(page)
    await expect.poll(comments, { timeout: 45000 }).toBe('1')
  })
})

test.describe('Field forms that save directly', () => {
  let permitId

  test.beforeAll(() => {
    const run = TAG.slice(-6)
    const personnel = psql(`select id from public.forge_personnel where organization_id = '${HOME_ORG}' and auth_user_id = '${EMPLOYEE}' and archived_at is null order by created_at limit 1;`)

    const person = last =>
      psql(`insert into public.forge_personnel (organization_id, first_name, last_name, location_id) values ('${HOME_ORG}', 'PWGUARD', '${last} ${run}', '${LOCATION}') returning id;`)

    const space = psql(`insert into public.forge_confined_spaces (organization_id, location_id, name, space_code, permit_required, hazards) values ('${HOME_ORG}', '${LOCATION}', '${TAG} tank', 'G-${run}', true, '{toxic}') returning id;`)
    const number = psql(`select public.next_forge_permit_number('${HOME_ORG}', 'confined_space');`)

    permitId = psql(`insert into public.forge_permits (organization_id, permit_number, permit_type, location_id, space_id, title, work_description, valid_from, valid_until, created_by, requested_by)
      values ('${HOME_ORG}', '${number}', 'confined_space', '${LOCATION}', '${space}', '${TAG} tank entry', 'Clean the tank floor', now() - interval '1 hour', now() + interval '6 hours', '${ADMIN}', '${ADMIN}') returning id;`)
    psql(`insert into public.forge_permit_people (organization_id, permit_id, role, personnel_id, added_by) values
        ('${HOME_ORG}', '${permitId}', 'entry_supervisor', '${person('Supervisor')}', '${ADMIN}'),
        ('${HOME_ORG}', '${permitId}', 'attendant', '${person('Attendant')}', '${ADMIN}'),
        ('${HOME_ORG}', '${permitId}', 'entrant', '${personnel}', '${ADMIN}');
      begin; select set_config('forge.permit_workflow', 'on', true);
      update public.forge_permits set status = 'active', requested_at = now(), approved_at = now(), approved_by = '${ADMIN}', issued_at = now(), issued_by = '${ADMIN}' where id = '${permitId}';
      commit;`)
  })

  test('stop work while the change is unconfirmed: refused, then sent after going back', async ({ page }) => {
    const status = () => psql(`select status from public.forge_permits where id = '${permitId}';`)

    await signIn(page)
    await page.goto(`${ROOT}/field/permits/${permitId}`, { waitUntil: 'networkidle' })
    await page.getByTestId('field-stop-work').click()
    await page.getByLabel('Why is the work being stopped?').fill('Gas alarm')
    await changeSilently(page)
    await page.getByRole('button', { name: 'Stop the work now' }).click()
    await expect(dialogOf(page)).toContainText('not been saved', { timeout: 30000 })
    expect(status()).toBe('active')
    await expect(page.locator('textarea').first()).toHaveValue('Gas alarm')
    await goBackAndSave(page)
    await expect.poll(status, { timeout: 45000 }).not.toBe('active')
  })

  test('a near miss while the change is unconfirmed: refused, then sent after going back', async ({ page }) => {
    const summary = `${TAG} near miss`
    const incidentsIn = () => psql(`select coalesce(string_agg(organization_id::text, ','), 'none') from public.forge_incidents where summary = '${summary}';`)

    await signIn(page)
    await page.goto(`${ROOT}/field/report/near-miss`, { waitUntil: 'networkidle' })
    await page.locator('#report-severity').selectOption({ index: 1 })
    await page.locator('#report-summary').fill(summary)

    for (let step = 0; step < 8 && !(await page.getByTestId('field-report-send').isVisible()); step++) {
      const location = page.locator('#report-location_id')

      if ((await location.count()) && !(await location.inputValue())) await location.selectOption(LOCATION)
      await page.getByTestId('field-report-next').click()
    }

    await changeSilently(page)
    await page.getByTestId('field-report-send').click()
    await expect(dialogOf(page)).toContainText('not been saved', { timeout: 30000 })
    expect(incidentsIn(), 'nothing written in either company').toBe('none')
    await goBackAndSave(page)
    await expect(page.getByTestId('field-report-done')).toBeVisible({ timeout: 60000 })
    expect(incidentsIn()).toBe(HOME_ORG)
  })
})

test.describe('the server’s rule', () => {
  /** A write that does nothing on its own; only whether the guard lets it through matters. */
  const refused = async (page, headers, path = '/forms/import/run') => {
    const response = await page.request.post(ROOT + path, { headers, maxRedirects: 0 })
    const no = response.headers()['x-forge-company-refused'] === '1'

    if (no) expect(response.status()).toBe(409)

    return no && ((response.headers()['content-type'] || '').includes('json') ? (await response.json()).id : 'page')
  }

  test('compares with the company the server would use', async ({ page }) => {
    const nowhere = '99999999-9999-4999-8999-999999999999'

    await signIn(page)
    expect(await refused(page, { 'x-forge-company': HOME_ORG }), 'no cookie yet: the first company').toBe(false)
    expect(await refused(page, { 'x-forge-company': OUTSIDE_ORG })).toBe(HOME_ORG)

    await changeSilently(page)
    expect(await refused(page, { 'x-forge-company': OUTSIDE_ORG })).toBe(false)
    expect(await refused(page, { 'x-forge-company': HOME_ORG })).toBe(OUTSIDE_ORG)
    expect(await openNow(page), 'a header never changes the company').toBe(OUTSIDE_ORG)

    await changeSilently(page, nowhere)
    expect(await refused(page, { 'x-forge-company': nowhere }), 'a company the person isn’t in').toBe(HOME_ORG)
  })

  test('without the header: refused for several companies, allowed for one', async ({ page, browser }) => {
    await signIn(page)
    expect(await refused(page, { 'sec-fetch-site': 'same-origin' })).toBe(HOME_ORG)
    expect(await refused(page, { 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'navigate' })).toBe('page')
    expect(await refused(page, {}), 'not a browser').toBe(false)

    const context = await browser.newContext()
    const admin = await context.newPage()

    await signIn(admin, 'admin@forge2.local')
    expect(await refused(admin, { 'sec-fetch-site': 'same-origin' })).toBe(false)
    await context.close()
  })

  test('writes that aren’t for the open company go through', async ({ page, playwright }) => {
    await signIn(page)

    for (const path of ['/auth/login', '/scan/none', '/api/forms/sign/none', '/api/closeout/none', '/walkthrough/none', '/training-portal', '/field/offline/sync', '/field/push', '/api/forge-support/session/end']) {
      expect(await refused(page, { 'sec-fetch-site': 'same-origin', 'x-forge-company': OUTSIDE_ORG }, path), path).toBe(false)
    }

    const visitor = await playwright.request.newContext()
    const cron = await visitor.post(ROOT + '/api/training/cron', { headers: { Authorization: 'Bearer wrong' } })

    expect(cron.headers()['x-forge-company-refused']).toBeUndefined()
    expect(cron.status()).toBe(401)
    await visitor.dispose()
  })
})
