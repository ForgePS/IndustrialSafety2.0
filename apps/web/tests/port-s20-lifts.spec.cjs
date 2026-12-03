/**
 * Port slice 20 (agent B) browser checks: qualified crane crews and lift plans.
 *
 * Crew: qualify an overhead crane operator on the employer's evaluation (validation shown first: no crane types, future
 * evaluation, self-evaluation), a mobile crane operator refused without a certification then certified, a rigger and a
 * signal person; list filters and standings; suspend / reinstate / revoke with reasons; the wallet card; the card on
 * the personnel page.
 *
 * Lift plans: a draft saved with gaps (the live panel and the database both list them), then completed with a crane
 * (rpc forge_crane_create) and rigging (inserted with an inspection date): the % of capacity and the critical reasons
 * change live, a sling short for its share in a choker is flagged and fixed with a basket; submitted; the planner's
 * approval of a critical lift is refused with the database's message; a second user given cranes.approve for the run
 * approves; completing is refused without a shift inspection today and allowed after one; the print page; a view-only
 * employee sees no plan or approve actions.
 *
 * Everything is tagged "PW-S20B <run>" and removed after (as supabase_admin in replica mode, children first).
 *
 * Run (from apps/web): playwright test tests/port-s20-lifts.spec.cjs --reporter=line --workers=1
 */
const fs = require('fs')
const path = require('path')
const { execSync } = require('child_process')
const { test, expect: baseExpect } = require('@playwright/test')

// The dev server can be slow while it compiles; give each assertion room.
const expect = baseExpect.configure({ timeout: 20000 })

for (const file of ['../.env.local', '../.env']) {
  const envPath = path.join(__dirname, file)

  if (!fs.existsSync(envPath)) continue
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^([A-Z0-9_]+)=(.*)$/)

    if (match && !process.env[match[1]]) process.env[match[1]] = match[2].replace(/^"(.*)"$/, '$1')
  }
}

const baseURL = process.env.SMOKE_BASE_URL || 'http://127.0.0.1:3000'
const API_URL = process.env.API_URL || process.env.NEXT_PUBLIC_SUPABASE_URL
const SERVICE_ROLE_KEY = process.env.SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY
const DB_CONTAINER = process.env.SUPABASE_DB_CONTAINER || 'supabase_db_forge-industrial-safety-2-0'
const ORG = '20000000-0000-4000-8000-000000000100'
const ADMIN = '20000000-0000-4000-8000-000000000001'
const USER = '20000000-0000-4000-8000-000000000002'
const LOCATION = '20000000-0000-4000-8000-000000000300'
const TAG = 'PW-S20B'
const RUN = Date.now().toString().slice(-6)
const LAST = `${TAG} ${RUN}`
const TAG_PREFIX = `${TAG}-${RUN}`
const fixture = {}

test.describe.configure({ mode: 'serial' })
test.setTimeout(240000)

const rest = async (pathname, { method = 'GET', body } = {}) => {
  const response = await fetch(API_URL + '/rest/v1/' + pathname, {
    method,
    headers: { apikey: SERVICE_ROLE_KEY, Authorization: 'Bearer ' + SERVICE_ROLE_KEY, 'Content-Type': 'application/json', Prefer: 'return=representation' },
    body: body ? JSON.stringify(body) : undefined
  })
  const text = await response.text()

  if (!response.ok) return { error: text, status: response.status }

  return text ? JSON.parse(text) : null
}

const rpc = (name, body) => rest('rpc/' + name, { method: 'POST', body })

const psql = sql => execSync(`docker exec -i ${DB_CONTAINER} psql -U supabase_admin -d postgres -v ON_ERROR_STOP=1 -q -t -A`, { input: sql, stdio: ['pipe', 'pipe', 'pipe'] }).toString()

const asReplica = sql => psql(`begin; set local session_replication_role = replica; ${sql} commit;`)

/** Same arithmetic as forgeCraneRules.addMonths / the database. */
const addMonths = (iso, months) => {
  const [y, m, d] = iso.split('-').map(Number)
  const target = new Date(Date.UTC(y, m - 1 + months, 1))
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate()

  target.setUTCDate(Math.min(d, last))

  return target.toISOString().slice(0, 10)
}

const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
const shift = days => new Date(Date.parse(today + 'T12:00:00Z') + days * 86400_000).toISOString().slice(0, 10)

async function login(page, email) {
  await page.context().clearCookies()
  await page.goto(baseURL + '/auth/login')
  await page.locator('input[name="email"]').fill(email)
  await page.locator('input[name="password"]').fill('ForgeDev2!')
  await page.getByRole('button', { name: /Sign in to Forge Industrial Safety 2\.0/i }).click()
  await page.waitForURL(url => !url.pathname.startsWith('/auth/login'), { timeout: 60000 })
}

const open = async (page, url) => {
  const response = await page.goto(baseURL + url)

  await page.waitForLoadState('networkidle')

  return response
}

const qualificationRow = async (personId, role) => (await rest(`forge_crane_qualifications?personnel_id=eq.${personId}&role=eq.${role}&select=*`))[0]

const planRow = async id => (await rest(`forge_lift_plans?id=eq.${id}&select=*`))[0]

const setOverride = async on => {
  if (fixture.hadApproveOverride) return
  if (on) await rest('forge_user_permission_overrides', { method: 'POST', body: { organization_id: ORG, user_id: USER, permission_id: fixture.approveId, override_state: 'allow', scope: 'location' } })
  else await rest(`forge_user_permission_overrides?organization_id=eq.${ORG}&user_id=eq.${USER}&permission_id=eq.${fixture.approveId}`, { method: 'DELETE' })
}

