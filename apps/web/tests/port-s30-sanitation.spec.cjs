/**
 * Port slice 30a browser checks: Grain Facilities Sanitation (setup, inspections, findings, dust).
 *
 * - A priority housekeeping area is added at a location.
 * - A built-in priority-area dust inspection: answers save on their own (kept after a reload), the live score shows a
 *   critical fail for the auto-fail question, and signing with a typed name completes it with a critical finding and
 *   a corrective action due in a day.
 * - The finding is closed with a note, and can be reopened.
 * - 3.2 mm of dust in the priority area is over the 1/8 in action level: the form warns while typing, and saving opens
 *   a critical finding, a corrective action and a notice.
 * - A built-in checklist is copied, a question added, then edited: version 1, then 2.
 * - A photo is uploaded to an inspection in progress and opens through the access check; another company's path doesn't.
 * - An employee without sanitation management rights gets no setup or checklist editing.
 *
 * Everything is tagged "PW-S30 ... <run>"; clean-up removes only this run's records (runs may overlap).
 *
 * Run from apps/web: SMOKE_BASE_URL=http://localhost:3000 npx playwright test tests/port-s30-sanitation.spec.cjs --reporter=line --workers=1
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
const TAG = 'PW-S30'
const RUN = Date.now().toString().slice(-6)
const AREA = `${TAG} Headhouse ${RUN}`
const CHECKLIST = `${TAG} Checklist ${RUN}`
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

test.beforeAll(async () => {
  const [builtIn] = await rest('forge_sanitation_templates?organization_id=is.null&code=eq.SAN-ELEV-PRIORITY&select=id')

  fixture.builtIn = builtIn.id
})

test.afterAll(async () => {
  psql(`begin; set local session_replication_role = replica;
    create temp table s30_areas on commit drop as select id from public.forge_sanitation_areas where organization_id = '${ORG}' and name = '${AREA}';
    create temp table s30_templates on commit drop as select id from public.forge_sanitation_templates where organization_id = '${ORG}' and name like '${CHECKLIST}%';
    create temp table s30_inspections on commit drop as select id from public.forge_sanitation_inspections where organization_id = '${ORG}' and (area_id in (select id from s30_areas) or template_id in (select id from s30_templates));
    create temp table s30_dust on commit drop as select id from public.forge_sanitation_dust where organization_id = '${ORG}' and (area_id in (select id from s30_areas) or inspection_id in (select id from s30_inspections));
    create temp table s30_findings on commit drop as select id from public.forge_sanitation_findings where organization_id = '${ORG}' and (area_id in (select id from s30_areas) or inspection_id in (select id from s30_inspections) or dust_id in (select id from s30_dust));
    create temp table s30_capas on commit drop as select id from public.forge_corrective_actions where organization_id = '${ORG}' and source_type = 'sanitation_finding' and source_id in (select id::text from s30_findings);
    delete from public.forge_notification_deliveries where event_id in (select id from public.forge_notification_events where resource_id in (select id from s30_capas union all select id from s30_findings union all select id from s30_dust));
    delete from public.forge_notification_events where resource_id in (select id from s30_capas union all select id from s30_findings union all select id from s30_dust);
    delete from public.forge_record_links where target_resource_id in (select id from s30_capas) or source_resource_id in (select id from s30_findings);
    delete from public.forge_corrective_action_activity where corrective_action_id in (select id from s30_capas);
    delete from public.forge_corrective_action_comments where corrective_action_id in (select id from s30_capas);
    delete from public.forge_corrective_actions where id in (select id from s30_capas);
    delete from public.forge_sanitation_activity where subject_id in (select id from s30_areas union all select id from s30_templates union all select id from s30_inspections union all select id from s30_findings union all select id from s30_dust);
    update public.forge_sanitation_dust set finding_id = null where id in (select id from s30_dust);
    delete from public.forge_sanitation_findings where id in (select id from s30_findings);
    delete from public.forge_sanitation_dust where id in (select id from s30_dust);
    delete from public.forge_sanitation_inspections where id in (select id from s30_inspections);
    delete from public.forge_sanitation_templates where id in (select id from s30_templates);
    delete from public.forge_sanitation_areas where id in (select id from s30_areas);
    commit;`)
})

test('a priority housekeeping area is added', async ({ page }) => {
  await login(page)
  await open(page, '/sanitation/areas/new?location=' + LOCATION)
  await page.locator('[data-area-form] input[name="name"]').fill(AREA)
  await page.locator('[data-area-form] select[name="area_type"]').selectOption('gallery')
  await page.locator('[data-area-form] input[name="is_priority"]').check()
  await page.locator('[data-area-form] input[name="priority_reason"]').fill('Within 35 ft of the inside bucket elevator')
  await page.locator('[data-save-area]').click()
  await page.waitForURL(url => url.pathname === '/sanitation/areas', { timeout: 120000 })
  await expect(page.locator(`[data-area="${AREA}"]`)).toContainText('priority housekeeping')

  const [area] = await rest(`forge_sanitation_areas?organization_id=eq.${ORG}&name=eq.${encodeURIComponent(AREA)}&select=id,is_priority`)

  expect(area.is_priority).toBe(true)
  fixture.area = area.id
})

test('an inspection autosaves, scores, signs and opens a finding with a corrective action', async ({ page }) => {
  await login(page)
  await open(page, `/sanitation/inspections/new?area=${fixture.area}&template=${fixture.builtIn}`)
  await page.locator('[data-start]').click()
  await page.waitForURL(url => /^\/sanitation\/inspections\/[0-9a-f-]{36}$/.test(url.pathname), { timeout: 120000 })
  fixture.inspection = page.url().split('/').pop()

  await page.locator('[data-question="p1"] [data-answer="pass"]').click()
  await page.locator('[data-question="p2"] [data-answer="fail"]').click()
  await page.locator('[data-question="p3"] [data-answer="na"]').click()
  await page.locator('[data-notes="p2"]').fill('Dust on the grinder housing')
  await expect(page.locator('[data-status]')).toHaveText('Critical fail')
  await expect(page.locator('[data-score]')).toHaveText('0%')
  await expect(page.locator('[data-save-state="saved"]')).toBeVisible({ timeout: 30000 })

  await open(page, '/sanitation/inspections/' + fixture.inspection)
  await expect(page.locator('[data-question="p2"] [data-answer="fail"]')).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('[data-notes="p2"]')).toHaveValue('Dust on the grinder housing')

  await page.locator('[data-signature-name]').fill('PW Inspector')
  await page.locator('[data-complete-inspection]').click()
  await expect(page.locator('[data-signature]')).toContainText('PW Inspector (typed)', { timeout: 120000 })
  await expect(page.locator('[data-inspection-summary]')).toContainText('Critical fail')
  await expect(page.locator('[data-inspection-findings]')).toContainText('Floors of enclosed grinding equipment areas')

  const [finding] = await rest(`forge_sanitation_findings?inspection_id=eq.${fixture.inspection}&select=id,severity,capa_id,stop_work`)

  expect(finding.severity).toBe('critical')
  expect(finding.capa_id).toBeTruthy()
  fixture.finding = finding.id

  const [capa] = await rest(`forge_corrective_actions?id=eq.${finding.capa_id}&select=source_type,severity,due_at`)

  expect(capa.source_type).toBe('sanitation_finding')
  expect(capa.severity).toBe('critical')
  expect(new Date(capa.due_at).getTime() - Date.now()).toBeLessThan(26 * 3600000)
})

test('a finding is closed with a note and reopened', async ({ page }) => {
  await login(page)
  await open(page, '/sanitation/findings/' + fixture.finding)
  await expect(page.locator('[data-finding-capa]')).toContainText('Corrective action')
  await page.locator('[data-move="closed"]').click()
  await page.locator('[data-finding-actions] textarea[name="note"]').fill('Vacuumed and measured under 1/8 in')
  await page.locator('[data-confirm-move="closed"]').click()
  await expect(page.locator('[data-close-note]')).toContainText('Vacuumed and measured under 1/8 in', { timeout: 60000 })
  await expect(page.locator('[data-finding-summary]')).toContainText('Closed')

  await page.locator('[data-move="open"]').click()
  await page.locator('[data-finding-actions] textarea[name="note"]').fill('Dust back by the next shift')
  await page.locator('[data-confirm-move="open"]').click()
  await expect(page.locator('[data-finding-summary]')).toContainText('Open', { timeout: 60000 })
  await expect(page.locator('[data-close-note]')).toHaveCount(0)
})

test('dust over the action level in a priority area opens a critical finding', async ({ page }) => {
  await login(page)
  await open(page, '/sanitation/dust/new?area=' + fixture.area)
  await page.locator('[data-dust-form] input[name="surface"]').fill('Beam')
  await page.locator('[data-dust-form] input[name="depth"]').fill('3.2')
  await page.locator('[data-dust-form] select[name="unit"]').selectOption('mm')
  await expect(page.locator('[data-dust-preview="over"]')).toContainText('Over the 1/8 in action level')
  await page.locator('[data-save-dust]').click()
  await page.waitForURL(url => url.pathname === '/sanitation/dust', { timeout: 120000 })

  const [dust] = await rest(`forge_sanitation_dust?area_id=eq.${fixture.area}&select=id,measurement_number,depth_in,exceeds,finding_id`)

  expect(dust.exceeds).toBe(true)
  expect(Number(dust.depth_in)).toBeCloseTo(0.126, 3)
  await expect(page.locator(`[data-dust-row="${dust.measurement_number}"]`)).toContainText('Over the action level')

  const [finding] = await rest(`forge_sanitation_findings?id=eq.${dust.finding_id}&select=severity,capa_id,regulation_refs`)

  expect(finding.severity).toBe('critical')
  expect(finding.capa_id).toBeTruthy()
  expect(finding.regulation_refs.join(' ')).toContain('1910.272(j)(2)')
})

test('a built-in checklist is copied and edited into a new version', async ({ page }) => {
  await login(page)
  await open(page, '/sanitation/templates/new?from=' + fixture.builtIn)
  await page.locator('[data-template-editor] input[name="name"]').fill(CHECKLIST)
  await page.locator('[data-add-question]').click()
  await page.locator('[data-question-label]').last().fill('Spilled grain cleaned up?')
  await page.locator('[data-save-template]').click()
  await page.waitForURL(url => /^\/sanitation\/templates\/[0-9a-f-]{36}$/.test(url.pathname), { timeout: 120000 })
  await expect(page.locator('h1')).toHaveText(CHECKLIST)
  await expect(page.locator('[data-template-question]')).toHaveCount(4)
  await expect(page.locator('main')).toContainText('version 1')
  fixture.template = page.url().split('/').pop()

  await page.locator('[data-edit-template]').click()
  await page.waitForURL(url => url.pathname.endsWith('/edit'), { timeout: 120000 })
  await page.locator('[data-add-question]').click()
  await page.locator('[data-question-label]').last().fill('Doors closed?')
  await page.locator('[data-save-template]').click()
  await page.waitForURL(url => url.pathname === '/sanitation/templates/' + fixture.template, { timeout: 120000 })
  await expect(page.locator('[data-template-question]')).toHaveCount(5)
  await expect(page.locator('main')).toContainText('version 2')
})

test('photos upload to an inspection in progress and open only through the access check', async ({ page }) => {
  await login(page)
  await open(page, `/sanitation/inspections/new?area=${fixture.area}&template=${fixture.template}`)
  await page.locator('[data-start]').click()
  await page.waitForURL(url => /^\/sanitation\/inspections\/[0-9a-f-]{36}$/.test(url.pathname), { timeout: 120000 })
  const id = page.url().split('/').pop()
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')

  const upload = await page.request.post(`${baseURL}/sanitation/inspections/${id}/photos`, { multipart: { file: { name: 'p.png', mimeType: 'image/png', buffer: png } } })

  expect(upload.status()).toBe(200)
  const { path: stored } = await upload.json()

  expect(stored).toContain(`/inspections/${id}/`)
  const view = await page.request.get(`${baseURL}/sanitation/photo?path=${encodeURIComponent(stored)}`, { maxRedirects: 0 })

  expect([302, 303, 307]).toContain(view.status())
  const other = await page.request.get(`${baseURL}/sanitation/photo?path=${encodeURIComponent('30000000-0000-4000-8000-000000000100/inspections/x/y')}`, { maxRedirects: 0 })

  expect(other.status()).toBe(404)
  const text = await page.request.post(`${baseURL}/sanitation/inspections/${id}/photos`, { multipart: { file: { name: 'a.png', mimeType: 'image/png', buffer: Buffer.from('not an image') } } })

  expect(text.status()).toBeGreaterThanOrEqual(400)
})

test('an employee without sanitation management rights gets no setup or checklist editing', async ({ page }) => {
  await login(page, 'user@forge2.local')
  await open(page, '/sanitation/areas')
  await expect(page.locator('[data-new-area], [data-new-zone], [data-standard-zones]')).toHaveCount(0)
  await open(page, '/sanitation/templates/' + fixture.template)
  await expect(page.locator('[data-edit-template], [data-copy-template]')).toHaveCount(0)
})
