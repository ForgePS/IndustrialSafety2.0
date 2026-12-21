/**
 * Field slice F3 browser check, on a phone: reports, the inspection runner and corrective actions.
 *
 * - The employee files a near miss with a photo: the incident is created and submitted, typed near_miss, with the
 *   photo attached as evidence (the reporter can't edit incidents, so this checks the Field photo route).
 * - The employee files an anonymous hazard: an UNSAFE observation, submitted, with no named reporter.
 * - The admin starts an inspection from a checklist, answers it (a Fail needs a note; flagged critical), signs and
 *   completes it: submitted, a critical finding, a corrective action listed by number, and the signature stored.
 *   The hub lists it under Completed.
 * - The admin posts an update on a corrective action and marks it complete: the note becomes the plan and the
 *   action waits for verification.
 *
 * Rows are tagged "PW-F3 <run>"; clean-up removes them.
 *
 * Run from apps/web: SMOKE_BASE_URL=http://localhost:3000 npx playwright test tests/field-f3-inspect-report.spec.cjs --reporter=line --workers=1
 */
const { execSync } = require('child_process')
const { test, expect } = require('@playwright/test')

const baseURL = process.env.SMOKE_BASE_URL || 'http://127.0.0.1:3000'
const DB_CONTAINER = process.env.SUPABASE_DB_CONTAINER || 'supabase_db_forge-industrial-safety-2-0'
const ORG = '20000000-0000-4000-8000-000000000100'
const ADMIN = '20000000-0000-4000-8000-000000000001'
const EMPLOYEE = '20000000-0000-4000-8000-000000000002'
const LOCATION = '20000000-0000-4000-8000-000000000300'
const RUN = Date.now().toString().slice(-6)
const TAG = `PW-F3 ${RUN}`
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1'

// A 1x1 PNG.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')

test.describe.configure({ mode: 'serial' })
test.setTimeout(900000)
test.use({ userAgent: IPHONE, viewport: { width: 390, height: 844 }, hasTouch: true })

const psql = sql =>
  execSync(`docker exec -i ${DB_CONTAINER} psql -U supabase_admin -d postgres -v ON_ERROR_STOP=1 -q -t -A`, {
    input: sql,
    stdio: ['pipe', 'pipe', 'pipe']
  }).toString()

const first = output => output.trim().split(/\s+/)[0]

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
  await page.waitForURL(url => !url.pathname.startsWith('/auth/login'), { timeout: 240000 })
}

/** Clear any saved report drafts, so each run starts clean. */
const clearDrafts = page => page.evaluate(() => Object.keys(localStorage).filter(key => key.startsWith('forge-field-report:')).forEach(key => localStorage.removeItem(key)))

/** Next until the photos step; the location falls back to the seeded one if none is preselected. */
const walkToPhotos = async page => {
  for (let step = 0; step < 8; step++) {
    if (await page.getByTestId('field-report-send').isVisible()) return

    const location = page.locator('#report-location_id')

    if ((await location.count()) && !(await location.inputValue())) await location.selectOption(LOCATION)
    await page.getByTestId('field-report-next').click()
  }
}

let templateId = ''
let capaId = ''

test.beforeAll(() => {
  const adminPersonnel = first(psql(`select id from public.forge_personnel where organization_id = '${ORG}' and archived_at is null order by (auth_user_id = '${ADMIN}') desc nulls last, created_at limit 1;`))

  templateId = first(
    psql(`insert into public.forge_inspection_templates (organization_id, name, inspection_type) values ('${ORG}', '${TAG} forklift daily', 'general') returning id;`)
  )
  psql(`
    insert into public.forge_inspection_template_items (organization_id, template_id, item_key, prompt, response_type, sort_order, is_required, finding_on) values
      ('${ORG}', '${templateId}', 'forks', 'Forks free of cracks', 'pass_fail_na', 1, true, array['fail']),
      ('${ORG}', '${templateId}', 'horn', 'Horn works', 'yes_no_na', 2, true, array['no']),
      ('${ORG}', '${templateId}', 'hours', 'Hour meter reading', 'number', 3, false, array[]::text[]);
  `)
  capaId = first(
    psql(
      `insert into public.forge_corrective_actions (organization_id, action_number, title, description, status, source_type, root_cause_required, assigned_personnel_id, assigned_user_id, location_id, due_at, created_by)
       values ('${ORG}', 'PWF3-${RUN}', '${TAG} replace guard', 'Guard on conveyor 2 is cracked.', 'open', 'manual', false, '${adminPersonnel}', '${ADMIN}', '${LOCATION}', now() + interval '3 days', '${ADMIN}') returning id;`
    )
  )
})

