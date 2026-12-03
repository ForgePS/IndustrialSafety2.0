/**
 * Port slice 20 follow-up browser checks: the crane shift (frequent) inspection from the crane's QR.
 *
 * - An anonymous visitor on a crane's QR sees "Crane shift inspection" locked behind the employee number; a plain
 *   (non-crane) asset's QR has no such action. Identifying with ?next=crane-shift forwards to /scan/<token>/crane.
 * - The employee fills in the checklist as themselves (no inspector picker) and submits: the inspection is saved with
 *   source qr_scan, the QR id and the employee as inspector, the scan log has inspection_complete, and the page
 *   returns to the scan menu.
 * - A critical defect takes the crane out of service: the menu drops the action and the crane page says OUT OF SERVICE.
 *
 * Run from apps/web: SMOKE_BASE_URL=http://localhost:3000 npx playwright test tests/port-s20b-crane-scan.spec.cjs --reporter=line --workers=1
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
const ADMIN = '20000000-0000-4000-8000-000000000001'
const LOCATION = '20000000-0000-4000-8000-000000000300'
const TAG = 'PW-S20Q'
const RUN = Date.now().toString().slice(-6)
const LATCH = 'Hook safety latch present and closes'
const fixture = { qrs: {} }

test.describe.configure({ mode: 'serial' })
test.setTimeout(240000)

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

const rpc = async (name, params) => {
  const response = await fetch(API_URL + '/rest/v1/rpc/' + name, {
    method: 'POST',
    headers: { apikey: SERVICE_ROLE_KEY, Authorization: 'Bearer ' + SERVICE_ROLE_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify(params)
  })
  const text = await response.text()

  if (!response.ok) throw new Error(`${name} failed: ${text}`)

  return text ? JSON.parse(text) : null
}

const psql = sql => execSync(`docker exec -i ${DB_CONTAINER} psql -U supabase_admin -d postgres -v ON_ERROR_STOP=1 -q -t -A`, { input: sql, stdio: ['pipe', 'pipe', 'pipe'] }).toString()

const open = async (page, url) => {
  await page.goto(baseURL + url)
  await page.waitForLoadState('networkidle')
}

const makeQr = async (key, assetId) => {
  const token = crypto.randomBytes(24).toString('hex')
  const [row] = await rest('forge_qr_codes', {
    method: 'POST',
    body: {
      organization_id: ORG,
      qr_number: `QR-S20Q${key.toUpperCase()}-${RUN}`,
      token,
      name: `${TAG} ${key} ${RUN}`,
      target_type: 'asset',
      target_id: assetId,
      default_action: 'scan_menu',
      access_mode: 'employee_number',
      action_config: { reportIssue: true, markOutOfService: true, returnToService: true, employeeReturnToService: false, history: true }
    }
  })

  fixture.qrs[key] = { id: row.id, token }

  return fixture.qrs[key]
}

const identify = async (page, number) => {
  await expect(async () => {
    await page.getByLabel('Enter your employee number').fill(number)
    await expect(page.getByTestId('scan-identify').getByRole('button', { name: 'Continue' })).toBeEnabled({ timeout: 1000 })
  }).toPass({ timeout: 30000 })
  await Promise.all([
    page.waitForResponse(response => response.request().method() === 'POST' && response.url().includes('/scan/')),
    page.getByTestId('scan-identify').getByRole('button', { name: 'Continue' }).click()
  ])
}

const answerAll = async (form, value, except = {}) => {
  for (const item of await form.locator('[data-inspection-item]').all()) {
    const label = await item.getAttribute('data-inspection-item')

    await item.locator(`input[type="radio"][value="${except[label] || value}"]`).check()
  }
}

test.beforeAll(async () => {
  fixture.employeeNumber = `${TAG}-${RUN}`
  const [person] = await rest('forge_personnel', {
    method: 'POST',
    body: { organization_id: ORG, first_name: TAG, last_name: `Operator ${RUN}`, employee_number: fixture.employeeNumber, location_id: LOCATION, employment_status: 'active' }
  })

  fixture.personnelId = person.id
  fixture.craneId = await rpc('forge_crane_create', {
    p_organization_id: ORG,
    p_actor_user_id: ADMIN,
    p_data: { name: `${TAG} Jib ${RUN}`, location_id: LOCATION, crane_type: 'jib', rated_capacity_lb: 2000 }
  })
  fixture.craneAssetId = (await rest(`forge_cranes?id=eq.${fixture.craneId}&select=asset_id`))[0].asset_id
  const [plain] = await rest('forge_assets', {
    method: 'POST',
    body: { organization_id: ORG, asset_number: `${TAG}-P-${RUN}`, asset_type: 'equipment', name: `${TAG} Plain ${RUN}`, status: 'active', location_id: LOCATION, created_by: ADMIN }
  })

  fixture.plainAssetId = plain.id
  await makeQr('crane', fixture.craneAssetId)
  await makeQr('plain', plain.id)
})

test.afterAll(async () => {
  psql(`begin; set local session_replication_role = replica;
    create temp table s20q_assets on commit drop as select id from public.forge_assets where organization_id = '${ORG}' and (name like '${TAG}%' or asset_number like '${TAG}%');
    create temp table s20q_cranes on commit drop as select id from public.forge_cranes where asset_id in (select id from s20q_assets);
    create temp table s20q_qrs on commit drop as select id from public.forge_qr_codes where organization_id = '${ORG}' and name like '${TAG}%';
    delete from public.forge_qr_scans where qr_code_id in (select id from s20q_qrs);
    delete from public.forge_qr_scan_sessions where qr_code_id in (select id from s20q_qrs);
    delete from public.forge_qr_scan_rate_limits where qr_code_id in (select id from s20q_qrs);
    delete from public.forge_crane_activity where crane_id in (select id from s20q_cranes);
    delete from public.forge_crane_defects where crane_id in (select id from s20q_cranes);
    delete from public.forge_crane_inspections where crane_id in (select id from s20q_cranes);
    delete from public.forge_cranes where id in (select id from s20q_cranes);
    delete from public.forge_qr_codes where id in (select id from s20q_qrs);
    delete from public.forge_asset_status_history where asset_id in (select id from s20q_assets);
    delete from public.forge_asset_activity where asset_id in (select id from s20q_assets);
    delete from public.forge_assets where id in (select id from s20q_assets);
    delete from public.forge_personnel_employment_events where personnel_id in (select id from public.forge_personnel where organization_id = '${ORG}' and first_name = '${TAG}');
    delete from public.forge_personnel where organization_id = '${ORG}' and first_name = '${TAG}';
    commit;`)
})

test('crane QR offers the shift inspection (locked until the employee identifies); a plain asset does not', async ({ browser }) => {
  const context = await browser.newContext()
  const page = await context.newPage()

  await open(page, '/scan/' + fixture.qrs.plain.token)
  await expect(page.getByTestId('scan-actions')).toBeVisible()
  await expect(page.getByTestId('scan-action-crane_shift_inspection')).toHaveCount(0)

  await open(page, '/scan/' + fixture.qrs.crane.token)
  await expect(page.getByTestId('scan-action-crane_shift_inspection')).toHaveAttribute('data-locked', 'identify')
  await expect(async () => {
    await page.getByTestId('scan-action-crane_shift_inspection').click()
    await expect(page.getByTestId('scan-identify')).toContainText('Then you can start the crane shift inspection.', { timeout: 2000 })
  }).toPass({ timeout: 30000 })

  // The inspection page itself sends an anonymous visitor back to identify.
  await open(page, `/scan/${fixture.qrs.crane.token}/crane`)
  expect(new URL(page.url()).searchParams.get('next')).toBe('crane-shift')
  await context.close()
})

test('the identified employee passes a shift inspection from the QR', async ({ browser }) => {
  const context = await browser.newContext()
  const page = await context.newPage()
  const qr = fixture.qrs.crane

  await open(page, `/scan/${qr.token}?next=crane-shift`)
  await identify(page, fixture.employeeNumber)
  await page.waitForURL(url => url.pathname === `/scan/${qr.token}/crane`)
  await page.waitForLoadState('networkidle')

  const form = page.locator('[data-inspection-form="frequent"]')

  await expect(form.locator('[data-inspection-inspector]')).toContainText(`${TAG} Operator ${RUN}`)
  await expect(form.locator('select[name="inspector"]')).toHaveCount(0)
  await answerAll(form, 'ok')
  await expect(form.locator('[data-inspection-preview]')).toContainText('will pass')
  await form.getByRole('button', { name: 'Submit inspection' }).click()
  await page.waitForURL(url => url.pathname === `/scan/${qr.token}`)

  const [row] = await rest(`forge_crane_inspections?crane_id=eq.${fixture.craneId}&select=*`)

  expect(row).toMatchObject({ kind: 'frequent', result: 'pass', source: 'qr_scan', qr_code_id: qr.id, inspector_personnel_id: fixture.personnelId, performed_by_user_id: null })

  const scans = await rest(`forge_qr_scans?qr_code_id=eq.${qr.id}&action=eq.inspection_complete&select=result,record_type,record_id,personnel_id`)

  expect(scans).toEqual([{ result: 'ok', record_type: 'crane_inspection', record_id: row.id, personnel_id: fixture.personnelId }])
  fixture.context = context
})

test('a critical defect from the QR takes the crane out of service', async () => {
  const page = await fixture.context.newPage()
  const qr = fixture.qrs.crane

  await open(page, `/scan/${qr.token}/crane`)
  const form = page.locator('[data-inspection-form="frequent"]')

  await answerAll(form, 'ok', { [LATCH]: 'defect' })
  await form.locator(`[data-inspection-item="${LATCH}"] textarea, [data-inspection-item="${LATCH}"] input[name^="note-"]`).first().fill('Latch spring broken')
  await expect(form.locator('[data-inspection-preview]')).toContainText('will be taken out of service')
  await form.getByRole('button', { name: 'Submit inspection' }).click()
  await page.waitForURL(url => url.pathname === `/scan/${qr.token}`)
  await page.waitForLoadState('networkidle')

  const [asset] = await rest(`forge_assets?id=eq.${fixture.craneAssetId}&select=status`)

  expect(asset.status).toBe('out_of_service')
  await expect(page.getByTestId('scan-action-crane_shift_inspection')).toHaveCount(0)

  const [history] = await rest(`forge_asset_status_history?asset_id=eq.${fixture.craneAssetId}&select=source,qr_code_id&order=changed_at.desc&limit=1`)

  expect(history).toMatchObject({ source: 'crane_inspection', qr_code_id: qr.id })

  await open(page, `/scan/${qr.token}/crane`)
  await expect(page.getByTestId('scan-crane-notice')).toContainText('OUT OF SERVICE')
  await fixture.context.close()
})
