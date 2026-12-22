/**
 * Port slice 37b browser checks: DVIRs copied from Forge 1.0.
 *
 * - 1.0 drew signatures as JPEG images: a copied DVIR shows the driver's and mechanic's (2.0 draws PNG ones), with its
 *   checklist answers and defect, waiting for the next driver's review.
 * - An older 1.0 DVIR with no driver's signature says 1.0 kept none, instead of a signing time.
 *
 * The records are written as the copy writes them (scripts/legacy-migration/migrate-tenant.cjs). Everything is tagged
 * "PW-S37B ... <run>"; clean-up removes only this run's records.
 *
 * Run from apps/web: SMOKE_BASE_URL=http://localhost:3000 npx playwright test tests/port-s37b-dvirs-copy.spec.cjs --reporter=line --workers=1
 */
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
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
const DB_CONTAINER = process.env.SUPABASE_DB_CONTAINER || 'supabase_db_forge-industrial-safety-2-0'
const ORG = '20000000-0000-4000-8000-000000000100'
const TAG = 'PW-S37B'
const RUN = Date.now().toString().slice(-6)
const VEHICLE = crypto.randomUUID()
const SIGNED = crypto.randomUUID()
const UNSIGNED = crypto.randomUUID()
// A real 1x1 JPEG, as 1.0's signature pad saved them.
const JPEG = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA='

test.describe.configure({ mode: 'serial' })
test.setTimeout(600000)

const psql = sql => execSync(`docker exec -i ${DB_CONTAINER} psql -U supabase_admin -d postgres -v ON_ERROR_STOP=1 -q -t -A`, { input: sql, stdio: ['pipe', 'pipe', 'pipe'] }).toString().trim()
const q = value => `'${String(value).replace(/'/g, "''")}'`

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

const signature = (at, name) => ({ image: JPEG, signedAt: at, signedByName: name, signedByUserId: null, signedByPersonnelId: null, method: 'drawn' })

const cleanup = () =>
  psql(`
    begin;
    set local session_replication_role = replica;
    delete from public.forge_fleet_dvir_defects where dvir_id in (${q(SIGNED)}, ${q(UNSIGNED)});
    delete from public.forge_fleet_dvirs where id in (${q(SIGNED)}, ${q(UNSIGNED)});
    delete from public.forge_fleet_vehicles where id = ${q(VEHICLE)};
    commit;
  `)

test.beforeAll(() => {
  const items = JSON.stringify([
    { id: 'brakes', answer: 'yes', notes: null },
    { id: 'mirrors', answer: 'no', notes: 'Cracked' }
  ])

  psql(`
    insert into public.forge_fleet_vehicles (id, organization_id, vehicle_number, unit_number, make) values (${q(VEHICLE)}, ${q(ORG)}, ${q(`${TAG}-VEH-${RUN}`)}, ${q(`${TAG}-${RUN}`)}, 'Mack');
    insert into public.forge_fleet_dvirs (id, organization_id, dvir_number, vehicle_id, trip_type, inspection_date, items, remarks, condition_satisfactory, status, driver_name, driver_signature,
                                          mechanic_action, mechanic_name, mechanic_signature, mechanic_signed_at, submitted_via, source_system, source_id, created_at) values
      (${q(SIGNED)}, ${q(ORG)}, ${q(`${TAG}-1-${RUN}`)}, ${q(VEHICLE)}, 'post_trip', '2025-07-01', ${q(items)}::jsonb, 'Mirror loose', false, 'needs_review', 'Pat Lee', ${q(JSON.stringify(signature('2025-07-01T22:00:00.000Z', 'Pat Lee')))}::jsonb,
       'corrected', 'Max Wrench', ${q(JSON.stringify(signature('2025-07-02T15:00:00.000Z', 'Max Wrench')))}::jsonb, '2025-07-02T15:00Z', 'import', 'forge_1x', ${q(`${TAG}-a-${RUN}`)}, '2025-07-01T22:00Z');
    insert into public.forge_fleet_dvir_defects (organization_id, dvir_id, vehicle_id, item_id, item_label, section, notes, status, resolved_at) values
      (${q(ORG)}, ${q(SIGNED)}, ${q(VEHICLE)}, 'mirrors', 'Mirrors', 'truck', 'Cracked', 'corrected', '2025-07-02T15:00Z');
    insert into public.forge_fleet_dvirs (id, organization_id, dvir_number, vehicle_id, trip_type, inspection_date, items, condition_satisfactory, status, driver_name, driver_signature, submitted_via, source_system, source_id, created_at) values
      (${q(UNSIGNED)}, ${q(ORG)}, ${q(`${TAG}-2-${RUN}`)}, ${q(VEHICLE)}, 'pre_trip', '2024-12-01', '[]'::jsonb, true, 'closed', 'Sam Ortiz',
       ${q(JSON.stringify({ image: null, signedAt: '2024-12-01T13:00:00.000Z', signedByName: 'Sam Ortiz', signedByUserId: null, signedByPersonnelId: null, method: 'none' }))}::jsonb, 'import', 'forge_1x', ${q(`${TAG}-b-${RUN}`)}, '2024-12-01T13:00Z');
  `)
})

test.afterAll(() => cleanup())

test("a copied DVIR shows 1.0's JPEG signatures, its answers and its defect", async ({ page }) => {
  await login(page)
  await open(page, `/fleet/dvirs/${SIGNED}`)

  const driver = page.getByTestId('dvir-sig-driver')
  const mechanic = page.getByTestId('dvir-sig-mechanic')

  await expect(driver).toContainText('Pat Lee')
  await expect(driver).toContainText('Signed')
  await expect(driver.locator('img')).toHaveAttribute('src', /^data:image\/jpeg;base64,/)
  await expect(mechanic).toContainText('Max Wrench')
  await expect(mechanic.locator('img')).toHaveAttribute('src', /^data:image\/jpeg;base64,/)
  await expect(page.getByTestId('dvir-sig-review')).toContainText('Not signed yet.')
  await expect(page.getByTestId('dvir-checklist-view')).toContainText('Cracked')
  expect(await driver.locator('img').evaluate(image => image.naturalWidth)).toBeGreaterThan(0)
})

test('a 1.0 DVIR with no driver signature says 1.0 kept none', async ({ page }) => {
  await login(page)
  await open(page, `/fleet/dvirs/${UNSIGNED}`)

  const driver = page.getByTestId('dvir-sig-driver')

  await expect(driver).toContainText('Sam Ortiz')
  await expect(driver).toContainText('Forge 1.0 kept no signature')
  await expect(driver).not.toContainText('Signed')
  await expect(driver.locator('img')).toHaveCount(0)
})
