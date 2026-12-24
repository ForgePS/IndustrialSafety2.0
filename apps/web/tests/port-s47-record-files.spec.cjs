/**
 * Port slice 47 browser checks: files on records copied from 1.0, in a throwaway company (see port-s26-shared.cjs).
 *
 * - A lockout from 1.0 lists its file, and the file downloads.
 * - Someone limited to a location gets only that location's, and someone who may not open records' files gets none.
 * - A workers' comp file from 1.0 needs the medical permission as well as the case.
 *
 * Run: SMOKE_BASE_URL=http://localhost:3000 pnpm exec playwright test apps/web/tests/port-s47-record-files.spec.cjs --reporter=line --workers=1
 */
const crypto = require('crypto')
const { test, expect: baseExpect } = require('@playwright/test')

const { BASE, PASSWORD, asMember, addMember, cleanUp, newCompany, newUser, ok, psql, request } = require('./port-s26-shared.cjs')

const expect = baseExpect.configure({ timeout: 30000 })
const ids = Object.fromEntries(['north', 'south', 'northFile', 'southFile', 'case', 'plain', 'medical'].map(key => [key, crypto.randomUUID()]))
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64')
const t = {}

test.describe.configure({ mode: 'serial' })
test.setTimeout(600000)

const login = async (page, user) => {
  await page.goto(BASE + '/auth/login', { timeout: 240000 })
  await page.waitForLoadState('networkidle')
  await page.locator('input[name="email"]').fill(user.email)
  await page.locator('input[name="password"]').fill(PASSWORD)
  await page.getByRole('button', { name: /Sign in to Forge Industrial Safety 2\.0/i }).click()
  await page.waitForURL(url => !url.pathname.startsWith('/auth/login'), { timeout: 240000 })
}

const go = (page, path) => page.goto(BASE + path, { timeout: 240000 })
const status = async (page, path) => (await page.request.get(BASE + path, { maxRedirects: 0 })).status()
const files = page => page.locator('[data-legacy-section="Files"]')
const pathOf = key => `${t.org.id}/legacy_record/s47/${ids[key]}.png`
const allow = (role, scope) =>
  psql(`insert into public.forge_tenant_role_permissions (role_id, permission_id, allowed, scope)
    select r.id, p.id, true, '${scope}' from public.forge_tenant_roles r, public.forge_permission_registry p
    where r.organization_id = '${t.org.id}' and r.role_key = '${role}' and p.permission_key = 'records.evidence.view'
    on conflict (role_id, permission_id) do update set allowed = true, scope = excluded.scope;`)

test.beforeAll(async () => {
  t.owner = await newUser('S47 Owner')
  t.org = await newCompany('PW-S47 company', t.owner)
  await addMember(t.org, t.owner, { role: 'company-owner' })
  t.alice = await asMember(t.org, 'Alice', { role: 'supervisor', locations: [t.org.north] })
  t.reader = await asMember(t.org, 'Reader', { role: 'read-only' })
  for (const key of ['northFile', 'southFile', 'plain', 'medical']) {
    await ok(request('/storage/v1/object/forge-evidence/' + pathOf(key), { method: 'POST', raw: PNG, contentType: 'image/png' }), 'Storing a file')
  }
  const file = (key, type, record, name, permission = null) =>
    `('${ids[key]}', '${t.org.id}', '${type}', '${record}', '${name}', '${pathOf(key)}', 'image/png', ${PNG.length}, 'photo', 'Photos 1', 'forge_1x', ${permission ? `'${permission}'` : 'null'})`

  psql(`
    insert into public.forge_legacy_records (id, organization_id, module, title, status, location_id, search_text, created_at, updated_at) values
      ${['north', 'south'].map(place => `('${ids[place]}', '${t.org.id}', 'loto', 'Lockout ${place}', 'Closed', '${t.org[place]}', 'lockout ${place}', '2026-05-04', '2026-05-05')`).join(', ')};
    insert into public.forge_wc_cases (id, organization_id, case_number, employee_name, injury_date, location_id) values ('${ids.case}', '${t.org.id}', 'S47-1', 'Lee Fox', '2026-05-01', '${t.org.north}');
    insert into public.forge_record_evidence (id, organization_id, resource_type, resource_id, file_name, storage_path, content_type, size_bytes, evidence_type, description, source_system, view_permission) values
      ${[
        file('northFile', 'legacy_record', ids.north, 'north lock.png'),
        file('southFile', 'legacy_record', ids.south, 'south lock.png'),
        file('plain', 'workers_comp_case', ids.case, 'letter.png'),
        file('medical', 'workers_comp_case', ids.case, 'claim.png', 'workers_comp.medical.view')
      ].join(', ')};`)
})

