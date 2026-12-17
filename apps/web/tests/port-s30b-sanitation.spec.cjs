/**
 * Port slice 30b browser checks: Sanitation cleaning (chemicals, master schedule, cleaning tasks, verification and
 * compressed-air requests).
 *
 * - A Chemical Safety approved sanitizer is added to the sanitation chemical list, food-contact approved.
 * - A daily schedule entry needing lockout, due in the past, is added; "Make due tasks now" makes one task (not one per
 *   missed day) and moves the next due time past now.
 * - The task can't start until lockout is confirmed; it is finished with the sanitizer and a typed signature, and waits
 *   for verification.
 * - A failed verification needs notes, sends the task back for a reclean and records a major finding with a corrective
 *   action; after the reclean a passed verification leaves it verified.
 * - A compressed-air request can't be approved until the three ignition checks are confirmed; then it is approved,
 *   done and checked.
 * - An employee sees cleaning but can't change the schedule; the hourly run refuses a call without the secret.
 *
 * The location's facility profile is set to allow the same person to verify for the run, then put back. Everything is
 * tagged "PW-S30B ... <run>"; clean-up removes only this run's records.
 *
 * Run from apps/web: SMOKE_BASE_URL=http://localhost:3000 npx playwright test tests/port-s30b-sanitation.spec.cjs --reporter=line --workers=1
 */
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
const TAG = 'PW-S30B'
const RUN = Date.now().toString().slice(-6)
const fixture = {}

test.describe.configure({ mode: 'serial' })
test.setTimeout(900000)

const rest = async pathname => {
  const response = await fetch(API_URL + '/rest/v1/' + pathname, {
    headers: { apikey: SERVICE_ROLE_KEY, Authorization: 'Bearer ' + SERVICE_ROLE_KEY }
  })
  const text = await response.text()

  if (!response.ok) throw new Error(`GET ${pathname} failed: ${text}`)

  return text ? JSON.parse(text) : null
}

const psql = sql => execSync(`docker exec -i ${DB_CONTAINER} psql -U supabase_admin -d postgres -v ON_ERROR_STOP=1 -q -t -A`, { input: sql, stdio: ['pipe', 'pipe', 'pipe'] }).toString()

const open = async (page, url) => {
  await page.goto(baseURL + url, { timeout: 240000 })
  await page.waitForLoadState('networkidle')
}

async function login(page, email = 'admin@forge2.local') {
  await page.goto(baseURL + '/auth/login', { timeout: 240000 })
  await page.locator('input[name="email"]').fill(email)
  await page.locator('input[name="password"]').fill('ForgeDev2!')
  await page.getByRole('button', { name: /Sign in to Forge Industrial Safety 2\.0/i }).click()
  await page.waitForURL(url => !url.pathname.startsWith('/auth/login'), { timeout: 240000 })
}

const TITLE = `${TAG} Packing line ${RUN}`
const PRODUCT = `${TAG} Quat sanitizer ${RUN}`
const AIR_AREA = `${TAG} Head house rafters ${RUN}`

test.beforeAll(async () => {
  const [profile] = await rest(`forge_sanitation_profiles?location_id=eq.${LOCATION}&select=independent_verification`)

  fixture.profile = profile || null
  fixture.chemical = psql(`begin; set local session_replication_role = replica;
    insert into public.forge_chemicals (organization_id, chemical_number, product_name, manufacturer, status)
    values ('${ORG}', 'PW-S30B-${RUN}', '${PRODUCT}', 'Test Supply', 'approved') returning id;
    insert into public.forge_sanitation_profiles (location_id, organization_id, independent_verification) values ('${LOCATION}', '${ORG}', false)
    on conflict (location_id) do update set independent_verification = false;
    commit;`).trim().split(/\s+/)[0]
})