test.afterAll(() => {
  psql(`
    create temp table c_incidents as select id from public.forge_incidents where organization_id = '${ORG}' and summary like '${TAG}%';
    create temp table c_obs as select id from public.forge_observations where organization_id = '${ORG}' and title like '${TAG}%';
    create temp table c_insp as select id from public.forge_inspections where organization_id = '${ORG}' and template_id = '${templateId}';
    create temp table c_capas as
      select ca.id from public.forge_corrective_actions ca where ca.organization_id = '${ORG}'
        and (ca.id = '${capaId}' or ca.source_id in (select f.id::text from public.forge_inspection_findings f where f.inspection_id in (select id from c_insp)));
    delete from public.forge_record_evidence where organization_id = '${ORG}' and resource_id in (select id from c_incidents union select id from c_obs union select id from c_insp union select id from c_capas);
    delete from public.forge_corrective_action_comments where corrective_action_id in (select id from c_capas);
    delete from public.forge_corrective_action_activity where corrective_action_id in (select id from c_capas);
    delete from public.forge_corrective_actions where id in (select id from c_capas);
    delete from public.forge_inspections where id in (select id from c_insp);
    delete from public.forge_inspection_templates where id = '${templateId}';
    delete from public.forge_incidents where id in (select id from c_incidents);
    delete from public.forge_observations where id in (select id from c_obs);
  `)
})

test('the employee files a near miss with a photo; it is submitted, typed near miss, with the photo', async ({ page }) => {
  await login(page, 'user@forge2.local')
  await open(page, '/field/report')
  await clearDrafts(page)
  await page.locator('[data-report-type="near_miss"]').click()
  await page.waitForURL('**/field/report/near-miss')

  await expect(page.locator('#report-incident_type')).toHaveCount(0)
  await page.locator('#report-severity').selectOption({ index: 1 })
  await page.locator('#report-summary').fill(`${TAG} pallet fell from rack`)
  await walkToPhotos(page)

  await page.getByTestId('field-report-photo').setInputFiles({ name: 'rack.png', mimeType: 'image/png', buffer: PNG })
  await page.getByTestId('field-report-send').click()
  await expect(page.getByTestId('field-report-done')).toBeVisible({ timeout: 120000 })
  await expect(page.getByTestId('field-report-done')).toContainText('1 photo attached')

  const row = psql(
    `select i.incident_type || '|' || i.status || '|' || (select count(*) from public.forge_record_evidence e where e.resource_type = 'incident' and e.resource_id = i.id and e.uploaded_by = '${EMPLOYEE}')
     from public.forge_incidents i where i.organization_id = '${ORG}' and i.summary = '${TAG} pallet fell from rack';`
  ).trim()

  expect(row).toBe('near_miss|submitted|1')
})

test('the employee files an anonymous hazard', async ({ page }) => {
  await login(page, 'user@forge2.local')
  await open(page, '/field/report/hazard')
  await clearDrafts(page)
  await open(page, '/field/report/hazard')

  await page.locator('#report-title').fill(`${TAG} oil on stairs`)
  await page.locator('#report-description').fill('Slippery oil patch on the mezzanine stairs.')
  await page.getByTestId('field-report-next').click()
  await page.getByRole('radio', { name: /anonymous/i }).click()
  await walkToPhotos(page)
  await page.getByTestId('field-report-send').click()
  await expect(page.getByTestId('field-report-done')).toBeVisible({ timeout: 120000 })
  await expect(page.getByTestId('field-report-done').getByRole('link', { name: /full site/i })).toHaveCount(0)

  const row = psql(
    `select observation_type || '|' || reporting_mode || '|' || status || '|' || coalesce(reported_by_user_id::text, 'none')
     from public.forge_observations where organization_id = '${ORG}' and title = '${TAG} oil on stairs';`
  ).trim()

  expect(row).toBe('UNSAFE|anonymous|submitted|none')
})

