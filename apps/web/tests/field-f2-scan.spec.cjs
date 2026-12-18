/**
 * Field slice F2 browser check: scanning, equipment and locations in the Field app, as the company admin on a phone.
 *
 * - Scanning an equipment QR opens its scan menu inside the Field app (tabs, Scan tab active); "Equipment details"
 *   goes to the Field equipment page instead of the full asset record.
 * - On the equipment page, marking it out of service needs a reason, turns the header red with the reason, and records
 *   a 'field_app' history row; returning it to service puts it back.
 * - The equipment list finds it by number and by the out-of-service filter.
 * - A location QR offers the location overview, which lists the out-of-service equipment there.
 * - Signed out, the same public-report QR shows the plain scan page, without the Field app.
 *
 * Rows are tagged "PW-F2 <run>"; clean-up removes them.
 *
 * Run from apps/web: SMOKE_BASE_URL=http://localhost:3000 npx playwright test tests/field-f2-scan.spec.cjs --reporter=line --workers=1
 */
const { execSync } = require('child_process')
const { test, expect } = require('@playwright/test')

const baseURL = process.env.SMOKE_BASE_URL || 'http://127.0.0.1:3000'
const DB_CONTAINER = process.env.SUPABASE_DB_CONTAINER || 'supabase_db_forge-industrial-safety-2-0'
const ORG = '20000000-0000-4000-8000-000000000100'
const ADMIN = '20000000-0000-4000-8000-000000000001'
const LOCATION = '20000000-0000-4000-8000-000000000300'
const RUN = Date.now().toString().slice(-6)
const TAG = `PW-F2 ${RUN}`
const ASSET_NUMBER = `PWF2-${RUN}`
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1'

test.describe.configure({ mode: 'serial' })
test.setTimeout(900000)
test.use({ userAgent: IPHONE, viewport: { width: 390, height: 844 }, hasTouch: true })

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

const first = output => output.trim().split(/\s+/)[0]

let assetId = ''
let assetToken = ''
let locationToken = ''

test.beforeAll(() => {
  assetId = first(
    psql(
      `insert into public.forge_assets (organization_id, asset_number, name, asset_type, status, location_id, created_by)
       values ('${ORG}', '${ASSET_NUMBER}', '${TAG} press', 'equipment', 'active', '${LOCATION}', '${ADMIN}') returning id;`
    )
  )
  assetToken = first(
    psql(
      `insert into public.forge_qr_codes (organization_id, qr_number, name, target_type, target_id, default_action, access_mode, created_by)
       values ('${ORG}', '${ASSET_NUMBER}-A', '${TAG} asset', 'asset', '${assetId}', 'scan_menu', 'public_report', '${ADMIN}') returning token;`
    )
  )
  locationToken = first(
    psql(
      `insert into public.forge_qr_codes (organization_id, qr_number, name, target_type, target_id, default_action, access_mode, created_by)
       values ('${ORG}', '${ASSET_NUMBER}-L', '${TAG} location', 'location', '${LOCATION}', 'scan_menu', 'signed_in', '${ADMIN}') returning token;`
    )
  )
})

test.afterAll(() => {
  psql(`
    delete from public.forge_qr_scans where qr_code_id in (select id from public.forge_qr_codes where organization_id = '${ORG}' and name like '${TAG}%');
    delete from public.forge_qr_scan_sessions where qr_code_id in (select id from public.forge_qr_codes where organization_id = '${ORG}' and name like '${TAG}%');
    delete from public.forge_qr_scan_rate_limits where qr_code_id in (select id from public.forge_qr_codes where organization_id = '${ORG}' and name like '${TAG}%');
    delete from public.forge_qr_codes where organization_id = '${ORG}' and name like '${TAG}%';
    delete from public.forge_asset_activity where organization_id = '${ORG}' and asset_id = '${assetId}';
    delete from public.forge_asset_status_history where organization_id = '${ORG}' and asset_id = '${assetId}';
    delete from public.forge_assets where organization_id = '${ORG}' and id = '${assetId}';
  `)
})

