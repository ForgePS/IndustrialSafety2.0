/**
 * Port slice 48 browser checks: Help Desk tickets copied from 1.0, in a throwaway company (see port-s26-shared.cjs).
 *
 * - The requester sees who wrote what, by the names 1.0 kept, opens the file where it is stored, and replies.
 * - A ticket 2.0 gave another number is found by its 1.0 number, by the customer and by Forge staff.
 * - One asked by somebody with no 2.0 login is only for those who may see the company's tickets.
 *
 * Run: SMOKE_BASE_URL=http://localhost:3000 pnpm exec playwright test apps/web/tests/port-s48-help-desk.spec.cjs --reporter=line --workers=1
 */
const crypto = require('crypto')
const { test, expect: baseExpect } = require('@playwright/test')

const { BASE, PASSWORD, asMember, addMember, cleanUp, newCompany, newUser, ok, psql, request } = require('./port-s26-shared.cjs')

const expect = baseExpect.configure({ timeout: 30000 })
const ids = Object.fromEntries(['asked', 'orphan', 'file'].map(key => [key, crypto.randomUUID()]))
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64')
const sequence = 100000 + crypto.randomInt(800000)
const [askedNumber, orphanNumber, oldNumber] = [`SUP-2098-${sequence}`, `SUP-2098-${sequence + 1}`, `SUP-2099-${sequence}`]
const t = {}

test.describe.configure({ mode: 'serial' })
test.setTimeout(600000)

const login = async (page, email) => {
  await page.goto(BASE + '/auth/login', { timeout: 240000 })
  await page.waitForLoadState('networkidle')
  await page.locator('input[name="email"]').fill(email)
  await page.locator('input[name="password"]').fill(PASSWORD)
  await page.getByRole('button', { name: /Sign in to Forge Industrial Safety 2\.0/i }).click()
  await page.waitForURL(url => !url.pathname.startsWith('/auth/login'), { timeout: 240000 })
}

const go = (page, path) => page.goto(BASE + path, { timeout: 240000 })
const filePath = () => `${t.org.id}/${ids.asked}/${ids.file}`

test.beforeAll(async () => {
  t.owner = await newUser('S48 Owner')
  t.org = await newCompany('PW-S48 company', t.owner)
  await addMember(t.org, t.owner, { role: 'company-owner' })
  t.alice = await asMember(t.org, 'Alice', { role: 'supervisor', locations: [t.org.north] })
  await ok(request('/storage/v1/object/forge-support/' + filePath(), { method: 'POST', raw: PNG, contentType: 'image/png' }), 'Storing a file')

  const catalog = `(select id from public.forge_support_products where product_key = 'forge_industrial_safety'), (select id from public.forge_support_categories where category_key = 'other')`

  psql(`
    insert into public.forge_support_tickets (id, organization_id, ticket_number, legacy_ticket_number, subject, description, status, requester_user_id, requester_name, created_at, updated_at, product_id, category_id) values
      ('${ids.asked}', '${t.org.id}', '${askedNumber}', '${oldNumber}', 'Scanner stuck S48', 'It never finishes loading.', 'waiting_on_customer', '${t.alice.id}', 'Alice', '2026-05-01', '2026-05-02', ${catalog}),
      ('${ids.orphan}', '${t.org.id}', '${orphanNumber}', null, 'Left the company S48', 'Asked before leaving.', 'new', null, 'Gone Person', '2026-05-01', '2026-05-02', ${catalog});
    insert into public.forge_support_messages (organization_id, ticket_id, author_user_id, legacy_author_name, author_kind, visibility, message_type, body, created_at) values
      ('${t.org.id}', '${ids.asked}', null, 'Lost Agent', 'forge', 'public', 'support_reply', 'Please try again', '2026-05-01 10:00+00'),
      ('${t.org.id}', '${ids.asked}', null, 'Lost Agent', 'forge', 'internal', 'internal_note', 'Only for staff S48', '2026-05-01 11:00+00');
    insert into public.forge_support_events (organization_id, ticket_id, legacy_actor_name, event_type, detail, visibility, created_at) values ('${t.org.id}', '${ids.asked}', 'Lost Agent', 'assigned', 'Agent A', 'internal', '2026-05-01 09:00+00');
    insert into public.forge_support_attachments (id, organization_id, ticket_id, uploaded_by, legacy_uploader_name, visibility, storage_path, file_name, original_file_name, mime_type, byte_size) values
      ('${ids.file}', '${t.org.id}', '${ids.asked}', null, 'Lost Agent', 'public', '${filePath()}', 'steps.png', 'steps.png', 'image/png', ${PNG.length});`)
})

test.afterAll(async () => {
  const stored = await request('/storage/v1/object/forge-support', { method: 'DELETE', body: { prefixes: [filePath()] } })

  baseExpect(stored.status).toBeLessThan(300)
  baseExpect(await cleanUp()).toEqual([])
})

test('the requester finds the ticket by its 1.0 number, reads it, opens its file and replies', async ({ browser }) => {
  const page = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage()

  await login(page, t.alice.email)
  await go(page, '/help-desk/tickets?status=all&q=' + oldNumber)
  await expect(page.getByText('Scanner stuck S48')).toBeVisible()
  await go(page, '/help-desk/tickets?status=all&q=' + orphanNumber)
  await expect(page.getByText('Left the company S48')).toHaveCount(0)
  await go(page, '/help-desk/tickets/' + ids.asked)
  await expect(page.getByText(`${askedNumber} (${oldNumber} in Forge 1.0)`)).toBeVisible()
  await expect(page.getByText('Lost Agent (Forge Support)')).toBeVisible()
  await expect(page.getByText('Only for staff S48')).toHaveCount(0)
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1)
  const answer = await page.request.get(new URL(await page.getByRole('link', { name: /steps\.png/ }).getAttribute('href'), BASE).href)

  expect(answer.status()).toBe(200)
  expect(Buffer.compare(await answer.body(), PNG)).toBe(0)
  await page.locator('textarea').first().fill('It works now S48')
  await page.getByRole('button', { name: /^Send reply/i }).click()
  await expect(page.getByText('Reply sent.')).toBeVisible()
  await expect(page.getByText('It works now S48')).toBeVisible()
  expect((await page.request.get(BASE + '/help-desk/tickets/' + ids.orphan)).status()).toBe(404)
  await page.context().close()
})

test("somebody who may see the company's tickets opens one asked by a person with no login", async ({ page }) => {
  await login(page, t.owner.email)
  await go(page, '/help-desk/tickets/' + ids.orphan)
  await expect(page.getByRole('heading', { name: 'Left the company S48' })).toBeVisible()
  await expect(page.getByText('by Gone Person')).toBeVisible()
})

test('Forge staff find it by the 1.0 number and see who did what', async ({ page }) => {
  await login(page, 'support@forge2.local')
  await go(page, '/help-desk/console?queue=all&q=' + oldNumber)
  await expect(page.getByText('Scanner stuck S48').first()).toBeVisible()
  await go(page, '/help-desk/console/tickets/' + ids.asked)
  await expect(page.getByText(`${askedNumber} (${oldNumber} in Forge 1.0)`)).toBeVisible()
  await expect(page.getByText('Only for staff S48')).toBeVisible()
  await expect(page.getByText('Lost Agent: assigned Agent A')).toBeVisible()
  await expect(page.getByText(/KB · Lost Agent/)).toBeVisible()
})