test.afterAll(async () => {
  const restore = fixture.profile
    ? `update public.forge_sanitation_profiles set independent_verification = ${fixture.profile.independent_verification} where location_id = '${LOCATION}';`
    : `delete from public.forge_sanitation_profiles where location_id = '${LOCATION}';`

  psql(`begin; set local session_replication_role = replica;
    create temp table b_sched on commit drop as select id from public.forge_sanitation_schedules where organization_id = '${ORG}' and title = '${TITLE}';
    create temp table b_tasks on commit drop as select id from public.forge_sanitation_tasks where organization_id = '${ORG}' and (title = '${TITLE}' or schedule_id in (select id from b_sched));
    create temp table b_find on commit drop as select finding_id as id from public.forge_sanitation_verifications where task_id in (select id from b_tasks) and finding_id is not null;
    create temp table b_capas on commit drop as select id from public.forge_corrective_actions where organization_id = '${ORG}' and source_type = 'sanitation_finding' and source_id in (select id::text from b_find);
    create temp table b_air on commit drop as select id from public.forge_sanitation_air_requests where organization_id = '${ORG}' and area_description = '${AIR_AREA}';
    create temp table b_chem on commit drop as select s.id from public.forge_sanitation_chemicals s join public.forge_chemicals c on c.id = s.chemical_id where c.product_name = '${PRODUCT}';
    create temp table b_all on commit drop as select id from b_sched union all select id from b_tasks union all select id from b_find union all select id from b_capas union all select id from b_air union all select id from b_chem;
    delete from public.forge_notification_deliveries where event_id in (select id from public.forge_notification_events where resource_id in (select id from b_all));
    delete from public.forge_notification_events where resource_id in (select id from b_all);
    delete from public.forge_record_links where target_resource_id in (select id from b_capas) or source_resource_id in (select id from b_find);
    delete from public.forge_corrective_action_activity where corrective_action_id in (select id from b_capas);
    delete from public.forge_corrective_action_comments where corrective_action_id in (select id from b_capas);
    delete from public.forge_corrective_actions where id in (select id from b_capas);
    delete from public.forge_sanitation_activity where subject_id in (select id from b_all);
    delete from public.forge_sanitation_verifications where task_id in (select id from b_tasks);
    delete from public.forge_sanitation_findings where id in (select id from b_find);
    delete from public.forge_sanitation_tasks where id in (select id from b_tasks);
    delete from public.forge_sanitation_schedules where id in (select id from b_sched);
    delete from public.forge_sanitation_air_requests where id in (select id from b_air);
    delete from public.forge_sanitation_chemicals where id in (select id from b_chem);
    delete from public.forge_chemicals where organization_id = '${ORG}' and product_name = '${PRODUCT}';
    ${restore}
    commit;`)
})

test('an approved chemical is added for sanitation use', async ({ page }) => {
  await login(page)
  await open(page, '/sanitation/chemicals')
  const form = page.locator('[data-chemical-form]')

  await form.locator('select[name="chemical_id"]').selectOption(fixture.chemical)
  await form.locator('select[name="purpose"]').selectOption('sanitizer')
  await form.locator('input[name="concentration"]').fill('200 ppm')
  await form.locator('input[name="food_contact_approved"]').check()
  await form.locator('[data-save-chemical]').click()
  await expect(page.locator(`[data-chemical-row="${PRODUCT}"]`)).toContainText('Approved', { timeout: 60000 })
})

test('a due schedule entry makes one task and moves its next due time past now', async ({ page }) => {
  await login(page)
  await open(page, '/sanitation/schedule/new')
  const form = page.locator('[data-schedule-form]')

  await form.locator('select[name="location_id"]').selectOption(LOCATION)
  await form.locator('input[name="title"]').fill(TITLE)
  await form.locator('input[name="next_due_at"]').fill('2026-01-05T06:00')
  await form.locator('input[name="requires_loto"]').check()
  await form.locator('input[name="food_contact"]').check()
  await form.locator('[data-schedule-chemicals]').getByText(PRODUCT).click()
  await form.locator('[data-save-schedule]').click()
  await page.waitForURL(url => url.pathname === '/sanitation/schedule', { timeout: 120000 })
  await expect(page.locator(`[data-schedule-row="${TITLE}"]`)).toBeVisible()
  await page.locator('[data-generate-tasks]').click()
  await expect(page.getByText(/cleaning tasks? made/)).toBeVisible({ timeout: 60000 })

  const [schedule] = await rest(`forge_sanitation_schedules?organization_id=eq.${ORG}&title=eq.${encodeURIComponent(TITLE)}&select=id,next_due_at`)
  const tasks = await rest(`forge_sanitation_tasks?schedule_id=eq.${schedule.id}&select=id,task_number,status`)

  expect(tasks).toHaveLength(1)
  expect(new Date(schedule.next_due_at).getTime()).toBeGreaterThan(Date.now())
  fixture.task = tasks[0]
})

test('lockout before starting, then cleaning is signed and waits for verification', async ({ page }) => {
  await login(page)
  await open(page, '/sanitation/tasks/' + fixture.task.id)
  const start = page.locator('[data-start-task]')

  await expect(start.getByRole('button', { name: 'Start' })).toBeDisabled()
  await start.locator('input[name="loto_confirmed"]').check()
  await start.getByRole('button', { name: 'Start' }).click()
  const finish = page.locator('[data-complete-task]')

  await expect(finish).toBeVisible({ timeout: 60000 })
  await finish.getByText(PRODUCT).click()
  await finish.locator('textarea[name="notes"]').fill('Foamed, rinsed and sanitized')
  await finish.locator('[data-signature-name]').fill('Pat Cleaner')
  await finish.locator('[data-finish-task]').click()
  await expect(page.locator('[data-task-status="awaiting_verification"]')).toBeVisible({ timeout: 60000 })
  await expect(page.locator('[data-task-completion]')).toContainText(`${PRODUCT} at 200 ppm`)
  await expect(page.locator('[data-task-completion]')).toContainText('Pat Cleaner')
})