test.beforeAll(async () => {
  // The database's own date decides whether a lift date is past or today (it may differ from the company's near midnight).
  fixture.dbToday = psql('select current_date;').trim()
  const people = await rest('forge_personnel', {
    method: 'POST',
    body: ['Olive', 'Milo', 'Rita', 'Sam', 'Dana', 'Evan'].map((first, index) => ({
      organization_id: ORG,
      first_name: first,
      last_name: LAST,
      employee_number: `S20B-${RUN}-${index + 1}`,
      employment_status: 'active',
      location_id: LOCATION
    }))
  })

  if (people.error) throw new Error(people.error)
  for (const row of people) fixture[row.first_name] = { id: row.id, name: `${row.first_name} ${LAST}` }

  const [approve] = await rest('forge_permission_registry?permission_key=eq.cranes.approve&select=id')

  fixture.approveId = approve.id
  fixture.hadApproveOverride = (await rest(`forge_user_permission_overrides?organization_id=eq.${ORG}&user_id=eq.${USER}&permission_id=eq.${approve.id}&select=user_id`)).length > 0

  const craneId = await rpc('forge_crane_create', {
    p_organization_id: ORG,
    p_actor_user_id: ADMIN,
    p_data: { name: `${LAST} Bridge crane`, location_id: LOCATION, crane_type: 'overhead_bridge', rated_capacity_lb: 10000, span_ft: 60, periodic_inspected_on: shift(-30) }
  })

  if (craneId?.error) throw new Error(craneId.error)
  fixture.craneId = craneId
  fixture.craneLabel = `${LAST} Bridge crane`

  const rigging = await rest('forge_rigging_items', {
    method: 'POST',
    body: [
      { tag: 'WR1', item_type: 'wire_rope_sling', wll_lb: 6000 },
      { tag: 'WR2', item_type: 'wire_rope_sling', wll_lb: 6000 },
      { tag: 'SH1', item_type: 'shackle', wll_lb: 17000 }
    ].map(item => ({
      organization_id: ORG,
      location_id: LOCATION,
      tag_number: `${TAG_PREFIX}-${item.tag}`,
      item_type: item.item_type,
      category: item.item_type === 'shackle' ? 'hardware' : 'sling',
      wll_lb: item.wll_lb,
      last_inspected_on: shift(-20),
      created_by: ADMIN
    }))
  })

  if (rigging.error) throw new Error(rigging.error)
  for (const row of rigging) fixture[row.tag_number.split('-').pop()] = { id: row.id, tag: row.tag_number }
})

test.afterAll(async () => {
  await setOverride(false).catch(() => {})
  asReplica(`
    create temp table s20b_people on commit drop as select id from public.forge_personnel where organization_id = '${ORG}' and last_name = '${LAST}';
    create temp table s20b_quals on commit drop as select id from public.forge_crane_qualifications where personnel_id in (select id from s20b_people);
    create temp table s20b_cranes on commit drop as select c.id, c.asset_id from public.forge_cranes c join public.forge_assets a on a.id = c.asset_id where a.organization_id = '${ORG}' and a.name like '${LAST}%';
    create temp table s20b_rigging on commit drop as select id from public.forge_rigging_items where organization_id = '${ORG}' and tag_number like '${TAG_PREFIX}-%';
    create temp table s20b_plans on commit drop as select id from public.forge_lift_plans where organization_id = '${ORG}' and title like '${LAST}%';
    create temp table s20b_subjects on commit drop as
      select id from s20b_quals union select id from s20b_cranes union select id from s20b_rigging union select id from s20b_plans;
    delete from public.forge_notification_deliveries where event_id in (select id from public.forge_notification_events where source_module = 'cranes' and resource_id in (select id from s20b_subjects));
    delete from public.forge_notification_events where source_module = 'cranes' and resource_id in (select id from s20b_subjects);
    delete from public.forge_crane_incident_links where crane_id in (select id from s20b_cranes) or lift_plan_id in (select id from s20b_plans)
      or rigging_item_id in (select id from s20b_rigging) or qualification_id in (select id from s20b_quals);
    delete from public.forge_lift_plan_rigging where lift_plan_id in (select id from s20b_plans) or rigging_item_id in (select id from s20b_rigging);
    delete from public.forge_crane_activity where crane_id in (select id from s20b_cranes) or lift_plan_id in (select id from s20b_plans)
      or rigging_item_id in (select id from s20b_rigging) or qualification_id in (select id from s20b_quals);
    delete from public.forge_crane_notice_log where subject_id in (select id from s20b_subjects);
    delete from public.forge_lift_plans where id in (select id from s20b_plans);
    delete from public.forge_rigging_inspections where rigging_item_id in (select id from s20b_rigging);
    delete from public.forge_rigging_items where id in (select id from s20b_rigging);
    delete from public.forge_crane_qualifications where id in (select id from s20b_quals);
    delete from public.forge_crane_defects where crane_id in (select id from s20b_cranes);
    delete from public.forge_crane_inspections where crane_id in (select id from s20b_cranes);
    delete from public.forge_cranes where id in (select id from s20b_cranes);
    delete from public.forge_asset_maintenance where asset_id in (select asset_id from s20b_cranes);
    delete from public.forge_asset_status_history where asset_id in (select asset_id from s20b_cranes);
    delete from public.forge_asset_activity where asset_id in (select asset_id from s20b_cranes);
    delete from public.forge_assets where id in (select asset_id from s20b_cranes);
    delete from public.forge_personnel_employment_events where personnel_id in (select id from s20b_people);
    delete from public.forge_personnel where id in (select id from s20b_people);
  `)
})

const problems = page => page.locator('[data-qualify-problems]')

const startQualify = async (page, person, role) => {
  await open(page, '/cranes/crew/new')
  const form = page.locator('[data-qualify-form]')

  await form.locator('select[name="personnelId"]').selectOption(person.id)
  await form.locator('select[name="role"]').selectOption(role)

  return form
}

const submitQualify = async page => {
  await page.locator('[data-qualify-submit]').click()
  await page.waitForURL(/\/cranes\/crew\/[0-9a-f-]{36}$/)

  return page.url().split('/').pop()
}