test('a scanned equipment code opens inside the Field app and links to the Field equipment page', async ({ page }) => {
  await login(page)
  await open(page, `/scan/${assetToken}`)

  await expect(page.locator('[data-field-app]')).toBeVisible({ timeout: 60000 })
  await expect(page.locator('[data-scan-field="true"]')).toBeVisible()
  await expect(page.getByRole('navigation', { name: /Field/i }).getByRole('link', { name: 'Scan' })).toHaveAttribute('aria-current', 'page')

  const details = page.getByRole('link', { name: /Equipment details/ })

  await expect(details).toHaveAttribute('href', `/field/equipment/${assetId}`)
  await details.click()
  await page.waitForURL(`**/field/equipment/${assetId}`)
  await expect(page.getByTestId('field-equipment-header')).toHaveAttribute('data-status', 'active')
  await expect(page.getByTestId('field-equipment-qr').getByRole('link')).toHaveAttribute('href', `/scan/${assetToken}`)
})

test('marking equipment out of service needs a reason and is recorded as a Field app change', async ({ page }) => {
  await login(page)
  await open(page, `/field/equipment/${assetId}`)

  await page.getByTestId('field-service-open').click()
  await page.getByTestId('field-service-reason').fill(`${TAG} hydraulic leak`)
  await page.getByTestId('field-service-submit').click()

  const header = page.getByTestId('field-equipment-header')

  await expect(header).toHaveAttribute('data-status', 'out_of_service', { timeout: 60000 })
  await expect(header).toContainText('OUT OF SERVICE')
  await expect(header).toContainText(`${TAG} hydraulic leak`)
  await expect(page.getByTestId('field-equipment-history')).toContainText('Field app')

  expect(psql(`select status from public.forge_assets where id = '${assetId}';`).trim()).toBe('out_of_service')
  expect(psql(`select source || '|' || coalesce(reason, '') from public.forge_asset_status_history where asset_id = '${assetId}' order by changed_at desc limit 1;`).trim()).toBe(
    `field_app|${TAG} hydraulic leak`
  )
})

test('the equipment list finds it by number and by the out-of-service filter', async ({ page }) => {
  await login(page)
  await open(page, `/field/equipment?all=1&q=${encodeURIComponent(ASSET_NUMBER)}`)
  await expect(page.locator(`[data-equipment="${ASSET_NUMBER}"]`)).toContainText('Out of service')

  await open(page, '/field/equipment?all=1&status=out_of_service')
  await expect(page.locator(`[data-equipment="${ASSET_NUMBER}"]`)).toBeVisible()
  await expect(page.getByTestId('equipment-out-filter')).toHaveAttribute('aria-pressed', 'true')
})

test('a location code offers the location overview, which lists the equipment out of service there', async ({ page }) => {
  await login(page)
  await open(page, `/scan/${locationToken}`)

  const overview = page.getByRole('link', { name: /Location overview/ })

  await expect(overview).toHaveAttribute('href', `/field/location/${LOCATION}`)
  await overview.click()
  await page.waitForURL(`**/field/location/${LOCATION}`)
  await expect(page.getByTestId('field-location-equipment')).toContainText(`${TAG} press`)
  await expect(page.getByTestId('field-location-lockouts')).toBeVisible()
})

test('returning equipment to service puts it back', async ({ page }) => {
  await login(page)
  await open(page, `/field/equipment/${assetId}`)

  await page.getByTestId('field-service-open').click()
  await page.getByTestId('field-service-submit').click()
  await expect(page.getByTestId('field-equipment-header')).toHaveAttribute('data-status', 'active', { timeout: 60000 })
  expect(psql(`select status from public.forge_assets where id = '${assetId}';`).trim()).toBe('active')
})

test('signed out, the code shows the plain scan page without the Field app', async ({ page }) => {
  await page.context().clearCookies()
  await open(page, `/scan/${assetToken}`)

  await expect(page.locator('[data-scan-page]')).toBeVisible({ timeout: 60000 })
  await expect(page.locator('[data-field-app]')).toHaveCount(0)
})
