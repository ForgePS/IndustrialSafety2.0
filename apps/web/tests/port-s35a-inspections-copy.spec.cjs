/**
 * Port slice 35a browser checks: an inspection copied from Forge 1.0.
 *
 * - Its photos and signature (kept as evidence by the copy) are listed on the inspection page, which had no evidence
 *   panel before this slice.
 * - The names 1.0 recorded that 2.0 has no field for (who performed and signed it, who was responsible) are shown in a
 *   "From Forge 1.0" card, and only on copied inspections.
 *
 * The inspection is written as the copy writes one (scripts/legacy-migration/migrate-tenant.cjs). Everything is tagged
 * "PW-S35A ... <run>"; clean-up removes only this run's records.
 *
 * Run from apps/web: SMOKE_BASE_URL=http://localhost:3000 npx playwright test tests/port-s35a-inspections-copy.spec.cjs --reporter=line --workers=1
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
const TAG = 'PW-S35A'
const RUN = Date.now().toString().slice(-6)
const COPIED = crypto.randomUUID()
const NATIVE = crypto.randomUUID()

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

const evidence = (kind, fileName, contentType, description) =>
  `insert into public.forge_record_evidence (organization_id, resource_type, resource_id, file_name, storage_bucket, storage_path, content_type, size_bytes, evidence_type, description, uploaded_by, uploaded_at, source_system)
   values (${q(ORG)}, 'inspection', ${q(COPIED)}, ${q(fileName)}, 'forge-evidence', ${q(`${ORG}/inspection/legacy-1x/${TAG}-${RUN}/${fileName}`)}, ${q(contentType)}, 70, ${q(kind)}, ${q(description)}, null, now(), 'forge_1x');`

const cleanup = () =>
  psql(`
    delete from public.forge_record_evidence where organization_id = ${q(ORG)} and storage_path like ${q(`${ORG}/inspection/legacy-1x/${TAG}-${RUN}/%`)};
    delete from public.forge_inspections where organization_id = ${q(ORG)} and inspection_number like ${q(`${TAG}-%-${RUN}`)};
  `)

test.beforeAll(() => {
  psql(`
    insert into public.forge_inspections (id, organization_id, inspection_number, inspection_date, status, result, completed_at, submitted_at, approved_at, closed_at, template_name_snapshot, custom_data)
    values (${q(COPIED)}, ${q(ORG)}, ${q(`${TAG}-COPIED-${RUN}`)}, '2025-08-04', 'closed', 'fail', '2025-08-04T16:00Z', '2025-08-04T16:00Z', '2025-08-04T16:00Z', '2025-08-04T16:00Z', 'Weekly walk',
            ${q(JSON.stringify({ source: 'forge_1x', title_in_1x: `${TAG} Mill walk ${RUN}`, performed_by_name: 'Pat Lee', signed_by_name: 'Pat Lee', responsible_name: 'Sam Ortiz' }))}::jsonb),
           (${q(NATIVE)}, ${q(ORG)}, ${q(`${TAG}-NATIVE-${RUN}`)}, '2025-08-05', 'draft', null, null, null, null, null, null, '{}'::jsonb);
    insert into public.forge_inspection_items (organization_id, inspection_id, item_key, section_key, section_label, prompt, response_type, finding_on, response_value, notes)
    values (${q(ORG)}, ${q(COPIED)}, 'guards', 'equipment', 'Equipment', 'Guards in place', 'yes_no_na', '{no}', 'no', 'Tail pulley guard off');
    ${evidence('photo', 'pulley.png', 'image/png', 'Photo from Forge 1.0: Guards in place')}
    ${evidence('signature', 'signature.png', 'image/png', 'Signature from Forge 1.0: Pat Lee')}
  `)
})

test.afterAll(() => cleanup())

test('a copied inspection shows its 1.0 photos, signature and the names 1.0 recorded', async ({ page }) => {
  await login(page)
  await open(page, `/inspections/${COPIED}`)

  await expect(page.getByText('Photo from Forge 1.0: Guards in place')).toBeVisible()
  await expect(page.getByText('Signature from Forge 1.0: Pat Lee')).toBeVisible()
  await expect(page.getByText('pulley.png')).toBeVisible()

  const card = page.getByTestId('inspection-forge-1x')

  await expect(card).toBeVisible()
  await expect(card).toContainText(`${TAG} Mill walk ${RUN}`)
  await expect(card).toContainText('Performed by')
  await expect(card).toContainText('Responsible for findings')
  await expect(card).toContainText('Sam Ortiz')
})

test("an inspection made in 2.0 has the evidence panel and no Forge 1.0 card", async ({ page }) => {
  await login(page)
  await open(page, `/inspections/${NATIVE}`)

  await expect(page.getByText(`${TAG}-NATIVE-${RUN}`).first()).toBeVisible()
  await expect(page.getByTestId('inspection-forge-1x')).toHaveCount(0)
  await expect(page.getByText(/Evidence/i).first()).toBeVisible()
})