test('the admin runs an inspection: a Fail needs a note, is flagged critical, and opens a corrective action', async ({ page }) => {
  await login(page, 'admin@forge2.local')
  await open(page, '/field/inspections/new')

  const location = page.locator('select').filter({ has: page.locator('option', { hasText: 'Choose a location' }) })

  if (await location.count()) await location.selectOption(LOCATION)
  await page.locator(`[data-template="${TAG} forklift daily"]`).click()
  await page.waitForURL(/\/field\/inspections\/[0-9a-f-]{36}$/, { timeout: 120000 })

  const forks = page.locator('[data-item]').filter({ hasText: 'Forks free of cracks' })
  const horn = page.locator('[data-item]').filter({ hasText: 'Horn works' })

  await forks.getByRole('radio', { name: 'Fail' }).click()
  await horn.getByRole('radio', { name: 'Yes' }).click()
  await page.locator('[data-item]').filter({ hasText: 'Hour meter reading' }).getByRole('textbox').fill('1234.5')
  await expect(page.getByTestId('field-inspection-progress')).toHaveText('3 of 3 answered')

  await page.getByTestId('field-inspection-complete').click()
  await expect(forks.getByRole('alert')).toContainText('Describe the problem')

  await forks.getByTestId('field-inspection-note').fill('Crack at the heel of the left fork.')
  await forks.getByRole('checkbox', { name: /Critical/ }).check()

  const pad = page.getByTestId('field-inspection-signature').locator('canvas')

  await pad.scrollIntoViewIfNeeded()
  const box = await pad.boundingBox()

  await page.mouse.move(box.x + 20, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + 80, box.y + 20, { steps: 5 })
  await page.mouse.move(box.x + 160, box.y + box.height - 20, { steps: 5 })
  await page.mouse.up()

  await page.getByTestId('field-inspection-complete').click()

  const result = page.getByTestId('field-inspection-result')

  await expect(result).toBeVisible({ timeout: 120000 })
  await expect(result).toContainText('Failed')

  const finding = result.locator('[data-finding="Forks free of cracks"]')

  await expect(finding).toContainText(/Corrective action \S+/)
  await expect(finding).toContainText('Critical')

  const inspectionId = page.url().split('/').pop()
  const row = psql(
    `select i.status || '|' || i.result || '|' || f.severity || '|' ||
       (select count(*) from public.forge_corrective_actions ca where ca.source_id = f.id::text) || '|' ||
       (select count(*) from public.forge_record_evidence e where e.resource_type = 'inspection' and e.resource_id = i.id and e.evidence_type = 'signature')
     from public.forge_inspections i join public.forge_inspection_findings f on f.inspection_id = i.id where i.id = '${inspectionId}';`
  ).trim()

  expect(row).toBe('submitted|fail|critical|1|1')

  await open(page, '/field/inspections')
  await expect(page.locator('[data-inspection-group="completed"]')).toContainText(`${TAG} forklift daily`)
})

test('the admin posts an update and completes a corrective action; it waits for verification', async ({ page }) => {
  await login(page, 'admin@forge2.local')
  await open(page, '/field/actions')
  await page.locator(`[data-action="PWF3-${RUN}"]`).click()
  await page.waitForURL(`**/field/actions/${capaId}`)

  await page.getByTestId('field-action-update').fill('Ordered a new guard.')
  await page.getByTestId('field-action-update-submit').click()
  await expect(page.getByTestId('field-action-updates')).toContainText('Ordered a new guard.')

  await page.getByTestId('field-action-complete-open').click()
  await page.getByTestId('field-action-complete-note').fill('Installed the new guard and tested the stop.')
  await page.getByTestId('field-action-complete-submit').click()
  await expect(page.getByTestId('field-action-status')).toHaveText('Waiting for verification', { timeout: 120000 })

  expect(psql(`select status || '|' || action_plan from public.forge_corrective_actions where id = '${capaId}';`).trim()).toBe('pending_verification|Installed the new guard and tested the stop.')
})
