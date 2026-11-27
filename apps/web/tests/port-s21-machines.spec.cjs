/**
 * Port slice 21 browser checks: Machine Safety.
 *
 * - Add a machine; add safeguards, one a light curtain mounted closer than 63 in/s x its stopping time, and see the warning.
 * - A pre-use inspection that passes; one where a safeguard fails takes the machine out of service, and it can't be
 *   returned to service until the defect is closed as repaired. A corrective action opens from the defect.
 * - A guarding risk assessment: draft, the problems that stop it being completed, then completed (read-only).
 * - The pre-use inspection from the machine's QR (locked until the employee identifies; an anonymous visitor on the
 *   inspection page is sent back with ?next=machine-pre-use).
 * - Company settings save.
 *
 * Run from apps/web: SMOKE_BASE_URL=http://localhost:3000 npx playwright test tests/port-s21-machines.spec.cjs --reporter=line --workers=1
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
const TAG = 'PW-S21'
const RUN = Date.now().toString().slice(-6)
const MACHINE = `${TAG} Press ${RUN}`
const CURTAIN = `${TAG} light curtain front ${RUN}`
const REAR = `${TAG} rear fixed guard ${RUN}`
const fixture = {}

test.describe.configure({ mode: 'serial' })
test.setTimeout(900000)

const rest = async (pathname, { method = 'GET', body } = {}) => {
  const response = await fetch(API_URL + '/rest/v1/' + pathname, {
    method,
    headers: { apikey: SERVICE_ROLE_KEY, Authorization: 'Bearer ' + SERVICE_ROLE_KEY, 'Content-Type': 'application/json', Prefer: 'return=representation' },
    body: body ? JSON.stringify(body) : undefined
  })
  const text = await response.text()

  if (!response.ok) throw new Error(`${method} ${pathname} failed: ${text}`)

  return text ? JSON.parse(text) : null
}

const psql = sql => execSync(`docker exec -i ${DB_CONTAINER} psql -U supabase_admin -d postgres -v ON_ERROR_STOP=1 -q -t -A`, { input: sql, stdio: ['pipe', 'pipe', 'pipe'] }).toString()

const open = async (page, url) => {
  await page.goto(baseURL + url, { timeout: 240000 })
  await page.waitForLoadState('networkidle')
}

async function login(page) {
  await page.goto(baseURL + '/auth/login', { timeout: 240000 })
  await page.locator('input[name="email"]').fill('admin@forge2.local')
  await page.locator('input[name="password"]').fill('ForgeDev2!')
  await page.getByRole('button', { name: /Sign in to Forge Industrial Safety 2\.0/i }).click()
  await page.waitForURL(url => !url.pathname.startsWith('/auth/login'), { timeout: 240000 })
}

const tomorrow = () => new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10)

/** Answer every checklist item and safeguard; `except` maps a label or safeguard description to another answer. */
const answerAll = async (form, value, except = {}) => {
  for (const row of await form.locator('[data-inspection-item], [data-inspection-safeguard]').all()) {
    const label = (await row.getAttribute('data-inspection-item')) || (await row.getAttribute('data-inspection-safeguard'))
    const wanted = except[label] || value
    const radio = row.locator(`input[type="radio"][value="${wanted}"]`)

    await radio.check()
    if (wanted === 'defect') await row.locator('input[name^="note-"]').fill('Broken in test')
  }
}

const identify = async (page, number) => {
  await expect(async () => {
    await page.getByLabel('Enter your employee number').fill(number)
    await expect(page.getByTestId('scan-identify').getByRole('button', { name: 'Continue' })).toBeEnabled({ timeout: 1000 })
  }).toPass({ timeout: 120000 })
  await Promise.all([
    page.waitForResponse(response => response.request().method() === 'POST' && response.url().includes('/scan/')),
    page.getByTestId('scan-identify').getByRole('button', { name: 'Continue' }).click()
  ])
}

test.beforeAll(async () => {
  fixture.savedSettings = psql(`select row_to_json(s) from public.forge_machine_settings s where organization_id = '${ORG}';`).trim()
  fixture.employeeNumber = `${TAG}-${RUN}`
  const [person] = await rest('forge_personnel', {
    method: 'POST',
    body: { organization_id: ORG, first_name: TAG, last_name: `Operator ${RUN}`, employee_number: fixture.employeeNumber, location_id: LOCATION, employment_status: 'active' }
  })

  fixture.personnelId = person.id
})