test('qualify an overhead crane operator on the employer evaluation: validation first, then saved', async ({ page }) => {
  await login(page, 'admin@forge2.local')
  const form = await startQualify(page, fixture.Olive, 'operator')

  await form.locator('input[name="evaluatedOn"]').fill(shift(1))
  await form.locator('select[name="evaluatorPersonnelId"]').selectOption(fixture.Olive.id)
  await page.locator('[data-qualify-submit]').click()
  await expect(problems(page)).toContainText('Choose the crane types this operator may operate.')
  await expect(problems(page)).toContainText("Issue and evaluation dates can't be in the future.")
  await expect(problems(page)).toContainText("People can't evaluate themselves.")
  expect(await qualificationRow(fixture.Olive.id, 'operator')).toBeUndefined()

  // Crane types are grouped: overhead, mobile, tower, other.
  await expect(form.locator('[data-crane-group="overhead"] input[value="overhead_bridge"]')).toBeVisible()
  await expect(form.locator('[data-crane-group="mobile"] input[value="crawler"]')).toBeVisible()

  await form.locator('input[name="craneTypes"][value="overhead_bridge"]').check()
  await form.locator('input[name="craneTypes"][value="jib"]').check()
  await form.locator('input[name="evaluatedOn"]').fill(shift(-10))
  await form.locator('select[name="evaluatorPersonnelId"]').selectOption(fixture.Evan.id)
  await form.locator('textarea[name="restrictions"]').fill('Pendant control only')
  await expect(problems(page)).toHaveCount(0)
  const expires = addMonths(shift(-10), 36)

  await expect(page.locator('[data-computed-expiry]')).toHaveAttribute('data-computed-expiry', expires)
  fixture.Olive.qualificationId = await submitQualify(page)

  await expect(page.locator('[data-qualification-standing]')).toHaveAttribute('data-qualification-standing', 'active')
  await expect(page.locator('[data-qualification-role]')).toHaveAttribute('data-qualification-role', 'operator')
  await expect(page.locator('[data-qualification-expires]')).toHaveAttribute('data-qualification-expires', expires)
  await expect(page.locator('[data-qualification-types]')).toContainText('Overhead bridge crane')
  await expect(page.locator('[data-qualification-history]')).toContainText('qualified until')
  await expect(page.locator('[data-qualification-history]')).toContainText(`evaluated by ${fixture.Evan.name}`)

  const row = await qualificationRow(fixture.Olive.id, 'operator')

  expect(row.basis).toBe('employer')
  expect(row.crane_types).toEqual(['jib', 'overhead_bridge'])
  expect(row.evaluator_personnel_id).toBe(fixture.Evan.id)
  expect(row.expires_on).toBe(expires)
  expect(row.restrictions).toBe('Pendant control only')

  // Picking the same person and role again links to their qualification instead.
  await open(page, `/cranes/crew/new?person=${fixture.Olive.id}&role=operator`)
  await expect(page.locator('[data-already-qualified] a')).toHaveAttribute('href', `/cranes/crew/${fixture.Olive.qualificationId}`)
})

test('a mobile crane operator is refused without a certification, then certified', async ({ page }) => {
  await login(page, 'admin@forge2.local')
  const form = await startQualify(page, fixture.Milo, 'operator')

  await form.locator('input[name="craneTypes"][value="rough_terrain"]').check()
  await form.locator('input[name="evaluatedOn"]').fill(shift(-5))
  await form.locator('select[name="evaluatorPersonnelId"]').selectOption(fixture.Evan.id)
  await expect(page.locator('[data-cert-needed]')).toBeVisible()
  await page.locator('[data-qualify-submit]').click()
  await expect(problems(page)).toContainText('Mobile and tower crane operators need a certification from an accredited body (OSHA 1926.1427).')

  // The database refuses the same.
  const refused = await rpc('forge_crane_qualify', {
    p_organization_id: ORG,
    p_actor_user_id: ADMIN,
    p_personnel_id: fixture.Milo.id,
    p_role: 'operator',
    p_crane_types: ['rough_terrain'],
    p_basis: 'employer',
    p_certifying_body: null,
    p_certificate_number: null,
    p_issued_on: null,
    p_expires_on: null,
    p_evaluated_on: shift(-5),
    p_evaluator_name: 'Someone'
  })

  expect(refused.error).toContain('need a certification from an accredited body')

  await form.locator('input[name="basis"][value="certification"]').check()
  await expect(problems(page)).toContainText('Enter the certifying body and certificate number.')
  await form.locator('input[name="certifyingBody"]').fill('NCCCO')
  await form.locator('input[name="certificateNumber"]').fill(`CCO-${RUN}`)
  await form.locator('input[name="issuedOn"]').fill(shift(-100))
  await form.locator('input[name="expiresOn"]').fill(addMonths(shift(-100), 61))
  await expect(problems(page)).toContainText('Operator certifications last at most 5 years.')
  await form.locator('input[name="expiresOn"]').fill(addMonths(shift(-100), 60))
  await expect(problems(page)).toHaveCount(0)
  fixture.Milo.qualificationId = await submitQualify(page)

  await expect(page.locator('[data-qualification-certificate]')).toHaveText(`CCO-${RUN}`)
  await expect(page.locator('[data-qualification-standing]')).toHaveAttribute('data-qualification-standing', 'active')
  const row = await qualificationRow(fixture.Milo.id, 'operator')

  expect(row.basis).toBe('certification')
  expect(row.certifying_body).toBe('NCCCO')
  expect(row.evaluated_on).toBe(shift(-5))
  expect(row.expires_on).toBe(addMonths(shift(-100), 60))
})

