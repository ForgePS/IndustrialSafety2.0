/**
 * Stickers printed by Forge 1.0, opened in 2.0: a DVIR sticker and the labels of a sanitation location and a pest
 * device. The copy (scripts/legacy-migration/migrate-tenant.cjs) makes each a QR code on the copied record with the
 * sha256 of its 1.0 token; this makes the same rows and opens them by the 1.0 token, as the redirect from 1.0 and the
 * in-app scanner do.
 *
 * - /scan/<token>?next=dvir-pre_trip asks for the employee number, then opens that vehicle's DVIR.
 * - A sanitation label's bare token, typed in the scanner, opens its area or device.
 * - A label of another company, a sticker turned off and an unknown token open nothing.
 * - An equipment problem written without a connection, from a scanned 1.0 sticker, is filed when the phone sends it.
 * - A QR code whose token is rotated in 2.0 no longer opens from its 1.0 sticker.
 *
 * Run from the repository root: SMOKE_BASE_URL=http://localhost:3000 pnpm exec playwright test apps/web/tests/legacy-stickers.spec.cjs --workers=1
 */
const { execSync } = require('child_process')
const crypto = require('crypto')
const fs = require('fs')
const path = require('path')
const { test, expect } = require('@playwright/test')

const envPath = path.join(__dirname, '../.env.local')
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^([A-Z0-9_]+)=(.*)$/)
    if (match && !process.env[match[1]]) process.env[match[1]] = match[2]
  }
}

const baseURL = process.env.SMOKE_BASE_URL || 'http://127.0.0.1:3000'
const API_URL = process.env.API_URL || process.env.NEXT_PUBLIC_SUPABASE_URL
const SERVICE_ROLE_KEY = process.env.SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY
const ORG = '20000000-0000-4000-8000-000000000100'
const RUN = Date.now().toString().slice(-7) + crypto.randomBytes(2).toString('hex')
const ADMIN = '20000000-0000-4000-8000-000000000001'
const OTHER_ORG = crypto.randomUUID()

test.describe.configure({ mode: 'serial' })
test.setTimeout(180000)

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

const DB_CONTAINER = process.env.FORGE_DB_CONTAINER || 'supabase_db_forge-industrial-safety-2-0'
const psql = (sql, user = 'postgres') => execSync(`docker exec -i ${DB_CONTAINER} psql -U ${user} -d postgres -v ON_ERROR_STOP=1 -q -t -A`, { input: sql, stdio: ['pipe', 'pipe', 'pipe'] }).toString().trim()

/** Sanitation records are written only with its workflow setting on, as the app's functions and the copy do. */
const sanitation = sql => psql(`begin; set local forge.sanitation_workflow = 'on'; ${sql} commit;`)

const insert = async (table, body) => (await rest(table, { method: 'POST', body }))[0]

// As 1.0 makes them: 24 random bytes, base64url.
const legacyToken = () => crypto.randomBytes(24).toString('base64url')
const tokens = { dvir: legacyToken(), off: legacyToken(), area: legacyToken(), device: legacyToken(), other: legacyToken() }
const made = { vehicle: null, person: null, area: null, device: null, qr: {} }
const employeeNumber = 'STK-' + RUN

/** The QR code the copy makes for a 1.0 sticker. */
const sticker = async (key, organizationId, targetType, targetId, accessMode, status = 'active') => {
  made.qr[key] = await insert('forge_qr_codes', {
    organization_id: organizationId,
    qr_number: `QR-STK-${key}-${RUN}`,
    name: `Sticker ${key} ${RUN}`,
    status,
    target_type: targetType,
    target_id: targetId,
    default_action: 'scan_menu',
    access_mode: accessMode,
    action_config: { reportIssue: targetType === 'vehicle', history: targetType === 'vehicle', markOutOfService: false, returnToService: false, lotoView: false },
    legacy_token_hash: crypto.createHash('sha256').update(tokens[key]).digest('hex')
  })
}

const signIn = async page => {
  await page.goto(baseURL + '/auth/login')
  await page.locator('input[name="email"]').fill('admin@forge2.local')
  await page.locator('input[name="password"]').fill('ForgeDev2!')
  await page.getByRole('button', { name: /Sign in to Forge Industrial Safety 2\.0/i }).click()
  await page.waitForURL(url => !url.pathname.startsWith('/auth/login'), { timeout: 60000 })
}

/** Types a code in the in-app scanner (retried: a value typed before hydration is reset). */
const scanInApp = async (page, text) => {
  await page.goto(baseURL + '/scan')
  await expect(async () => {
    await page.getByPlaceholder('QR link or code').fill(text)
    await page.getByPlaceholder('QR link or code').press('Enter')
    await page.waitForURL(url => url.pathname !== '/scan', { timeout: 5000 })
  }).toPass({ timeout: 60000 })
}