test('a failed verification sends it back with a finding; the reclean passes', async ({ page }) => {
  await login(page)
  await open(page, '/sanitation/tasks/' + fixture.task.id)
  const verify = page.locator('[data-verify-task]')

  await verify.locator('[data-signature-name]').fill('Val Verifier')
  await verify.locator('[data-verify="fail"]').click()
  await expect(page.getByText('Say what still needs cleaning.')).toBeVisible()
  await verify.locator('textarea[name="verify_notes"]').fill('Residue under the guard')
  await verify.locator('select[name="finding_severity"]').selectOption('major')
  await verify.locator('[data-verify="fail"]').click()
  await expect(page.locator('[data-task-status="reclean_required"]')).toBeVisible({ timeout: 60000 })
  await expect(page.locator('[data-verification="fail"]')).toContainText('Residue under the guard')

  const [check] = await rest(`forge_sanitation_verifications?task_id=eq.${fixture.task.id}&select=finding_id`)
  const [finding] = await rest(`forge_sanitation_findings?id=eq.${check.finding_id}&select=severity,capa_id`)

  expect(finding.severity).toBe('major')
  expect(finding.capa_id).toBeTruthy()

  await page.locator('[data-start-task] input[name="loto_confirmed"]').check()
  await page.locator('[data-start-task]').getByRole('button', { name: 'Start' }).click()
  await page.locator('[data-complete-task] [data-signature-name]').fill('Pat Cleaner')
  await page.locator('[data-finish-task]').click()
  await expect(page.locator('[data-task-status="awaiting_verification"]')).toBeVisible({ timeout: 60000 })
  await page.locator('[data-verify-task] select[name="method"]').selectOption('atp')
  await page.locator('[data-verify-task] input[name="atp_rlu"]').fill('85')
  await page.locator('[data-verify-task] [data-signature-name]').fill('Val Verifier')
  await page.locator('[data-verify="pass"]').click()
  await expect(page.locator('[data-task-status="verified"]')).toBeVisible({ timeout: 60000 })
  await expect(page.locator('[data-verification="pass"]')).toContainText('85 RLU')
})

test('compressed air needs the ignition checks before approval', async ({ page }) => {
  await login(page)
  await open(page, '/sanitation/air/new')
  const form = page.locator('[data-air-form]')

  await form.locator('select[name="location_id"]').selectOption(LOCATION)
  await form.locator('input[name="area_description"]').fill(AIR_AREA)
  await form.locator('input[name="equipment_status_confirmed"]').check()
  await form.getByRole('button', { name: 'Send for approval' }).click()
  await page.waitForURL(url => /^\/sanitation\/air\/[0-9a-f-]{36}$/.test(url.pathname), { timeout: 120000 })
  const actions = page.locator('[data-air-actions]')

  await expect(actions.locator('[data-air-move="approve"]')).toBeDisabled()
  await actions.locator('input[name="ignition_sources_addressed"]').check()
  await actions.locator('input[name="other_ignition_controlled"]').check()
  await actions.locator('[data-air-move="approve"]').click()
  await expect(page.locator('[data-air-status="approved"]')).toBeVisible({ timeout: 60000 })
  await page.locator('[data-air-move="complete"]').click()
  await expect(page.locator('[data-air-status="completed"]')).toBeVisible({ timeout: 60000 })
  await page.locator('[data-air-move="verify"]').click()
  await expect(page.locator('[data-air-status="verified"]')).toBeVisible({ timeout: 60000 })
  await expect(page.locator('[data-air-actions]')).toHaveCount(0)
})

test('an employee sees cleaning but not schedule changes; the hourly run needs its secret', async ({ page }) => {
  await login(page, 'user@forge2.local')
  await open(page, '/sanitation/schedule')
  await expect(page.locator('[data-new-schedule], [data-generate-tasks]')).toHaveCount(0)
  await open(page, '/sanitation/tasks')
  await expect(page.locator('[data-new-task-link]')).toHaveCount(0)
  const response = await fetch(baseURL + '/api/sanitation/cron', { method: 'POST' })

  expect(response.status).toBe(401)
})