test('a rigger and a signal person, and the crew list filters', async ({ page }) => {
  await login(page, 'admin@forge2.local')
  let form = await startQualify(page, fixture.Rita, 'rigger')

  await expect(form.locator('[data-crane-types]')).toHaveCount(0)
  await form.locator('input[name="evaluatedOn"]').fill(shift(-3))
  await form.locator('input[name="evaluatorName"]').fill('Outside rigging trainer, Gulf Lift Co.')
  // An earlier expiry than the default is allowed.
  await form.locator('input[name="expiresOn"]').fill(shift(400))
  await expect(page.locator('[data-computed-expiry]')).toHaveAttribute('data-computed-expiry', shift(400))
  fixture.Rita.qualificationId = await submitQualify(page)
  expect((await qualificationRow(fixture.Rita.id, 'rigger')).expires_on).toBe(shift(400))

  form = await startQualify(page, fixture.Sam, 'signal_person')
  await form.locator('input[name="evaluatedOn"]').fill(shift(-3))
  await form.locator('select[name="evaluatorPersonnelId"]').selectOption(fixture.Evan.id)
  await expect(page.locator('[data-computed-expiry]')).toHaveAttribute('data-computed-expiry', addMonths(shift(-3), 36))
  fixture.Sam.qualificationId = await submitQualify(page)

  const listRow = (person, role) => page.locator(`[data-crew-row="${person.name}|${role}"]`)

  await open(page, `/cranes/crew?q=${encodeURIComponent(LAST)}`)
  await expect(listRow(fixture.Olive, 'operator').locator('[data-crew-standing]')).toHaveAttribute('data-crew-standing', 'active')
  await expect(listRow(fixture.Milo, 'operator')).toContainText('NCCCO')
  await expect(listRow(fixture.Rita, 'rigger')).toHaveCount(1)
  await expect(listRow(fixture.Sam, 'signal_person')).toHaveCount(1)
  await open(page, `/cranes/crew?role=rigger&q=${encodeURIComponent(LAST)}`)
  await expect(page.locator('[data-crew-row]')).toHaveCount(1)

  asReplica(`update public.forge_crane_qualifications set expires_on = '${shift(10)}' where id = '${fixture.Sam.qualificationId}';`)
  await open(page, `/cranes/crew?standing=expiring&q=${encodeURIComponent(LAST)}`)
  await expect(page.locator('[data-crew-row]')).toHaveCount(1)
  await expect(listRow(fixture.Sam, 'signal_person').locator('[data-crew-standing]')).toHaveAttribute('data-crew-standing', 'expiring')
  asReplica(`update public.forge_crane_qualifications set expires_on = '${addMonths(shift(-3), 36)}' where id = '${fixture.Sam.qualificationId}';`)
})

const qualificationAction = async (page, name, reason) => {
  await page.locator(`[data-qualification-action="${name}"]`).click()
  const dialog = page.locator(`[data-qualification-dialog="${name}"]`)

  await expect(dialog).toBeVisible()
  if (reason) await dialog.locator('textarea[name="reason"]').fill(reason)
  await dialog.locator('[data-qualification-confirm]').click()
  await expect(dialog).toBeHidden()
  await page.waitForLoadState('networkidle')
}

test('suspend, reinstate and revoke with reasons', async ({ page }) => {
  await login(page, 'admin@forge2.local')
  await open(page, `/cranes/crew/${fixture.Olive.qualificationId}`)
  const standing = () => page.locator('[data-qualification-standing]')

  await page.locator('[data-qualification-action="suspend"]').click()
  await page.locator('[data-qualification-dialog="suspend"] [data-qualification-confirm]').click()
  await expect(page.getByText('Fill in: Why is it suspended?').first()).toBeVisible()
  await page.locator('[data-qualification-dialog="suspend"] textarea[name="reason"]').fill(`${TAG} side-loaded the hoist`)
  await page.locator('[data-qualification-dialog="suspend"] [data-qualification-confirm]').click()
  await expect(page.locator('[data-qualification-suspended]')).toContainText('side-loaded the hoist')
  await expect(standing()).toHaveAttribute('data-qualification-standing', 'suspended')
  expect((await qualificationRow(fixture.Olive.id, 'operator')).status).toBe('suspended')

  await qualificationAction(page, 'reinstate')
  await expect(standing()).toHaveAttribute('data-qualification-standing', 'active')
  await expect(page.locator('[data-qualification-suspended]')).toHaveCount(0)
  await expect(page.locator('[data-qualification-history]')).toContainText('Suspended')

  await open(page, `/cranes/crew/${fixture.Milo.qualificationId}`)
  await qualificationAction(page, 'revoke', `${TAG} certificate withdrawn`)
  await expect(page.locator('[data-qualification-revoked]')).toContainText('certificate withdrawn')
  await expect(standing()).toHaveAttribute('data-qualification-standing', 'revoked')
  await expect(page.locator('[data-qualification-actions]')).toHaveCount(0)
  await expect(page.locator('[data-renew-qualification]')).toHaveText('Qualify again')
  expect((await qualificationRow(fixture.Milo.id, 'operator')).status).toBe('revoked')
})

test('the wallet card', async ({ page }) => {
  await login(page, 'admin@forge2.local')
  await open(page, `/cranes/crew/${fixture.Olive.qualificationId}/card`)
  const card = page.locator('[data-wallet-print]')

  await expect(card.locator('[data-card-name]')).toHaveText(fixture.Olive.name)
  await expect(card.locator('[data-card-role]')).toHaveText('Crane operator')
  await expect(card.locator('[data-card-employee]')).toContainText(`S20B-${RUN}-1`)
  await expect(card.locator('[data-card-types]')).toContainText('Overhead bridge crane')
  await expect(card.locator('[data-card-restrictions]')).toHaveText('Pendant control only')
  await expect(card.locator('[data-card-evaluator]')).toHaveText(fixture.Evan.name)
  await expect(card).toContainText('Cypress Bend')
  await expect(page.locator('[data-card-invalid]')).toHaveCount(0)
  await page.emulateMedia({ media: 'print' })
  await expect(page.locator('[data-print-hide]')).toBeHidden()
  await page.emulateMedia({ media: 'screen' })

  await open(page, `/cranes/crew/${fixture.Milo.qualificationId}/card`)
  await expect(page.locator('[data-card-invalid]')).toBeVisible()
  await expect(page.locator('[data-wallet-front]')).toContainText('NOT VALID: REVOKED')
  await expect(page.locator('[data-card-certificate]')).toContainText(`NCCCO CCO-${RUN}`)
})

test('the personnel page shows the crane crew qualifications', async ({ page }) => {
  await login(page, 'admin@forge2.local')
  await open(page, `/personnel/${fixture.Olive.id}`)
  const card = page.getByTestId('personnel-crane-card')

  await expect(card).toBeVisible()
  await expect(card.locator('[data-personnel-crane-row="operator"] [data-crew-standing]')).toHaveAttribute('data-crew-standing', 'active')
  await expect(card.locator('[data-personnel-crane-row="operator"]')).toContainText('Overhead bridge crane')
  await expect(card.locator('[data-personnel-crane-link]')).toHaveAttribute('href', `/cranes/crew/${fixture.Olive.qualificationId}`)

  await open(page, `/personnel/${fixture.Evan.id}`)
  await expect(page.getByTestId('personnel-crane-card')).toHaveCount(0)
})