test.beforeAll(async () => {
  const [location] = await rest(`locations?organization_id=eq.${ORG}&select=id&order=created_at&limit=1`)

  made.vehicle = await insert('forge_fleet_vehicles', { organization_id: ORG, vehicle_number: `STK-${RUN}`, unit_number: `STK${RUN}`, make: 'Mack', model: 'Granite', dot_regulated: true, status: 'active' })
  made.person = await insert('forge_personnel', { organization_id: ORG, first_name: 'Sticker', last_name: 'Driver' + RUN, employee_number: employeeNumber, employment_status: 'active' })
  made.area = { id: crypto.randomUUID() }
  made.device = { id: crypto.randomUUID() }
  sanitation(`insert into public.forge_sanitation_areas (id, organization_id, location_id, name) values ('${made.area.id}', '${ORG}', '${location.id}', 'Leg ${RUN}');
    insert into public.forge_sanitation_pest_devices (id, organization_id, location_id, device_number, device_type, target_pest, placement) values ('${made.device.id}', '${ORG}', '${location.id}', 'PD-${RUN}', 'trap', 'rodent', 'North wall ${RUN}');`)
  await sticker('dvir', ORG, 'vehicle', made.vehicle.id, 'employee_number')
  await sticker('off', ORG, 'vehicle', made.vehicle.id, 'employee_number', 'disabled')
  await sticker('area', ORG, 'sanitation_area', made.area.id, 'signed_in')
  await sticker('device', ORG, 'pest_device', made.device.id, 'signed_in')

  // Another company, which admin@forge2.local isn't in.
  await insert('organizations', { id: OTHER_ORG, name: `Sticker company ${RUN}`, slug: `sticker-${RUN}`, created_by: ADMIN })
  await rest(`organization_memberships?organization_id=eq.${OTHER_ORG}`, { method: 'DELETE' })
  const otherLocation = await insert('locations', { organization_id: OTHER_ORG, name: 'Elsewhere' })
  const otherArea = crypto.randomUUID()

  sanitation(`insert into public.forge_sanitation_areas (id, organization_id, location_id, name) values ('${otherArea}', '${OTHER_ORG}', '${otherLocation.id}', 'Other area ${RUN}');`)
  await sticker('other', OTHER_ORG, 'sanitation_area', otherArea, 'signed_in')
})

test.afterAll(async () => {
  try {
    // Sanitation records can't be deleted, even by the service role: triggers off, for exactly the rows made here.
    psql(
      `begin; set local session_replication_role = replica;
      create temp table s_reports on commit drop as select id, corrective_action_id from public.forge_qr_issue_reports where qr_code_id in (select id from public.forge_qr_codes where name like 'Sticker % ${RUN}');
      delete from public.forge_record_links where source_resource_id in (select corrective_action_id from s_reports);
      delete from public.forge_corrective_action_activity where corrective_action_id in (select corrective_action_id from s_reports);
      delete from public.forge_corrective_actions where id in (select corrective_action_id from s_reports);
      delete from public.forge_qr_issue_reports where id in (select id from s_reports);
      delete from public.forge_qr_scan_sessions where qr_code_id in (select id from public.forge_qr_codes where name like 'Sticker % ${RUN}');
      delete from public.forge_qr_scans where qr_code_id in (select id from public.forge_qr_codes where name like 'Sticker % ${RUN}');
      delete from public.forge_qr_scan_rate_limits where qr_code_id in (select id from public.forge_qr_codes where name like 'Sticker % ${RUN}');
      delete from public.forge_qr_codes where name like 'Sticker % ${RUN}';
      delete from public.forge_sanitation_pest_devices where device_number = 'PD-${RUN}';
      delete from public.forge_sanitation_areas where name in ('Leg ${RUN}', 'Other area ${RUN}');
      commit;`,
      'supabase_admin'
    )
    if (made.vehicle) await rest(`forge_fleet_vehicles?id=eq.${made.vehicle.id}`, { method: 'DELETE' })
    if (made.person) await rest(`forge_personnel?id=eq.${made.person.id}`, { method: 'DELETE' })
    await rest(`locations?organization_id=eq.${OTHER_ORG}`, { method: 'DELETE' })
    await rest(`organizations?id=eq.${OTHER_ORG}`, { method: 'DELETE' })
  } catch (error) {
    console.warn('cleanup failed:', error.message)
  }
})