test.afterAll(async () => {
  const stored = await request('/storage/v1/object/forge-evidence', { method: 'DELETE', body: { prefixes: ['northFile', 'southFile', 'plain', 'medical'].map(pathOf) } })

  baseExpect(stored.status).toBeLessThan(300)
  baseExpect(await cleanUp()).toEqual([])
})

test('a lockout from 1.0 lists its file, and the file downloads', async ({ page }) => {
  await login(page, t.owner)
  await go(page, '/loto/records/' + ids.north)
  await expect(files(page).locator('[data-legacy-file]')).toHaveCount(1)
  await expect(files(page)).toContainText('Photos 1')
  const link = files(page).getByRole('link', { name: 'north lock.png' })
  const answer = await page.request.get(new URL(await link.getAttribute('href'), BASE).href)

  expect(answer.status()).toBe(200)
  expect(answer.headers()['content-disposition']).toContain('attachment')
  expect(Buffer.compare(await answer.body(), PNG)).toBe(0)
  expect(await status(page, '/api/legacy-records/files/' + crypto.randomUUID())).toBe(404)
})

test("a person's locations and right to open files both count", async ({ browser }) => {
  const page = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage()

  await login(page, t.alice)
  await go(page, '/loto/records/' + ids.north)
  await expect(page.getByRole('heading', { name: 'Lockout north' })).toBeVisible()
  await expect(files(page)).toHaveCount(0)
  expect(await status(page, '/api/legacy-records/files/' + ids.northFile)).toBe(404)
  allow('supervisor', 'location')
  await go(page, '/loto/records/' + ids.north)
  await expect(files(page).getByRole('link', { name: 'north lock.png' })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1)
  expect(await status(page, '/api/legacy-records/files/' + ids.northFile)).toBeLessThan(400)
  expect(await status(page, '/api/legacy-records/files/' + ids.southFile)).toBe(404)
  // A claim's file isn't opened as if it were on a record from 1.0.
  expect(await status(page, '/api/legacy-records/files/' + ids.medical)).toBe(404)
  await page.context().close()
})

test("a workers' comp file from 1.0 needs the medical permission too", async ({ page, browser }) => {
  await login(page, t.owner)
  await go(page, '/workers-comp/' + ids.case)
  await expect(page.getByTestId('wc-documents')).toContainText('claim.png')
  expect(await status(page, '/api/evidence/' + ids.medical)).toBeLessThan(400)

  allow('read-only', 'organization')
  const other = await (await browser.newContext()).newPage()

  await login(other, t.reader)
  await go(other, '/workers-comp/' + ids.case)
  await expect(other.getByTestId('wc-documents')).toContainText('letter.png')
  await expect(other.getByTestId('wc-documents')).not.toContainText('claim.png')
  expect(await status(other, '/api/evidence/' + ids.plain)).toBeLessThan(400)
  expect(await status(other, '/api/evidence/' + ids.medical)).toBe(404)
  expect((await other.request.get(BASE + '/api/evidence/' + ids.medical)).status()).toBe(404)
  await other.context().close()
})