// ---------------------------------------------------------------------------
// Lift plans
// ---------------------------------------------------------------------------

const live = page => page.locator('[data-live-panel]')

test('a draft lift plan saves with gaps; the live panel and the database list them', async ({ page }) => {
  await login(page, 'admin@forge2.local')
  await open(page, '/cranes/lifts/new')
  const form = page.locator('[data-lift-form]')

  await form.locator('input[name="title"]').fill(`${LAST} Set the chiller`)
  await form.locator('input[name="lift_date"]').fill(fixture.dbToday)
  await expect(live(page).locator('[data-live-problems]')).toContainText('Choose the crane.')
  await expect(live(page).locator('[data-live-problems]')).toContainText('Enter the load weight.')
  await expect(live(page).locator('[data-live-problems]')).toContainText('List the rigging gear for the lift.')
  await expect(live(page).locator('[data-live-percent]')).toHaveAttribute('data-live-percent', '')
  await form.locator('[data-lift-save]').click()
  await page.waitForURL(/\/cranes\/lifts\/[0-9a-f-]{36}$/)
  fixture.planId = page.url().split('/').pop()

  await expect(page.locator('[data-lift-status]')).toHaveAttribute('data-lift-status', 'draft')
  await expect(page.locator('[data-lift-verdict="problems"]')).toContainText('Choose the crane.')
  await expect(page.locator('[data-lift-verdict="problems"]')).toContainText('Name the crane operator.')
  const row = await planRow(fixture.planId)

  expect(row.status).toBe('draft')
  expect(row.planned_by).toBe(ADMIN)
  expect(row.lift_date).toBe(fixture.dbToday)
  expect(row.plan_number).toMatch(/^LP-\d{4}-\d{4}$/)
  fixture.planNumber = row.plan_number

  // Submitting now is refused with every problem listed.
  await page.locator('[data-lift-action="submit"]').click()
  await page.locator('[data-lift-dialog="submit"] [data-lift-confirm]').click()
  await expect(page.locator('[data-lift-error]')).toContainText('Describe the load.')
  await expect(page.locator('[data-lift-error-detail]')).toContainText('Choose the crane.')
  await expect(page.locator('[data-lift-error-detail]')).toContainText('List the rigging gear for the lift.')
  expect((await planRow(fixture.planId)).status).toBe('draft')
})

