/**
 * Port slice 28f browser check: a supply unit inspection keeps photos, as 1.0 did.
 *
 * - A harness unit is inspected and fails. Its inspection page has the evidence panel, empty.
 * - A photo is uploaded there: it is listed on the page and stored as evidence on the inspection.
 *
 * Everything is tagged "PW-S28F ... <run>"; clean-up removes only this run's records and the uploaded file.
 *
 * Run from apps/web: SMOKE_BASE_URL=http://localhost:3000 npx playwright test tests/port-s28f-inspection-photos.spec.cjs --reporter=line --workers=1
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
const ADMIN = '20000000-0000-4000-8000-000000000001'
const TAG = 'PW-S28F'
const RUN = Date.now().toString().slice(-6)
const ROOM = `${TAG} Crib ${RUN}`
const HARNESS = `${TAG} Harness ${RUN}`
const PHOTO = `strap-${RUN}.png`
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64')
const fixture = {}

test.describe.configure({ mode: 'serial' })
test.setTimeout(900000)

const rest = async (pathname, { method = 'GET', body } = {}) => {
  const response = await fetch(API_URL + '/rest/v1/' + pathname, {
    method,
    headers: {
      apikey: SERVICE_ROLE_KEY,
      Authorization: 'Bearer ' + SERVICE_ROLE_KEY,
      'Content-Type': 'application/json',
      Prefer: 'return=representation'
    },
    body: body ? JSON.stringify(body) : undefined
  })
  const text = await response.text()

  if (!response.ok) throw new Error(`${method} ${pathname} failed: ${text}`)

  return text ? JSON.parse(text) : null
}

const rpc = (name, params) => rest('rpc/' + name, { method: 'POST', body: params })

const psql = sql =>
  execSync(`docker exec -i ${DB_CONTAINER} psql -U supabase_admin -d postgres -v ON_ERROR_STOP=1 -q -t -A`, {
    input: sql,
    stdio: ['pipe', 'pipe', 'pipe']
  }).toString()

const open = async (page, url) => {
  await page.goto(baseURL + url, { timeout: 240000 })
  await page.waitForLoadState('networkidle')
}

async function login(page, email = 'admin@forge2.local') {
  await page.context().clearCookies()
  await page.goto(baseURL + '/auth/login', { timeout: 240000 })
  await page.locator('input[name="email"]').fill(email)
  await page.locator('input[name="password"]').fill('ForgeDev2!')
  await page.getByRole('button', { name: /Sign in to Forge Industrial Safety 2\.0/i }).click()
  await page.waitForURL(url => !url.pathname.startsWith('/auth/login'), { timeout: 240000 })
}

const photos = () => rest(`forge_record_evidence?resource_type=eq.supply_inspection&resource_id=eq.${fixture.inspection}&select=file_name,evidence_type,storage_path`)

test.beforeAll(async () => {
  const actor = { p_organization_id: ORG, p_actor_user_id: ADMIN }

  fixture.room = await rpc('forge_supply_location_save', {
    ...actor,
    p_supply_location_id: null,
    p_data: { location_id: LOCATION, name: ROOM, code: `S8F-${RUN}` }
  })
  fixture.harness = await rpc('forge_supply_item_save', {
    ...actor,
    p_item_id: null,
    p_data: { name: HARNESS, inventory_type: 'serialized', serial_tracking: true, inspection_interval_days: '180' }
  })
  const received = await rpc('forge_supply_receive', {
    ...actor,
    p_data: { supply_location_id: fixture.room, item_id: fixture.harness, quantity: '1', serials: [`${TAG}-SN-${RUN}`] }
  })

  fixture.inspection = await rpc('forge_supply_inspect', {
    ...actor,
    p_serial_id: received.serial_ids[0],
    p_data: { result: 'fail', deficiencies: 'Frayed strap' }
  })
})

test.afterAll(async () => {
  const stored = fixture.inspection ? await photos().catch(() => []) : []

  for (const photo of stored) {
    await fetch(`${API_URL}/storage/v1/object/forge-evidence/${photo.storage_path}`, {
      method: 'DELETE',
      headers: { apikey: SERVICE_ROLE_KEY, Authorization: 'Bearer ' + SERVICE_ROLE_KEY }
    }).catch(() => null)
  }

  psql(`begin; set local session_replication_role = replica;
    create temp table s28f_rooms on commit drop as select id from public.forge_supply_locations where organization_id = '${ORG}' and name = '${ROOM}';
    create temp table s28f_items on commit drop as select id from public.forge_supply_items where organization_id = '${ORG}' and name = '${HARNESS}';
    delete from public.forge_record_evidence where resource_type = 'supply_inspection' and resource_id in (select id from public.forge_supply_inspections where item_id in (select id from s28f_items));
    delete from public.forge_supply_inspections where item_id in (select id from s28f_items);
    delete from public.forge_supply_movements where item_id in (select id from s28f_items);
    delete from public.forge_supply_activity where subject_id in (select id from public.forge_supply_serials where item_id in (select id from s28f_items));
    delete from public.forge_supply_serials where item_id in (select id from s28f_items);
    delete from public.forge_supply_stock where item_id in (select id from s28f_items);
    delete from public.forge_supply_activity where subject_id in (select id from s28f_items union all select id from s28f_rooms);
    delete from public.forge_supply_items where id in (select id from s28f_items);
    delete from public.forge_supply_locations where id in (select id from s28f_rooms);
    commit;`)
})

test('a photo is added to a failed inspection and kept on it', async ({ page }) => {
  await login(page)
  await open(page, `/supplies/inspections/${fixture.inspection}`)
  const panel = page.getByTestId('record-evidence')

  await expect(panel).toBeVisible()
  await expect(panel).toContainText('No evidence uploaded yet.')

  await panel.locator('input[name="file"]').setInputFiles({ name: PHOTO, mimeType: 'image/png', buffer: PNG })
  await panel.locator('select[name="evidenceType"]').selectOption('photo')
  await panel.locator('input[name="description"]').fill('Frayed strap')
  await panel.getByRole('button', { name: 'Upload' }).click()

  await expect.poll(async () => (await photos()).map(photo => `${photo.file_name}|${photo.evidence_type}`), { timeout: 60000 }).toEqual([`${PHOTO}|photo`])
  await open(page, `/supplies/inspections/${fixture.inspection}`)
  await expect(page.getByTestId('record-evidence')).toContainText(PHOTO)
})
