/**
 * Port slice 30e browser checks: photos copied from 1.0 open through the sanitation photo link.
 *
 * A copied record lists each 1.0 photo as 1x:<evidence id>, the evidence being on that record (forge_record_evidence).
 * - A 1.0 photo on an inspection opens from where it is stored.
 * - The same reference doesn't open when its evidence is archived, is on something other than a sanitation record, or
 *   belongs to another company; nor does a reference that isn't an evidence id.
 *
 * Everything is tagged "PW-S30E ... <run>"; clean-up removes only this run's records.
 *
 * Run from apps/web: SMOKE_BASE_URL=http://localhost:3000 npx playwright test tests/port-s30e-sanitation.spec.cjs --reporter=line --workers=1
 */
const fs = require('fs')
const path = require('path')
const { randomUUID } = require('crypto')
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
const OTHER_ORG = '30000000-0000-4000-8000-000000000100'
const LOCATION = '20000000-0000-4000-8000-000000000300'
const RUN = Date.now().toString().slice(-6)
const TAG = `PW-S30E ${RUN}`
const INSPECTION = randomUUID()
const OBJECT = `${ORG}/sanitation/pw-s30e-${RUN}.png`
const ev = { shown: randomUUID(), archived: randomUUID(), elsewhere: randomUUID(), otherOrg: randomUUID() }
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')

test.describe.configure({ mode: 'serial' })
test.setTimeout(600000)

const psql = sql => execSync(`docker exec -i ${DB_CONTAINER} psql -U supabase_admin -d postgres -v ON_ERROR_STOP=1 -q -t -A`, { input: sql, stdio: ['pipe', 'pipe', 'pipe'] }).toString()
const q = value => `'${String(value).replace(/'/g, "''")}'`

const storageObject = (method, body) =>
  fetch(`${API_URL}/storage/v1/object/forge-evidence/${OBJECT}`, {
    method,
    headers: { apikey: SERVICE_ROLE_KEY, Authorization: 'Bearer ' + SERVICE_ROLE_KEY, 'Content-Type': 'image/png', 'x-upsert': 'true' },
    body
  })

async function login(page) {
  await page.goto(baseURL + '/auth/login', { timeout: 240000 })
  await page.locator('input[name="email"]').fill('admin@forge2.local')
  await page.locator('input[name="password"]').fill('ForgeDev2!')
  await page.getByRole('button', { name: /Sign in to Forge Industrial Safety 2\.0/i }).click()
  await page.waitForURL(url => !url.pathname.startsWith('/auth/login'), { timeout: 240000 })
}

test.beforeAll(async () => {
  const upload = await storageObject('POST', PNG)

  if (!upload.ok) throw new Error('Upload failed: ' + (await upload.text()))
  const evidence = (id, org, type, resource, archived = false) =>
    `(${q(id)}, ${q(org)}, ${q(type)}, ${q(resource)}, 'p.png', ${q(id === ev.shown ? OBJECT : `${OBJECT}.${id}`)}, 'image/png', ${PNG.length}, 'photo', ${q(TAG)}, ${archived ? 'now()' : 'null'}, 'forge-evidence', 'forge_1x')`

  psql(`begin;
    select set_config('forge.sanitation_workflow', 'on', true);
    insert into public.forge_sanitation_inspections (id, organization_id, location_id, category, inspection_number, title, template_name, template_version, sections, status)
      values (${q(INSPECTION)}, ${q(ORG)}, ${q(LOCATION)}, 'general', public.forge_sanitation_next_number(${q(ORG)}, 'SAN'), ${q(TAG)}, ${q(TAG)}, 1, '[]'::jsonb, 'in_progress');
    insert into public.forge_record_evidence (id, organization_id, resource_type, resource_id, file_name, storage_path, content_type, size_bytes, evidence_type, description, archived_at, storage_bucket, source_system) values
      ${evidence(ev.shown, ORG, 'sanitation_inspection', INSPECTION)},
      ${evidence(ev.archived, ORG, 'sanitation_inspection', INSPECTION, true)},
      ${evidence(ev.elsewhere, ORG, 'incident', INSPECTION)},
      ${evidence(ev.otherOrg, OTHER_ORG, 'sanitation_inspection', INSPECTION)};
    commit;`)
})

test.afterAll(async () => {
  psql(`begin; set local session_replication_role = replica;
    delete from public.forge_record_evidence where description = ${q(TAG)};
    delete from public.forge_sanitation_activity where subject_id = ${q(INSPECTION)};
    delete from public.forge_sanitation_inspections where id = ${q(INSPECTION)};
    commit;`)
  await storageObject('DELETE')
})

test('a 1.0 photo opens from where it is stored, and only from its own record', async ({ page }) => {
  await login(page)
  const open = reference => page.request.get(`${baseURL}/sanitation/photo?path=${encodeURIComponent(reference)}`, { maxRedirects: 0 })

  const shown = await open(`1x:${ev.shown}`)

  expect([302, 303, 307]).toContain(shown.status())
  expect(shown.headers().location).toContain(`forge-evidence/${OBJECT}`)
  const image = await page.request.get(shown.headers().location)

  expect(image.status()).toBe(200)
  expect(Buffer.from(await image.body()).equals(PNG)).toBe(true)

  for (const [label, reference] of [
    ['archived', `1x:${ev.archived}`],
    ['not on a sanitation record', `1x:${ev.elsewhere}`],
    ["another company's", `1x:${ev.otherOrg}`],
    ['not an evidence id', `1x:${ev.shown}/../x`],
    ['no such evidence', `1x:${randomUUID()}`]
  ])
    expect((await open(reference)).status(), label).toBe(404)
})