test('a 1.0 DVIR sticker opens the DVIR of its vehicle, once the driver gives an employee number', async ({ page }) => {
  const token = made.qr.dvir.token

  await page.goto(`${baseURL}/scan/${tokens.dvir}?next=dvir-pre_trip`)
  await page.waitForURL(url => url.pathname === `/scan/${token}` && url.searchParams.get('next') === 'dvir-pre_trip')
  await expect(page.getByTestId('scan-target-name')).toContainText(`STK${RUN}`)
  await expect(async () => {
    await page.getByLabel('Enter your employee number').fill(employeeNumber)
    await expect(page.getByTestId('scan-identify').getByRole('button', { name: 'Continue' })).toBeEnabled({ timeout: 1000 })
  }).toPass({ timeout: 30000 })
  await page.getByTestId('scan-identify').getByRole('button', { name: 'Continue' }).click()
  await page.waitForURL(url => url.pathname === `/scan/${token}/dvir/pre_trip`)
  await expect(page.getByText(`STK${RUN}`).first()).toBeVisible()

  // The post-trip link, now that the driver is known on this sticker; and the sticker's printed link in the scanner.
  await page.goto(`${baseURL}/scan/${tokens.dvir}?next=dvir-post_trip`)
  await page.waitForURL(url => url.pathname === `/scan/${token}/dvir/post_trip`)
  await scanInApp(page, `https://company.example.com/dvir/${tokens.dvir}`)
  await page.waitForURL(url => url.pathname === `/scan/${token}/dvir/pre_trip`)
})

test('the bare token on a 1.0 sanitation label opens its area or pest device', async ({ page }) => {
  await signIn(page)
  await scanInApp(page, tokens.area)
  await page.waitForURL(url => url.pathname === `/scan/${made.qr.area.token}`)
  await expect(page.getByTestId('scan-target-name')).toContainText(`Leg ${RUN}`)
  await expect(page.getByTestId('scan-action-sanitation_area_record')).toHaveAttribute('href', `/sanitation/areas/${made.area.id}`)

  await scanInApp(page, tokens.device)
  await page.waitForURL(url => url.pathname === `/scan/${made.qr.device.token}`)
  await expect(page.getByTestId('scan-target-name')).toContainText(`North wall ${RUN}`)
  await expect(page.getByTestId('scan-action-sanitation_pest_check')).toHaveAttribute('href', `/sanitation/pests/${made.device.id}/check`)
})

test("another company's label, a sticker turned off and an unknown token open nothing", async ({ page }) => {
  await signIn(page)

  for (const token of [tokens.other, tokens.off, legacyToken()]) {
    await page.goto(`${baseURL}/scan/${token}`)
    await page.waitForURL(url => url.pathname === '/q/unavailable')
    await expect(page.getByText(RUN)).toHaveCount(0)
  }
})

test('an equipment problem kept on the phone from a 1.0 sticker is filed on its record', async ({ page }) => {
  await signIn(page)

  // What the Field app sends for a code scanned without a connection: the token as printed.
  const send = code =>
    page.evaluate(
      async ([organizationId, userId, scanned]) => {
        const payload = { reportId: crypto.randomUUID(), code: scanned, values: { description: 'Mirror cracked', priority: 'medium' }, photoCount: 0 }
        const response = await fetch('/field/offline/sync', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ v: 1, id: crypto.randomUUID(), organizationId, userId, kind: 'equipment.problem', payload, createdAt: Date.now() - 1000, sentAt: Date.now() }) })

        return { reportId: payload.reportId, ...(await response.json()) }
      },
      [ORG, ADMIN, code]
    )

  const sent = await send(tokens.dvir)

  expect(sent.status, JSON.stringify(sent)).toBe('done')
  const [report] = await rest(`forge_qr_issue_reports?id=eq.${sent.reportId}&select=qr_code_id,target_id`)

  expect(report).toEqual({ qr_code_id: made.qr.dvir.id, target_id: made.vehicle.id })

  for (const token of [tokens.other, tokens.off, legacyToken()]) expect((await send(token)).status).toBe('rejected')
})

test('rotating a QR code in 2.0 also stops the sticker 1.0 printed for it', async ({ page }) => {
  await signIn(page)
  await page.goto(`${baseURL}/qr/${made.qr.dvir.id}`)
  page.on('dialog', dialog => dialog.accept())

  // The page reloads itself with the new code.
  await expect(async () => {
    if (await page.getByText(made.qr.dvir.token).count()) await page.getByRole('button', { name: 'Rotate Token' }).click({ timeout: 5000 })
    await expect(page.getByText(made.qr.dvir.token)).toHaveCount(0, { timeout: 10000 })
    await expect(page.getByRole('button', { name: 'Rotate Token' })).toBeVisible({ timeout: 10000 })
  }).toPass({ timeout: 60000 })

  await page.goto(`${baseURL}/scan/${tokens.dvir}`)
  await page.waitForURL(url => url.pathname === '/q/unavailable')

  // Its new code works.
  const [{ token }] = await rest(`forge_qr_codes?id=eq.${made.qr.dvir.id}&select=token`)

  expect(token).not.toBe(made.qr.dvir.token)
  await page.goto(`${baseURL}/scan/${token}`)
  await expect(page.getByTestId('scan-target-name')).toContainText(`STK${RUN}`)
})