test.afterAll(async () => {
  psql(`begin; set local session_replication_role = replica;
    create temp table s21_machines on commit drop as select m.id, m.asset_id from public.forge_machines m join public.forge_assets a on a.id = m.asset_id where m.organization_id = '${ORG}' and a.name like '${TAG}%';
    create temp table s21_assessments on commit drop as select id from public.forge_machine_assessments where machine_id in (select id from s21_machines);
    create temp table s21_capas on commit drop as select id from public.forge_corrective_actions where organization_id = '${ORG}' and (
      (source_type = 'machine_defect' and source_id in (select id::text from public.forge_machine_defects where machine_id in (select id from s21_machines)))
      or (source_type = 'machine_hazard' and source_id in (select id::text from public.forge_machine_assessment_hazards where assessment_id in (select id from s21_assessments))));
    create temp table s21_qrs on commit drop as select id from public.forge_qr_codes where organization_id = '${ORG}' and name like '${TAG}%';
    delete from public.forge_qr_scans where qr_code_id in (select id from s21_qrs);
    delete from public.forge_qr_scan_sessions where qr_code_id in (select id from s21_qrs);
    delete from public.forge_qr_scan_rate_limits where qr_code_id in (select id from s21_qrs);
    delete from public.forge_machine_activity where machine_id in (select id from s21_machines) or assessment_id in (select id from s21_assessments);
    delete from public.forge_machine_assessment_hazards where assessment_id in (select id from s21_assessments);
    delete from public.forge_machine_assessments where id in (select id from s21_assessments);
    delete from public.forge_machine_defects where machine_id in (select id from s21_machines);
    delete from public.forge_machine_inspections where machine_id in (select id from s21_machines);
    delete from public.forge_machine_safeguards where machine_id in (select id from s21_machines);
    delete from public.forge_machine_notice_log where subject_id in (select id from s21_machines);
    delete from public.forge_machines where id in (select id from s21_machines);
    delete from public.forge_notification_deliveries where event_id in (select id from public.forge_notification_events where resource_id in (select id from s21_capas));
    delete from public.forge_notification_events where resource_id in (select id from s21_capas);
    delete from public.forge_record_links where target_resource_id in (select id from s21_capas) or source_resource_id in (select id from s21_machines);
    delete from public.forge_corrective_action_activity where corrective_action_id in (select id from s21_capas);
    delete from public.forge_corrective_action_comments where corrective_action_id in (select id from s21_capas);
    delete from public.forge_corrective_actions where id in (select id from s21_capas);
    delete from public.forge_qr_codes where id in (select id from s21_qrs);
    delete from public.forge_asset_maintenance where asset_id in (select asset_id from s21_machines);
    delete from public.forge_asset_status_history where asset_id in (select asset_id from s21_machines);
    delete from public.forge_asset_activity where asset_id in (select asset_id from s21_machines);
    delete from public.forge_assets where id in (select asset_id from s21_machines);
    delete from public.forge_machine_settings where organization_id = '${ORG}';
    ${fixture.savedSettings ? `insert into public.forge_machine_settings select * from json_populate_record(null::public.forge_machine_settings, '${fixture.savedSettings.replace(/'/g, "''")}'::json);` : ''}
    delete from public.forge_personnel_employment_events where personnel_id in (select id from public.forge_personnel where organization_id = '${ORG}' and first_name = '${TAG}');
    delete from public.forge_personnel where organization_id = '${ORG}' and first_name = '${TAG}';
    commit;`)
})

test('add a machine', async ({ page }) => {
  await login(page)
  await open(page, '/machines/new')
  const form = page.locator('[data-machine-form]')

  await form.locator('input[name="name"]').fill(MACHINE)
  await form.locator('select[name="location_id"]').selectOption(LOCATION)
  await form.locator('select[name="machine_type"]').selectOption('hydraulic_press')
  await form.locator('input[name="energy_sources"][value="electrical"]').check()
  await form.locator('input[name="hazards"][value="point_of_operation"]').check()
  await form.getByRole('button', { name: 'Add machine' }).click()
  await page.waitForURL(url => /^\/machines\/[0-9a-f-]{36}$/.test(url.pathname), { timeout: 240000 })

  fixture.machineId = new URL(page.url()).pathname.split('/').pop()
  const [machine] = await rest(`forge_machines?id=eq.${fixture.machineId}&select=asset_id,machine_type,energy_sources,hazards`)

  expect(machine).toMatchObject({ machine_type: 'hydraulic_press', energy_sources: ['electrical'], hazards: ['point_of_operation'] })
  fixture.assetId = machine.asset_id
  await expect(page.locator('[data-machine-standing]')).toContainText('No guarding risk assessment')
  await expect(page.locator('[data-loto-missing]')).toBeVisible()
})

test('safeguards: a light curtain mounted too close is flagged', async ({ page }) => {
  await login(page)
  await open(page, '/machines/' + fixture.machineId)

  const addGuard = async ({ type, description, ms, distance }) => {
    await page.locator('[data-add-safeguard]').click()
    const form = page.locator('[data-safeguard-form]')

    await form.locator('select[name="safeguard_type"]').selectOption(type)
    await form.locator('[name="description"]').fill(description)
    await form.locator('select[name="hazard"]').selectOption('point_of_operation')
    if (ms) {
      await form.locator('input[name="stopping_time_ms"]').fill(String(ms))
      await form.locator('input[name="safety_distance_in"]').fill(String(distance))
      await expect(form.locator('[data-safety-distance-hint]')).toContainText('12.6')
    }
    await form.locator('[data-safeguard-save]').click()
    await expect(page.locator(`[data-safeguard-row="${description}"]`)).toBeVisible({ timeout: 120000 })
  }

  await addGuard({ type: 'fixed_guard', description: REAR })
  await addGuard({ type: 'light_curtain', description: CURTAIN, ms: 200, distance: 6 })

  await expect(page.locator(`[data-safeguard-row="${CURTAIN}"] [data-safeguard-distance-warning]`)).toContainText('at least 12.6 in')
  await expect(page.locator(`[data-safeguard-row="${REAR}"] [data-safeguard-distance-warning]`)).toHaveCount(0)
  await expect(page.locator('[data-machine-standing]')).toContainText('12.6')

  const guards = await rest(`forge_machine_safeguards?machine_id=eq.${fixture.machineId}&select=description,safeguard_type,stopping_time_ms,safety_distance_in&order=created_at`)

  expect(guards.map(row => row.description)).toEqual([REAR, CURTAIN])
})

test('a pre-use inspection that passes', async ({ page }) => {
  await login(page)
  await open(page, `/machines/${fixture.machineId}/inspect?kind=pre_use`)
  const form = page.locator('[data-inspection-form="pre_use"]')

  await form.locator('select[name="inspector"]').selectOption(fixture.personnelId)
  await expect(form.locator(`[data-inspection-safeguard="${CURTAIN}"]`)).toBeVisible()
  await answerAll(form, 'ok')
  await expect(form.locator('[data-inspection-preview]')).toContainText('will pass')
  await form.getByRole('button', { name: 'Submit inspection' }).click()
  await page.waitForURL(url => url.pathname.startsWith('/machines/inspections/'), { timeout: 240000 })
  await expect(page.locator('[data-inspection-outcome]')).toHaveAttribute('data-inspection-outcome', 'pass')

  const [row] = await rest(`forge_machine_inspections?machine_id=eq.${fixture.machineId}&select=kind,result,source,inspector_personnel_id`)

  expect(row).toMatchObject({ kind: 'pre_use', result: 'pass', source: 'app', inspector_personnel_id: fixture.personnelId })
})

test('a failed safeguard takes the machine out of service until the defect is repaired; a corrective action opens from it', async ({ page }) => {
  await login(page)
  await open(page, `/machines/${fixture.machineId}/inspect?kind=pre_use`)
  const form = page.locator('[data-inspection-form="pre_use"]')

  await form.locator('select[name="inspector"]').selectOption(fixture.personnelId)
  await answerAll(form, 'ok', { [CURTAIN]: 'defect' })
  await expect(form.locator('[data-inspection-preview]')).toContainText('will be taken out of service')
  await form.getByRole('button', { name: 'Submit inspection' }).click()
  await page.waitForURL(url => url.pathname.startsWith('/machines/inspections/'), { timeout: 240000 })
  await expect(page.locator('[data-inspection-outcome]')).toHaveAttribute('data-inspection-outcome', 'out-of-service')

  const [asset] = await rest(`forge_assets?id=eq.${fixture.assetId}&select=status`)

  expect(asset.status).toBe('out_of_service')
  const defects = await rest(`forge_machine_defects?machine_id=eq.${fixture.machineId}&select=id,critical,status,safeguard_id`)

  expect(defects).toHaveLength(1)
  expect(defects[0]).toMatchObject({ critical: true, status: 'open' })
  fixture.defectId = defects[0].id

  await open(page, '/machines/' + fixture.machineId)
  await expect(page.locator('[data-out-of-service-banner]')).toBeVisible()

  // Return to service is refused while the critical defect is open.
  await page.locator('[data-machine-action="return"]').click()
  await page.locator('[data-machine-dialog="return"] [data-machine-confirm]').click()
  await expect(page.getByText(/open critical defect/).last()).toBeVisible()
  await expect.poll(async () => (await rest(`forge_assets?id=eq.${fixture.assetId}&select=status`))[0].status, { timeout: 10000 }).toBe('out_of_service')
  const dialog = page.locator('[data-machine-dialog="return"]')

  await expect(dialog.locator('[data-machine-confirm]')).toHaveText('Return to service', { timeout: 120000 })
  await dialog.getByRole('button', { name: 'Back' }).click()
  await expect(dialog).toHaveCount(0)

  // Corrective action from the defect.
  await page.locator(`[data-open-capa="${fixture.defectId}"]`).click()
  const capa = page.locator('[data-capa-dialog]')

  await capa.locator('input[name="capaDue"]').fill(tomorrow())
  await capa.locator('[data-capa-confirm]').click()
  await expect.poll(async () => (await rest(`forge_machine_defects?id=eq.${fixture.defectId}&select=capa_id`))[0].capa_id, { timeout: 120000 }).toBeTruthy()
  const [linked] = await rest(`forge_machine_defects?id=eq.${fixture.defectId}&select=capa_id`)
  const [action] = await rest(`forge_corrective_actions?id=eq.${linked.capa_id}&select=source_type,source_id`)

  expect(action).toMatchObject({ source_type: 'machine_defect', source_id: fixture.defectId })
  // The corrective action links back to the machine and to the defect on its page.
  const links = await rest(`forge_record_links?target_resource_id=eq.${linked.capa_id}&relationship_type=eq.generated_capa&select=source_resource_type,source_resource_id`)

  expect(links).toContainEqual({ source_resource_type: 'machine', source_resource_id: fixture.machineId })
  await open(page, '/corrective-actions/' + linked.capa_id)
  await expect(page.locator('[data-capa-source-link]')).toHaveAttribute('href', `/machines/${fixture.machineId}#defect-${fixture.defectId}`)
  await open(page, '/machines/' + fixture.machineId)
  await expect(page.locator('[data-defect-capa]').first()).toBeVisible()

  // Close the defect as repaired, then return to service.
  await page.locator(`[data-defect-close="${fixture.defectId}"]`).click()
  await page.locator('[data-defect-dialog] textarea[name="resolutionNote"]').fill('Replaced the light curtain receiver')
  await page.locator('[data-defect-dialog] [data-defect-confirm]').click()
  await expect.poll(async () => (await rest(`forge_machine_defects?id=eq.${fixture.defectId}&select=status`))[0].status, { timeout: 120000 }).toBe('repaired')

  await open(page, '/machines/' + fixture.machineId)
  await page.locator('[data-machine-action="return"]').click()
  await page.locator('[data-machine-dialog="return"] [data-machine-confirm]').click()
  await expect.poll(async () => (await rest(`forge_assets?id=eq.${fixture.assetId}&select=status`))[0].status, { timeout: 120000 }).not.toBe('out_of_service')
})