test('complete the plan: crane, rigging and crew; % of capacity and critical reasons change live', async ({ page }) => {
  await login(page, 'admin@forge2.local')
  await open(page, `/cranes/lifts/${fixture.planId}/edit`)
  const form = page.locator('[data-lift-form]')

  await form.locator('textarea[name="load_description"]').fill('Rooftop chiller, four pick points')
  await form.locator('input[name="load_weight_lb"]').fill('3000')
  await form.locator('select[name="weight_source"]').selectOption('scale')
  await form.locator('select[name="crane_id"]').selectOption(fixture.craneId)
  await form.locator('input[name="capacity_at_radius_lb"]').fill('10000')
  await form.locator('input[name="rigging_weight_lb"]').fill('50')
  for (const key of ['WR1', 'WR2', 'SH1']) {
    await form.locator('select[name="add_rigging"]').selectOption(fixture[key].id)
    await form.locator('[data-add-rigging]').click()
  }
  await form.locator(`[data-rigging-line="${fixture.SH1.tag}"] select[name="share"]`).selectOption('full')
  await form.locator('select[name="operator_personnel_id"]').selectOption(fixture.Olive.id)
  await form.locator('select[name="rigger_personnel_id"]').selectOption(fixture.Rita.id)
  await form.locator('select[name="signal_personnel_id"]').selectOption(fixture.Sam.id)
  await form.locator('select[name="communication"]').selectOption('radio')

  await expect(live(page).locator('[data-live-gross]')).toHaveAttribute('data-live-gross', '3050')
  await expect(live(page).locator('[data-live-percent]')).toHaveAttribute('data-live-percent', '30.5')
  await expect(live(page).locator('[data-live-category]')).toHaveAttribute('data-live-category', 'standard')
  await expect(live(page).locator('[data-live-ready]')).toBeVisible()
  await expect(form.locator(`[data-crew-picker="operator_personnel_id"] [data-crew-standing]`)).toHaveAttribute('data-crew-standing', 'active')
  await expect(form.locator(`[data-crew-picker="rigger_personnel_id"] [data-crew-standing]`)).toHaveAttribute('data-crew-standing', 'active')
  await expect(form.locator(`[data-rigging-line="${fixture.WR1.tag}"] [data-line-rated]`)).toHaveAttribute('data-line-rated', '6000')
  await expect(form.locator(`[data-rigging-line="${fixture.WR1.tag}"] [data-line-required]`)).toHaveAttribute('data-line-required', '1525')
  await expect(form.locator(`[data-rigging-line="${fixture.SH1.tag}"] [data-line-required]`)).toHaveAttribute('data-line-required', '3050')

  // A choker at 60° rates the sling at 6,000 × 0.75 × sin 60° = 3,897 lb.
  const wr1 = form.locator(`[data-rigging-line="${fixture.WR1.tag}"]`)

  await wr1.locator('select[name="hitch"]').selectOption('choker')
  await wr1.locator('input[name="sling_angle_deg"]').fill('60')
  await expect(wr1.locator('[data-line-rated]')).toHaveAttribute('data-line-rated', '3897')
  await expect(wr1.locator('[data-line-ok]')).toHaveAttribute('data-line-ok', 'yes')

  // A heavier load: 80.5% of capacity is a critical lift, and the choker is now short for its share.
  await form.locator('input[name="load_weight_lb"]').fill('8000')
  await expect(live(page).locator('[data-live-percent]')).toHaveAttribute('data-live-percent', '80.5')
  await expect(live(page).locator('[data-live-category]')).toHaveAttribute('data-live-category', 'critical')
  await expect(live(page).locator('[data-live-reasons]')).toContainText('80.5% of capacity (critical from 75%)')
  await expect(wr1.locator('[data-line-ok]')).toHaveAttribute('data-line-ok', 'no')
  const liveProblems = live(page).locator('[data-live-problems]')

  await expect(liveProblems).toContainText(`${fixture.WR1.tag}: rated 3,897 lb in a choker hitch at 60°, less than its share of the load (4,025 lb).`)
  await expect(liveProblems).toContainText('Name the lift director for a critical lift.')
  await expect(liveProblems).toContainText('Write out the lift steps for a critical lift.')

  // More critical reasons, live.
  await form.locator('input[name="over_occupied"]').check()
  await expect(live(page).locator('[data-live-reasons]')).toContainText('Over occupied areas')
  await form.locator('input[name="power_line_distance_ft"]').fill('15')
  await expect(live(page).locator('[data-live-reasons]')).toContainText('Within 20 ft of power lines')
  await expect(liveProblems).toContainText('Describe the power line precautions')
  await form.locator('input[name="power_line_distance_ft"]').fill('')
  await form.locator('input[name="over_occupied"]').uncheck()
  await expect(live(page).locator('[data-live-reasons] li')).toHaveCount(1)

  // A basket hitch fixes the sling; a director and steps complete the critical lift.
  await wr1.locator('select[name="hitch"]').selectOption('basket')
  await expect(wr1.locator('[data-line-rated]')).toHaveAttribute('data-line-rated', '10392')
  await expect(wr1.locator('[data-line-ok]')).toHaveAttribute('data-line-ok', 'yes')
  await form.locator('select[name="director_personnel_id"]').selectOption(fixture.Dana.id)
  await form.locator('textarea[name="steps"]').fill('1. Rig and test lift 6 in\n2. Raise and travel\n3. Set and unhook')
  await form.locator('textarea[name="hazards"]').fill('Roof edge; barricade below')
  await expect(live(page).locator('[data-live-ready]')).toBeVisible()
  await expect(live(page).locator('[data-live-checks]')).toHaveCount(0)

  await form.locator('[data-lift-save]').click()
  await page.waitForURL(new RegExp(`/cranes/lifts/${fixture.planId}$`))
  await expect(page.locator('[data-lift-verdict="ready"]')).toBeVisible()
  await expect(page.locator('[data-lift-percent]')).toHaveAttribute('data-lift-percent', '80.5')
  await expect(page.locator('[data-lift-category]')).toHaveAttribute('data-lift-category', 'critical')
  await expect(page.locator('[data-lift-crew-row="operator"] [data-crew-standing]')).toHaveAttribute('data-crew-standing', 'active')
  await expect(page.locator(`[data-lift-rigging-row="${fixture.WR1.tag}"]`)).toContainText('Basket at 60°')

  const lines = await rest(`forge_lift_plan_rigging?lift_plan_id=eq.${fixture.planId}&select=rigging_item_id,hitch,sling_angle_deg,share&order=sort_order`)

  expect(lines).toEqual([
    { rigging_item_id: fixture.WR1.id, hitch: 'basket', sling_angle_deg: 60, share: 'leg' },
    { rigging_item_id: fixture.WR2.id, hitch: 'vertical', sling_angle_deg: 90, share: 'leg' },
    { rigging_item_id: fixture.SH1.id, hitch: 'none', sling_angle_deg: null, share: 'full' }
  ])

  // The list shows it with its % and the critical badge.
  await open(page, `/cranes/lifts?q=${encodeURIComponent(LAST)}`)
  const listRow = page.locator(`[data-lift-row="${fixture.planNumber}"]`)

  await expect(listRow.locator('[data-lift-row-percent]')).toHaveAttribute('data-lift-row-percent', '80.5')
  await expect(listRow.locator('[data-lift-critical]')).toBeVisible()
  await expect(listRow).toContainText(fixture.craneLabel)
  await open(page, `/cranes/lifts?category=standard&q=${encodeURIComponent(LAST)}`)
  await expect(page.locator(`[data-lift-row="${fixture.planNumber}"]`)).toHaveCount(0)
})

const liftStep = async (page, name, note) => {
  await page.locator(`[data-lift-action="${name}"]`).click()
  const dialog = page.locator(`[data-lift-dialog="${name}"]`)

  await expect(dialog).toBeVisible()
  if (note) await dialog.locator('textarea[name="note"]').fill(note)
  await dialog.locator('[data-lift-confirm]').click()
  await expect(dialog).toBeHidden()
  await page.waitForLoadState('networkidle')
}

test('submit; the planner may not approve their own critical lift', async ({ page }) => {
  await login(page, 'admin@forge2.local')
  await open(page, `/cranes/lifts/${fixture.planId}`)
  await liftStep(page, 'submit')
  await expect(page.locator('[data-lift-status]')).toHaveAttribute('data-lift-status', 'submitted')
  await expect(page.locator('[data-lift-action="edit"]')).toHaveCount(0)
  const row = await planRow(fixture.planId)

  expect(row.status).toBe('submitted')
  expect(row.category).toBe('critical')
  expect(Number(row.percent_capacity)).toBe(80.5)

  await liftStep(page, 'approve')
  await expect(page.locator('[data-lift-error]')).toContainText('A critical lift must be approved by someone other than its planner.')
  expect((await planRow(fixture.planId)).status).toBe('submitted')
})

test('a second user with cranes.approve approves', async ({ page }) => {
  await setOverride(true)

  try {
    await login(page, 'user@forge2.local')
    await open(page, `/cranes/lifts/${fixture.planId}`)
    await liftStep(page, 'approve', 'Checked the chart and the rigging')
    await expect(page.locator('[data-lift-status]')).toHaveAttribute('data-lift-status', 'approved')
    const row = await planRow(fixture.planId)

    expect(row.status).toBe('approved')
    expect(row.approved_by).toBe(USER)
    await expect(page.locator('[data-lift-history]')).toContainText('Approved: Checked the chart and the rigging')

    // The planner is told.
    const events = await rest(`forge_notification_events?source_module=eq.cranes&resource_id=eq.${fixture.planId}&event_type=eq.lift_plan_approved&select=payload`)

    expect(events.map(event => event.payload.recipient_user_id)).toEqual([ADMIN])
  } finally {
    await setOverride(false)
  }
})

