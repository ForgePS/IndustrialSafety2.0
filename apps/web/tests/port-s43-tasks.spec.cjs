/**
 * Port slice 43 browser checks: a task's subtasks and checklist, in a throwaway company (see port-s26-shared.cjs).
 *
 * - A manager adds a subtask and a checklist item, ticks one, removes the other; the task list and history show it.
 * - The person a task is assigned to can tick its items; somebody else can't open it.
 * - A finished task's lists can't change.
 * - No sideways scrolling at 390 px.
 *
 * Run: SMOKE_BASE_URL=http://localhost:3000 pnpm exec playwright test apps/web/tests/port-s43-tasks.spec.cjs --reporter=line --workers=1
 */
const crypto = require('crypto')
const { test, expect: baseExpect } = require('@playwright/test')

const { BASE, PASSWORD, addMember, asMember, cleanUp, newCompany, newUser, psql, until } = require('./port-s26-shared.cjs')

const expect = baseExpect.configure({ timeout: 30000 })
const t = { task: crypto.randomUUID() }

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

const open = page => page.goto(`${BASE}/tasks/${t.task}`, { timeout: 240000 })
const list = (page, kind) => page.locator(`[data-task-items="${kind}"]`)

const add = async (page, kind, title) => {
  const card = list(page, kind)

  await expect(async () => {
    await card.locator('input:not([type="checkbox"])').first().fill(title)
    await expect(card.getByRole('button', { name: 'Add', exact: true })).toBeEnabled({ timeout: 1000 })
  }).toPass()
  await card.getByRole('button', { name: 'Add', exact: true }).click()
  await expect(card.getByText(title)).toBeVisible()
}

const stored = () => psql(`select coalesce(string_agg(concat_ws(':', kind, title, done_at is not null, done_by = '${t.alice.id}'), ',' order by kind desc, sort_order), '') from public.forge_task_items where task_id = '${t.task}';`)

test.beforeAll(async () => {
  t.owner = await newUser('S43 Owner')
  t.org = await newCompany('PW-S43 company', t.owner)
  await addMember(t.org, t.owner, { role: 'company-owner' })
  t.alice = await asMember(t.org, 'Alice', { role: 'employee' })
  t.bob = await asMember(t.org, 'Bob', { role: 'employee' })
  psql(`insert into public.forge_tasks (id, organization_id, task_number, title, assigned_user_id, created_by) values ('${t.task}', '${t.org.id}', 'TASK-000001', 'Fix the guard', '${t.alice.id}', '${t.owner.id}');`)
})

test.afterAll(async () => {
  baseExpect(await cleanUp()).toEqual([])
})

test('a manager keeps a subtask list and a checklist', async ({ page }) => {
  await login(page, t.owner)
  await open(page)
  await add(page, 'subtask', 'Order bolts')
  await add(page, 'subtask', 'Not needed')
  await add(page, 'checklist', 'Locked out')
  await list(page, 'subtask').getByRole('checkbox', { name: 'Order bolts' }).click()
  await expect(list(page, 'subtask')).toContainText('1 of 2 done')
  await list(page, 'subtask').getByRole('button', { name: 'Remove Not needed' }).click()
  await expect(list(page, 'subtask')).toContainText('1 of 1 done')
  await expect(page.getByText('Subtask done: Order bolts.')).toBeVisible()
  await expect(page.getByText('Subtask removed: Not needed.')).toBeVisible()
  expect(stored()).toBe('subtask:Order bolts:t:f,checklist:Locked out:f')
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT })
  await page.goto(BASE + '/tasks', { timeout: 240000 })
  await expect(page.getByText('1 of 2 items done')).toBeVisible()
})

test('the assignee ticks items; nobody outside the task opens it', async ({ browser }) => {
  const page = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage()

  await login(page, t.alice)
  await open(page)
  await expect(async () => {
    const box = list(page, 'checklist').getByRole('checkbox', { name: 'Locked out' })

    if (!(await box.isChecked())) await box.click()
    await expect(box).toBeChecked({ timeout: 5000 })
  }).toPass()
  await until(() => stored().endsWith('checklist:Locked out:t:t'), 'the tick to be saved')
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1)
  await page.context().close()

  const other = await (await browser.newContext()).newPage()

  await login(other, t.bob)
  await open(other)
  await expect(other.locator('[data-task-items]')).toHaveCount(0)
  await expect(other.getByText('Fix the guard')).toHaveCount(0)
  await other.context().close()
})

test("a finished task's lists can't change", async ({ page }) => {
  await login(page, t.owner)
  await open(page)
  const box = list(page, 'subtask').getByRole('checkbox', { name: 'Order bolts' })

  await expect(box).toBeEnabled()
  // Finished by somebody else while this page is open: the server refuses.
  psql(`update public.forge_tasks set status = 'completed', completed_at = now() where id = '${t.task}';`)
  await expect(async () => {
    if (await box.isEnabled()) await box.click()
    await expect(box).toBeDisabled({ timeout: 5000 })
  }).toPass()
  await expect(box).toBeChecked()
  await expect(list(page, 'subtask').getByRole('button', { name: 'Add', exact: true })).toHaveCount(0)
  expect(stored()).toBe('subtask:Order bolts:t:f,checklist:Locked out:t:t')
})