test('a guarding risk assessment: draft, problems, ISO 13849-1 PLr, completed', async ({ page }) => {
  // The light curtain is rated PL c (ISO 13849-1).
  await rest(`forge_machine_safeguards?machine_id=eq.${fixture.machineId}&description=eq.${encodeURIComponent(CURTAIN)}`, { method: 'PATCH', body: { performance_level: 'c' } })
  await login(page)
  await open(page, `/machines/${fixture.machineId}/assessments/new`)
  const row = page.locator('[data-hazard-row="1"]')

  await expect(row.locator('input[name="task"]')).toHaveValue('Normal operation')
  await row.getByLabel('Severity 1', { exact: true }).selectOption('4')
  await row.getByLabel('Probability 1', { exact: true }).selectOption('3')
  await page.locator('[data-assessment-save]').click()
  await page.waitForURL(url => /^\/machines\/assessments\/[0-9a-f-]{36}$/.test(url.pathname), { timeout: 240000 })
  await page.waitForLoadState('networkidle')
  fixture.assessmentId = new URL(page.url()).pathname.split('/').pop()

  const problems = page.locator('[data-assessment-problem]')

  await expect(problems.filter({ hasText: 'Name who led the assessment.' })).toHaveCount(1)
  await expect(problems.filter({ hasText: 'rate the risk that remains' })).toHaveCount(1)
  await expect(page.locator('[data-assessment-complete]')).toBeDisabled()

  const [draft] = await rest(`forge_machine_assessments?id=eq.${fixture.assessmentId}&select=status,assessment_number`)

  expect(draft.status).toBe('draft')
  expect(draft.assessment_number).toMatch(/^MA-\d{4}-\d{4}$/)

  await page.locator('select[name="assessor_personnel_id"]').selectOption(fixture.personnelId)
  const edit = page.locator('[data-hazard-row="1"]')

  await edit.getByLabel('Residual severity 1', { exact: true }).selectOption('4')
  await edit.getByLabel('Residual probability 1', { exact: true }).selectOption('1')
  // The safeguards for the hazard come pre-ticked; with none ticked the high initial risk needs a control named.
  await expect(edit.locator('[data-hazard-safeguards] input:checked')).toHaveCount(2)
  for (const name of [REAR, CURTAIN]) await edit.locator('[data-hazard-safeguards] label', { hasText: name }).locator('input').uncheck()
  await expect(problems.filter({ hasText: 'name the safeguards' })).toHaveCount(1)
  await edit.locator('[data-hazard-safeguards] label', { hasText: CURTAIN }).locator('input').check()
  await expect(page.locator('[data-assessment-ready]')).toBeVisible()

  // Required performance level: S2 / F2 / P1 needs PL d, more than the curtain's PL c; S1 / F2 / P1 needs PL b.
  await edit.getByLabel('PL severity 1', { exact: true }).selectOption('S2')
  await expect(problems.filter({ hasText: 'choose S, F and P' })).toHaveCount(1)
  await edit.getByLabel('PL frequency 1', { exact: true }).selectOption('F2')
  await edit.getByLabel('PL avoidance 1', { exact: true }).selectOption('P1')
  await expect(edit.locator('[data-hazard-plr]')).toHaveAttribute('data-hazard-plr', 'd')
  await expect(problems.filter({ hasText: 'is PL c, below the required PL d' })).toHaveCount(1)
  await expect(page.locator('[data-assessment-complete]')).toBeDisabled()
  await edit.getByLabel('PL severity 1', { exact: true }).selectOption('S1')
  await expect(edit.locator('[data-hazard-plr]')).toHaveAttribute('data-hazard-plr', 'b')
  await expect(page.locator('[data-assessment-ready]')).toBeVisible()
  await page.locator('[data-assessment-complete]').click()
  await expect(page.locator('[data-assessment-readonly]')).toBeVisible({ timeout: 120000 })
  await expect(page.locator('[data-assessment-print-status]')).toContainText('Completed')

  const [done] = await rest(`forge_machine_assessments?id=eq.${fixture.assessmentId}&select=status,next_review_on`)

  expect(done.status).toBe('completed')
  expect(done.next_review_on).toBeTruthy()
  const [machine] = await rest(`forge_machines?id=eq.${fixture.machineId}&select=assessment_due_on`)

  expect(machine.assessment_due_on).toBe(done.next_review_on)
  const [saved] = await rest(`forge_machine_assessment_hazards?assessment_id=eq.${fixture.assessmentId}&select=pl_severity,pl_frequency,pl_avoidance,required_pl`)

  expect(saved).toEqual({ pl_severity: 'S1', pl_frequency: 'F2', pl_avoidance: 'P1', required_pl: 'b' })
  await expect(page.locator('[data-hazard-plr]').first()).toHaveAttribute('data-hazard-plr', 'b')
})

