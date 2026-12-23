/**
 * Port slice 35c browser checks: a JSA copied from Forge 1.0.
 *
 * - A copied JSA is a draft for review. Its "From Forge 1.0" card says what 1.0's status was, where it was, and who
 *   signed it in 1.0, with the drawn signature as evidence. Its steps, hazards and PPE show as 2.0's own.
 * - A JSA made in 2.0 shows no such card.
 *
 * The records are written as the copy writes them (scripts/legacy-migration/migrate-tenant.cjs). Everything is tagged
 * "PW-S35C ... <run>"; clean-up removes only this run's records.
 *
 * Run from apps/web: SMOKE_BASE_URL=http://localhost:3000 npx playwright test tests/port-s35c-jsas-copy.spec.cjs --reporter=line --workers=1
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
const TAG = 'PW-S35C'
const RUN = Date.now().toString().slice(-6)
const JSA = crypto.randomUUID()
const NATIVE_JSA = crypto.randomUUID()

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
    delete from public.forge_record_evidence where organization_id = ${q(ORG)} and storage_path like ${q(`${ORG}/jsa/legacy-1x/${TAG}-${RUN}/%`)};
    delete from public.forge_jsas where organization_id = ${q(ORG)} and jsa_number like ${q(`${TAG}-%-${RUN}`)};
  `)

test.beforeAll(() => {
  const custom = {
    source: 'forge_1x',
    status_in_1x: 'ACKNOWLEDGED',
    location_in_1x: 'Bin 4',
    crew_sign_offs_1x: [
      { name: 'Pat Lee', at: '2025-06-02T13:00:00.000Z', signed: 'drawn' },
      { name: 'Sam Ortiz', at: '2025-06-02T13:05:00.000Z', signed: 'typed' }
    ]
  }
  const step = crypto.randomUUID()
  const hazard = crypto.randomUUID()

  psql(`
    insert into public.forge_jsas (id, organization_id, jsa_number, title, task_name, work_area, status, version, source_type, custom_data)
    values (${q(JSA)}, ${q(ORG)}, ${q(`${TAG}-COPIED-${RUN}`)}, ${q(`${TAG} Change the auger ${RUN}`)}, 'Replace the auger flighting', 'Bin 4', 'draft', 1, 'custom', ${q(JSON.stringify(custom))}::jsonb),
           (${q(NATIVE_JSA)}, ${q(ORG)}, ${q(`${TAG}-NATIVE-${RUN}`)}, ${q(`${TAG} Made in 2.0 ${RUN}`)}, null, null, 'draft', 1, 'custom', '{}'::jsonb);
    insert into public.forge_jsa_steps (id, organization_id, jsa_id, step_number, title, sort_order) values
      (gen_random_uuid(), ${q(ORG)}, ${q(JSA)}, 1, 'Lock out the auger', 10),
      (${q(step)}, ${q(ORG)}, ${q(JSA)}, 2, 'Hazards and controls from Forge 1.0 (move each to its step)', 20);
    insert into public.forge_jsa_hazards (id, organization_id, jsa_id, step_id, hazard_description, sort_order) values (${q(hazard)}, ${q(ORG)}, ${q(JSA)}, ${q(step)}, 'Pinch points', 10);
    insert into public.forge_jsa_ppe_items (organization_id, jsa_id, label, required, sort_order) values (${q(ORG)}, ${q(JSA)}, 'Safety glasses', true, 10);
    insert into public.forge_record_evidence (organization_id, resource_type, resource_id, file_name, storage_bucket, storage_path, content_type, size_bytes, evidence_type, description, uploaded_by, uploaded_at, source_system)
    values (${q(ORG)}, 'jsa', ${q(JSA)}, 'signature.png', 'forge-evidence', ${q(`${ORG}/jsa/legacy-1x/${TAG}-${RUN}/signature.png`)}, 'image/png', 70, 'signature', 'Crew sign-off in Forge 1.0: Pat Lee, 2025-06-02', null, now(), 'forge_1x');
  `)
})

test.afterAll(() => cleanup())

test('a copied JSA is a draft that shows what 1.0 recorded', async ({ page }) => {
  await login(page)
  await open(page, `/jsas/${JSA}`)

  const card = page.getByTestId('jsa-forge-1x')

  await expect(card).toBeVisible()
  await expect(card).toContainText('ACKNOWLEDGED. Copied as a draft for review and approval in 2.0.')
  await expect(card).toContainText('Bin 4')
  await expect(card).toContainText('Pat Lee, 2025-06-02 (signature in evidence)')
  await expect(card).toContainText('Sam Ortiz, 2025-06-02 (typed name)')
  await expect(page.getByText('Lock out the auger').first()).toBeVisible()
  await expect(page.getByText('Pinch points').first()).toBeVisible()
  await expect(page.getByText('Crew sign-off in Forge 1.0: Pat Lee, 2025-06-02').first()).toBeVisible()
})

test('a JSA made in 2.0 has no Forge 1.0 card', async ({ page }) => {
  await login(page)
  await open(page, `/jsas/${NATIVE_JSA}`)
  await expect(page.getByText(`${TAG} Made in 2.0 ${RUN}`).first()).toBeVisible()
  await expect(page.getByTestId('jsa-forge-1x')).toHaveCount(0)
})
