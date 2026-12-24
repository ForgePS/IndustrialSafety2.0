/**
 * Port slice 42 browser checks: conversations copied from Forge 1.0, in a throwaway company (see port-s26-shared.cjs).
 *
 * - History from before a conversation started in 2.0 loads on the page and with "earlier messages".
 * - Two people with no login who wrote one after the other are shown as two people, and a reply to one names them.
 * - A conversation with somebody who has no login opens, and says so instead of sending.
 * - The company's owner, who wasn't in it, gets a 404.
 *
 * Run: SMOKE_BASE_URL=http://localhost:3000 pnpm exec playwright test apps/web/tests/port-s42-messaging-copy.spec.cjs --reporter=line --workers=1
 */
const crypto = require('crypto')
const { test, expect: baseExpect } = require('@playwright/test')

const { BASE, PASSWORD, asMember, cleanUp, newCompany, newUser, psql, quote } = require('./port-s26-shared.cjs')

const expect = baseExpect.configure({ timeout: 30000 })
const t = {}

test.describe.configure({ mode: 'serial' })
test.setTimeout(300000)

const login = async (page, user) => {
  await page.goto(BASE + '/auth/login', { timeout: 240000 })
  await page.waitForLoadState('networkidle')
  await page.locator('input[name="email"]').fill(user.email)
  await page.locator('input[name="password"]').fill(PASSWORD)
  await page.getByRole('button', { name: /Sign in to Forge Industrial Safety 2\.0/i }).click()
  await page.waitForURL(url => !url.pathname.startsWith('/auth/login'), { timeout: 240000 })
}

/** A conversation as the copy leaves it: `messages` are [seq, sender or null, 1.0 name, body, sent at, id, reply to]. */
const copied = (thread, members, messages) =>
  psql(`begin; select set_config('forge.msg_workflow', 'on', true);
    insert into public.forge_msg_threads (id, organization_id, thread_type, title, direct_key, owner_user_id, last_seq, last_message_at) values
      (${quote(thread.id)}, '${t.org.id}', '${thread.type}', ${quote(thread.title)}, ${quote(thread.key)}, ${quote(thread.owner)}, ${messages[messages.length - 1][0]}, now());
    insert into public.forge_msg_members (thread_id, organization_id, user_id) values ${members.map(user => `('${thread.id}', '${t.org.id}', '${user.id}')`).join(', ')};
    insert into public.forge_msg_messages (organization_id, thread_id, client_key, seq, sender_user_id, legacy_sender_name, body, created_at, id, reply_to_id) values
      ${messages.map(([seq, sender, name, body, at, id, reply]) => `('${t.org.id}', '${thread.id}', gen_random_uuid(), ${seq}, ${quote(sender)}, ${quote(name)}, ${quote(body)}, ${quote(at)}, ${quote(id || crypto.randomUUID())}, ${quote(reply)})`).join(',\n')};
    commit;`)

test.beforeAll(async () => {
  t.owner = await newUser('S42 Owner')
  t.org = await newCompany('PW-S42 company', t.owner)
  t.alice = await asMember(t.org, 'Alice', { role: 'employee' })
  t.bob = await asMember(t.org, 'Bob', { role: 'employee' })
  t.group = crypto.randomUUID()
  t.direct = crypto.randomUUID()
  const first = crypto.randomUUID()
  const at = minute => new Date(Date.UTC(2025, 5, 1, 12, 0) + minute * 60000).toISOString()

  copied({ id: t.group, type: 'group', title: 'Night crew', owner: t.alice.id }, [t.alice, t.bob], [
    [-119, null, 'Riley Former', 'Riley wrote this', at(0), first],
    [-118, null, 'Sam Former', 'Sam wrote this', at(1), null, first],
    ...Array.from({ length: 118 }, (_, index) => [index - 117, t.alice.id, null, `History ${index + 1}`, at(10 + index)]),
    [1, t.bob.id, null, 'Started in 2.0', '2026-12-01T12:00:00Z']
  ])
  copied({ id: t.direct, type: 'direct', title: 'Riley Former', key: 'legacy:' + t.direct }, [t.alice], [[1, null, 'Riley Former', 'See you Monday', at(5)]])
})

test.afterAll(async () => {
  const left = await cleanUp()

  baseExpect(left).toEqual([])
})

test('history from 1.0 reads in order, with the names of people who left', async ({ page }) => {
  await login(page, t.alice)
  await page.goto(`${BASE}/messaging/t/${t.group}`, { timeout: 240000 })
  await expect(page.locator('[data-message="1"]')).toContainText('Started in 2.0')
  await expect(page.locator('[data-message="-119"]')).toHaveCount(0)
  await expect(async () => {
    if (await page.locator('[data-load-earlier]').isVisible()) await page.locator('[data-load-earlier]').click()
    await expect(page.locator('[data-message="-119"]')).toContainText('Riley Former', { timeout: 3000 })
  }).toPass({ timeout: 60000 })
  await expect(page.locator('[data-message="-118"]')).toContainText('Sam Former')
  await expect(page.locator('[data-message="-118"] [data-message-reply]')).toContainText('Riley Former')
  await expect(page.locator('[data-message]')).toHaveCount(121)
  expect(Number(await page.locator('[data-message]').first().getAttribute('data-message'))).toBe(-119)
})

test("a conversation with somebody who has no login can be read, not written to", async ({ page }) => {
  await login(page, t.alice)
  await page.goto(`${BASE}/messaging/t/${t.direct}`, { timeout: 240000 })
  await expect(page.locator('[data-thread-title]')).toContainText('Riley Former')
  await expect(page.locator('[data-message="1"]')).toContainText('See you Monday')
  await expect(async () => {
    await page.locator('[data-thread-composer] textarea').fill('Are you there?')
    await expect(page.locator('[data-send-message]')).toBeEnabled({ timeout: 1000 })
  }).toPass()
  await page.locator('[data-send-message]').click()
  await expect(page.locator('[data-outgoing="failed"]')).toContainText('no longer active in the company')
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT })
})

test("the company's owner can't open what they weren't in", async ({ page }) => {
  await login(page, t.owner)
  for (const thread of [t.group, t.direct]) {
    expect((await page.goto(`${BASE}/messaging/t/${thread}`, { timeout: 240000 })).status()).toBe(404)
    expect((await page.request.get(`${BASE}/messaging/t/${thread}/messages?before=1`)).status()).toBe(404)
  }
})