test('completing needs a shift inspection of the crane today', async ({ page }) => {
  await login(page, 'admin@forge2.local')
  await open(page, `/cranes/lifts/${fixture.planId}`)
  await liftStep(page, 'complete', 'Set without trouble')
  await expect(page.locator('[data-lift-error]')).toContainText('Do a shift inspection of the crane today before completing the lift.')
  expect((await planRow(fixture.planId)).status).toBe('approved')

  const items = (await rest(`forge_crane_inspection_items?kind=eq.frequent&archived_at=is.null&or=(organization_id.is.null,organization_id.eq.${ORG})&select=id,crane_groups`)).filter(
    item => !item.crane_groups || !item.crane_groups.length || item.crane_groups.includes('overhead')
  )
  const inspection = await rpc('forge_crane_record_inspection', {
    p_organization_id: ORG,
    p_crane_id: fixture.craneId,
    p_kind: 'frequent',
    p_actor_user_id: ADMIN,
    p_inspector_personnel_id: fixture.Olive.id,
    p_inspector_name: null,
    p_inspected_on: null,
    p_answers: items.map(item => ({ item_id: item.id, answer: 'ok' }))
  })

  expect(inspection.error).toBeUndefined()
  expect(inspection.result).toBe('pass')

  await open(page, `/cranes/lifts/${fixture.planId}`)
  await liftStep(page, 'complete', 'Set without trouble')
  await expect(page.locator('[data-lift-status]')).toHaveAttribute('data-lift-status', 'completed')
  await expect(page.locator('[data-lift-completed]')).toContainText('Set without trouble')
  await expect(page.locator('[data-lift-actions]')).toHaveCount(0)
  expect((await planRow(fixture.planId)).status).toBe('completed')
})

test('the printable lift plan', async ({ page }) => {
  await login(page, 'admin@forge2.local')
  await open(page, `/cranes/lifts/${fixture.planId}/print`)
  const sheet = page.locator('[data-lift-print]')

  await expect(sheet.locator('[data-print-title]')).toContainText(`${fixture.planNumber}: ${LAST} Set the chiller`)
  await expect(sheet).toContainText('80.5%')
  await expect(sheet).toContainText('Critical lift: 80.5% of capacity (critical from 75%)')
  await expect(sheet.locator('[data-print-rigging]')).toContainText(fixture.WR1.tag)
  await expect(sheet.locator('[data-print-signer="Crane operator"]')).toContainText(fixture.Olive.name)
  await expect(sheet.locator('[data-print-signer="Lift director"]')).toContainText(fixture.Dana.name)
  await expect(sheet.locator('[data-print-signer="Approver"]')).toContainText(/\S/)
  await page.emulateMedia({ media: 'print' })
  await expect(page.locator('[data-print-hide]')).toBeHidden()
  await page.emulateMedia({ media: 'screen' })
})