test('the pre-use inspection from the machine QR', async ({ browser }) => {
  const token = crypto.randomBytes(24).toString('hex')
  const [qr] = await rest('forge_qr_codes', {
    method: 'POST',
    body: {
      organization_id: ORG,
      qr_number: `QR-S21-${RUN}`,
      token,
      name: `${TAG} machine ${RUN}`,
      target_type: 'asset',
      target_id: fixture.assetId,
      default_action: 'scan_menu',
      access_mode: 'employee_number',
      action_config: { reportIssue: true, markOutOfService: true, returnToService: true, employeeReturnToService: false, history: true }
    }
  })
  const context = await browser.newContext()
  const page = await context.newPage()

  await open(page, '/scan/' + token)
  await expect(page.getByTestId('scan-action-machine_pre_use')).toHaveAttribute('data-locked', 'identify')
  await expect(async () => {
    await page.getByTestId('scan-action-machine_pre_use').click()
    await expect(page.getByTestId('scan-identify')).toContainText('Then you can start the machine pre-use inspection.', { timeout: 2000 })
  }).toPass({ timeout: 120000 })

  await open(page, `/scan/${token}/machine`)
  expect(new URL(page.url()).searchParams.get('next')).toBe('machine-pre-use')

  await identify(page, fixture.employeeNumber)
  await page.waitForURL(url => url.pathname === `/scan/${token}/machine`, { timeout: 240000 })
  await page.waitForLoadState('networkidle')
  const form = page.locator('[data-inspection-form="pre_use"]')

  await expect(form.locator('[data-inspection-inspector]')).toContainText(`${TAG} Operator ${RUN}`)
  await expect(form.locator('select[name="inspector"]')).toHaveCount(0)
  await answerAll(form, 'ok')
  await form.getByRole('button', { name: 'Submit inspection' }).click()
  await page.waitForURL(url => url.pathname === `/scan/${token}`, { timeout: 240000 })

  const rows = await rest(`forge_machine_inspections?machine_id=eq.${fixture.machineId}&source=eq.qr_scan&select=id,kind,result,qr_code_id,inspector_personnel_id,performed_by_user_id`)

  expect(rows).toHaveLength(1)
  expect(rows[0]).toMatchObject({ kind: 'pre_use', result: 'pass', qr_code_id: qr.id, inspector_personnel_id: fixture.personnelId })
  const scans = await rest(`forge_qr_scans?qr_code_id=eq.${qr.id}&action=eq.inspection_complete&select=result,record_type,record_id`)

  expect(scans).toEqual([{ result: 'ok', record_type: 'machine_inspection', record_id: rows[0].id }])

  // Report a defect from the same QR: a critical one takes the machine out of service.
  await open(page, '/scan/' + token)
  await expect(page.getByTestId('scan-action-machine_defect')).toBeVisible()
  await open(page, `/scan/${token}/machine/defect`)
  const defectForm = page.locator('[data-scan-machine-defect-form]')
  const label = `${TAG} belt guard cracked ${RUN}`

  await defectForm.locator('input[name="defectLabel"]').fill(label)
  await defectForm.locator('textarea[name="defectDescription"]').fill('Crack along the lower edge')
  await defectForm.locator('input[name="defectCritical"]').check()
  await defectForm.locator('[data-scan-machine-defect-submit]').click()
  await expect(page.locator('[data-scan-machine-defect-done]')).toBeVisible({ timeout: 120000 })
  const reported = await rest(`forge_machine_defects?machine_id=eq.${fixture.machineId}&item_label=eq.${encodeURIComponent(label)}&select=id,critical,status,reported_by_personnel_id`)

  expect(reported).toHaveLength(1)
  expect(reported[0]).toMatchObject({ critical: true, status: 'open', reported_by_personnel_id: fixture.personnelId })
  const issueScans = await rest(`forge_qr_scans?qr_code_id=eq.${qr.id}&action=eq.report_issue&select=record_type,record_id`)

  expect(issueScans).toEqual([{ record_type: 'machine_defect', record_id: reported[0].id }])
  expect((await rest(`forge_assets?id=eq.${fixture.assetId}&select=status`))[0].status).toBe('out_of_service')
  await context.close()
})

test('company settings save', async ({ page }) => {
  await login(page)
  await open(page, '/machines/settings')
  const form = page.locator('[data-machine-settings-form]')

  await form.locator('input[name="expiry_notice_days"]').fill('21')
  await form.locator('input[name="periodic_inspection_days"]').fill('120')
  await form.getByRole('button', { name: 'Save settings' }).click()
  await expect
    .poll(async () => (await rest(`forge_machine_settings?organization_id=eq.${ORG}&select=expiry_notice_days,periodic_inspection_days`))[0] || null, { timeout: 120000 })
    .toEqual({ expiry_notice_days: 21, periodic_inspection_days: 120 })
})
