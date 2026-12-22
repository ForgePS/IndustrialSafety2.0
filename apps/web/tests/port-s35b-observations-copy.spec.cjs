/**
 * Port slice 35b browser checks: an observation and a risk copied from Forge 1.0.
 *
 * - A copied observation shows the names 1.0 recorded that 2.0 has no field for (people observed and who was at fault,
 *   reporter, assignee, 1.0's category) in a "From Forge 1.0" card, with its photos as evidence.
 * - A copied risk whose 1.0 owner isn't a 2.0 person shows the owner's name; one made in 2.0 shows no such card.
 *
 * The records are written as the copy writes them (scripts/legacy-migration/migrate-tenant.cjs). Everything is tagged
 * "PW-S35B ... <run>"; clean-up removes only this run's records.
 *
 * Run from apps/web: SMOKE_BASE_URL=http://localhost:3000 npx playwright test tests/port-s35b-observations-copy.spec.cjs --reporter=line --workers=1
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
const TAG = 'PW-S35B'
const RUN = Date.now().toString().slice(-6)
const OBS = crypto.randomUUID()
const RISK = crypto.randomUUID()
const NATIVE_RISK = crypto.randomUUID()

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

const cleanup = () =>
  psql(`
    delete from public.forge_record_evidence where organization_id = ${q(ORG)} and storage_path like ${q(`${ORG}/observation/legacy-1x/${TAG}-${RUN}/%`)};
    delete from public.forge_observations where organization_id = ${q(ORG)} and observation_number = ${q(`${TAG}-OBS-${RUN}`)};
    delete from public.forge_risks where organization_id = ${q(ORG)} and risk_number like ${q(`${TAG}-%-${RUN}`)};
  `)

test.beforeAll(() => {
  const custom = { source: 'forge_1x', type_in_1x: 'UNSAFE_BEHAVIOR', category_in_1x: 'Ergonomics', reported_by_name: 'Pat Lee', assigned_to_name: 'Sam Ortiz', people_observed: [{ name: 'Jo Smith', at_fault: true }, { name: 'Kim Diaz', at_fault: false }], follow_up_by: 'Sam Ortiz' }

  psql(`
    insert into public.forge_observations (id, organization_id, observation_number, status, observation_type, category_key, title, description, occurred_at, submitted_at, reporting_mode, initial_risk_band_key, closure_summary, closed_at, custom_data)
    values (${q(OBS)}, ${q(ORG)}, ${q(`${TAG}-OBS-${RUN}`)}, 'closed', 'UNSAFE', 'unsafe_act', ${q(`${TAG} Twisting while lifting ${RUN}`)}, 'Twisting while lifting bags', '2025-07-01T14:30Z', '2025-07-01T15:00Z', 'named', 'high', 'Corrective action: Retrained', '2025-07-03T14:00Z', ${q(JSON.stringify(custom))}::jsonb);
    insert into public.forge_record_evidence (organization_id, resource_type, resource_id, file_name, storage_bucket, storage_path, content_type, size_bytes, evidence_type, description, uploaded_by, uploaded_at, source_system)
    values (${q(ORG)}, 'observation', ${q(OBS)}, 'bagger.png', 'forge-evidence', ${q(`${ORG}/observation/legacy-1x/${TAG}-${RUN}/bagger.png`)}, 'image/png', 70, 'photo', 'Photo from Forge 1.0', null, now(), 'forge_1x');
    insert into public.forge_risks (id, organization_id, risk_number, title, description, status, source_type, source_reference, custom_data)
    values (${q(RISK)}, ${q(ORG)}, ${q(`${TAG}-COPIED-${RUN}`)}, ${q(`${TAG} Dust buildup ${RUN}`)}, 'control: Weekly vacuum', 'active', 'forge_1x', 'Risk register in Forge 1.0', ${q(JSON.stringify({ source: 'forge_1x', owner_name: 'Lee Gone' }))}::jsonb),
           (${q(NATIVE_RISK)}, ${q(ORG)}, ${q(`${TAG}-NATIVE-${RUN}`)}, ${q(`${TAG} Made in 2.0 ${RUN}`)}, 'Made in 2.0', 'draft', null, null, '{}'::jsonb);
  `)
})

test.afterAll(() => cleanup())

test('a copied observation shows what 1.0 recorded and its photo', async ({ page }) => {
  await login(page)
  await open(page, `/observations/${OBS}`)

  const card = page.getByTestId('observation-forge-1x')

  await expect(card).toBeVisible()
  await expect(card).toContainText('Jo Smith (at fault)')
  await expect(card).toContainText('Kim Diaz')
  await expect(card).not.toContainText('Kim Diaz (at fault)')
  await expect(card).toContainText('Ergonomics')
  await expect(card).toContainText('Pat Lee')
  await expect(card).toContainText('Sam Ortiz')
  await expect(page.getByText('bagger.png')).toBeVisible()
})

test("a copied risk shows its 1.0 owner; one made in 2.0 has no Forge 1.0 card", async ({ page }) => {
  await login(page)
  await open(page, `/risk-register/${RISK}`)
  await expect(page.getByTestId('risk-forge-1x')).toContainText('Lee Gone')

  await open(page, `/risk-register/${NATIVE_RISK}`)
  await expect(page.getByText(`${TAG} Made in 2.0 ${RUN}`).first()).toBeVisible()
  await expect(page.getByTestId('risk-forge-1x')).toHaveCount(0)
})