test('a personnel lift (OSHA 1926.1431): platform, proof test, 50% limit, then the pre-lift meeting and trial lift on the day', async ({ page }) => {
  await login(page, 'admin@forge2.local')
  await open(page, '/cranes/lifts/new')
  const form = page.locator('[data-lift-form]')
  const liveProblems = live(page).locator('[data-live-problems]')

  await form.locator('input[name="title"]').fill(`${LAST} Platform to the crane rail`)
  await form.locator('input[name="lift_date"]').fill(fixture.dbToday)
  await form.locator('textarea[name="load_description"]').fill('Two-person platform with two electricians')
  await form.locator('select[name="weight_source"]').selectOption('scale')
  await form.locator('select[name="crane_id"]').selectOption(fixture.craneId)
  await form.locator('input[name="capacity_at_radius_lb"]').fill('10000')
  await form.locator('input[name="rigging_weight_lb"]').fill('50')
  await form.locator('select[name="add_rigging"]').selectOption(fixture.SH1.id)
  await form.locator('[data-add-rigging]').click()
  await form.locator(`[data-rigging-line="${fixture.SH1.tag}"] select[name="share"]`).selectOption('full')
  await form.locator('select[name="operator_personnel_id"]').selectOption(fixture.Olive.id)
  await form.locator('select[name="rigger_personnel_id"]').selectOption(fixture.Rita.id)
  await form.locator('select[name="signal_personnel_id"]').selectOption(fixture.Sam.id)
  await form.locator('select[name="director_personnel_id"]').selectOption(fixture.Dana.id)
  await form.locator('select[name="communication"]').selectOption('radio')
  await form.locator('textarea[name="steps"]').fill('1. Trial lift with the platform empty\n2. Board\n3. Lift to the rail\n4. Lower')
  await form.locator('input[name="personnel_lift"]').check()

  const section = form.locator('[data-lift-section="personnel"]')

  await expect(section).toBeVisible()
  await expect(liveProblems).toContainText('OSHA 1926.1431(a)')
  await expect(liveProblems).toContainText("Record the platform's proof test")
  await section.locator('textarea[name="personnel_justification"]').fill('The rail is over the press line; no scaffold or aerial lift can reach it.')
  await section.locator('input[name="platform_description"]').fill('Two-person platform PP-7')
  for (const [name, value] of [
    ['platform_rated_capacity_lb', '1000'],
    ['platform_weight_lb', '600'],
    ['platform_max_occupants', '2'],
    ['platform_occupants', '2'],
    ['occupant_weight_lb', '450'],
    ['platform_gear_weight_lb', '100'],
    ['proof_test_load_lb', '1200'],
    ['proof_test_on', shift(-30)]
  ])
    await section.locator(`input[name="${name}"]`).fill(value)

  await expect(section.locator('[data-personnel-numbers]')).toHaveAttribute('data-personnel-numbers', '1150')
  await expect(form.locator('input[name="load_weight_lb"]')).toHaveValue('1150')
  await expect(liveProblems).toContainText("The proof test load (1,200 lb) is less than 125% of the platform's rated capacity (1,250 lb).")
  await section.locator('input[name="proof_test_load_lb"]').fill('1250')
  await expect(live(page).locator('[data-live-gross]')).toHaveAttribute('data-live-gross', '1200')
  await expect(live(page).locator('[data-live-category]')).toHaveAttribute('data-live-category', 'critical')
  await expect(live(page).locator('[data-live-reasons]')).toContainText('Lifts personnel')
  await expect(live(page).locator('[data-live-personnel-limit]')).toContainText('at most 50%')
  await form.locator('input[name="capacity_at_radius_lb"]').fill('2000')
  await expect(liveProblems).toContainText("A personnel lift may use at most 50% of the crane's capacity at the radius (OSHA 1926.1431(f)(1)(ii)). The loaded platform and rigging are 60%.")
  await form.locator('input[name="capacity_at_radius_lb"]').fill('10000')
  await expect(live(page).locator('[data-live-ready]')).toBeVisible()

  await form.locator('[data-lift-save]').click()
  await page.waitForURL(/\/cranes\/lifts\/[0-9a-f-]{36}$/)
  const planId = page.url().split('/').pop()

  await expect(page.locator('[data-lift-verdict="ready"]')).toBeVisible()
  await expect(page.locator('[data-lift-personnel] [data-personnel-summary]')).toContainText('Two-person platform PP-7')
  const saved = await planRow(planId)

  expect(saved).toMatchObject({ personnel_lift: true, platform_occupants: 2, proof_test_on: shift(-30) })
  expect(Number(saved.load_weight_lb)).toBe(1150)

  await liftStep(page, 'submit')
  await expect(page.locator('[data-lift-status]')).toHaveAttribute('data-lift-status', 'submitted')
  await setOverride(true)
  try {
    await login(page, 'user@forge2.local')
    await open(page, `/cranes/lifts/${planId}`)
    await liftStep(page, 'approve')
    await expect(page.locator('[data-lift-status]')).toHaveAttribute('data-lift-status', 'approved')
  } finally {
    await setOverride(false)
  }

  // The day: completing is refused until the pre-lift meeting and the trial lift are recorded.
  await login(page, 'admin@forge2.local')
  await open(page, `/cranes/lifts/${planId}`)
  await expect(page.locator('[data-personnel-day-problems]')).toContainText('Hold and record the pre-lift meeting')
  await liftStep(page, 'complete', 'Done')
  await expect(page.locator('[data-lift-error]')).toContainText('Hold and record the pre-lift meeting')
  await page.locator('[data-lift-error]').waitFor()
  await open(page, `/cranes/lifts/${planId}`)
  const steps = page.locator('[data-personnel-steps]')

  await steps.locator('[data-personnel-record="meeting"]').click()
  await expect(steps.locator('[data-personnel-error]')).toContainText('Say who took part')
  await steps.locator('textarea[name="meeting_note"]').fill('Olive, Sam, Dana and both electricians: signals, the exclusion zone, fall arrest, emergency lowering')
  await steps.locator('[data-personnel-record="meeting"]').click()
  await expect(page.locator('[data-personnel-meeting]')).toHaveAttribute('data-personnel-meeting', fixture.dbToday, { timeout: 120000 })
  await page.locator('[data-personnel-steps] [data-personnel-record="trial_lift"]').click()
  await expect(page.locator('[data-personnel-trial]')).toHaveAttribute('data-personnel-trial', fixture.dbToday, { timeout: 120000 })
  await expect(page.locator('[data-personnel-day-problems]')).toHaveCount(0)
  await expect(page.locator('[data-lift-history]')).toContainText('Pre-lift meeting held')

  await liftStep(page, 'complete', 'Both electricians up and down without trouble')
  await expect(page.locator('[data-lift-status]')).toHaveAttribute('data-lift-status', 'completed')
  const done = await planRow(planId)

  expect(done.status).toBe('completed')
  expect(done.prelift_meeting_by).toBe(ADMIN)
  expect(done.trial_lift_on).toBe(fixture.dbToday)

  await open(page, `/cranes/lifts/${planId}/print`)
  const sheet = page.locator('[data-lift-print] [data-print-personnel]')

  await expect(sheet).toContainText('Lifting personnel (OSHA 1926.1431)')
  await expect(sheet.locator('[data-personnel-meeting]')).toContainText('fall arrest')
  await expect(sheet).toContainText('needs at least 1,250 lb')
})

test('a view-only employee sees plans and crew but no plan, approve or qualify actions', async ({ page }) => {
  const draft = await rpc('forge_lift_plan_save', {
    p_organization_id: ORG,
    p_actor_user_id: ADMIN,
    p_lift_plan_id: null,
    p_data: { title: `${LAST} Second draft`, crane_id: fixture.craneId, lift_date: shift(2) },
    p_rigging: []
  })

  expect(draft.error).toBeUndefined()
  await login(page, 'user@forge2.local')
  await open(page, `/cranes/lifts/${draft}`)
  await expect(page.locator('[data-lift-page]')).toBeVisible()
  await expect(page.locator('[data-lift-actions]')).toHaveCount(0)
  await open(page, `/cranes/lifts/${fixture.planId}`)
  await expect(page.locator('[data-lift-status]')).toHaveAttribute('data-lift-status', 'completed')
  await open(page, '/cranes/lifts')
  await expect(page.locator('[data-new-lift-plan]')).toHaveCount(0)
  await open(page, '/cranes/lifts/new')
  expect(new URL(page.url()).pathname).toBe('/dashboard')

  await open(page, `/cranes/crew/${fixture.Olive.qualificationId}`)
  await expect(page.locator('[data-qualification-page]')).toBeVisible()
  await expect(page.locator('[data-qualification-actions]')).toHaveCount(0)
  await expect(page.locator('[data-renew-qualification]')).toHaveCount(0)
  await open(page, '/cranes/crew')
  await expect(page.locator('[data-qualify-crew]')).toHaveCount(0)
  await open(page, '/cranes/crew/new')
  expect(new URL(page.url()).pathname).toBe('/dashboard')
})
