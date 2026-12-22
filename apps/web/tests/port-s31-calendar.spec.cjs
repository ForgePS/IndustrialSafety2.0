/**
 * Port slice 31a browser checks: the Calendar.
 *
 * - An administrator adds a category, then a weekly event at a location in it that happens three times. It shows on
 *   the month grid, in the agenda (twice in two weeks) and on the day after the last time it does not; the category
 *   filter keeps it and another category hides it. Opening the second time shows that date.
 * - Editing it to all day changes every time it happens. "Create a task for it" makes a task due when it starts, at
 *   its location, linked from the event. Cancelling it takes it off the calendar.
 * - A bad event (ends before it starts) is explained and nothing is saved.
 * - An employee sees the calendar and the event but cannot add, change or manage categories.
 *
 * Everything is tagged "PW-S31 ... <run>"; clean-up removes only this run's records.
 *
 * Run from apps/web: SMOKE_BASE_URL=http://localhost:3000 npx playwright test tests/port-s31-calendar.spec.cjs --reporter=line --workers=1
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
const DB_CONTAINER = process.env.SUPABASE_DB_CONTAINER || 'supabase_db_forge-industrial-safety-2-0'
const ORG = '20000000-0000-4000-8000-000000000100'
const LOCATION = '20000000-0000-4000-8000-000000000300'
const TAG = 'PW-S31'
const RUN = Date.now().toString().slice(-6)
const CATEGORY = `${TAG} Drills ${RUN}`
const TITLE = `${TAG} Huddle ${RUN}`
// A Monday well ahead, so nothing else of the run's falls on it: the first, second and third times, and the week after.
const FIRST = '2027-04-05'
const SECOND = '2027-04-12'
const THIRD = '2027-04-19'
const AFTER = '2027-04-26'
const state = {}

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
    delete from public.forge_calendar_events where organization_id = ${q(ORG)} and title like ${q(TAG + ' %' + RUN)};
    delete from public.forge_tasks where organization_id = ${q(ORG)} and source_type = 'calendar_event' and title like ${q(TAG + ' %' + RUN)};
    delete from public.forge_calendar_categories where organization_id = ${q(ORG)} and name like ${q(TAG + ' %' + RUN)};
  `)

test.afterAll(() => cleanup())

const categoryId = name => psql(`select id from public.forge_calendar_categories where organization_id = ${q(ORG)} and name = ${q(name)} and archived_at is null`)

test('an administrator adds a category and a weekly event that shows in each view', async ({ page }) => {
  await login(page)
  await open(page, '/calendar/categories')
  const add = page.locator('[data-category-form="new"]')

  await add.locator('input[name="name"]').fill(CATEGORY)
  await add.locator('input[name="color"]').fill('#2266aa')
  await add.getByRole('button', { name: 'Add category' }).click()
  await expect(page.locator(`[data-category="${CATEGORY}"]`)).toBeVisible({ timeout: 60000 })
  state.category = categoryId(CATEGORY)
  expect(state.category).toMatch(/^[0-9a-f-]{36}$/)

  await open(page, `/calendar/events/new?date=${FIRST}`)
  const form = page.locator('[data-event-form]')

  await form.locator('input[name="title"]').fill(TITLE)
  await form.locator('select[name="category_id"]').selectOption(state.category)
  await form.locator('select[name="location_id"]').selectOption(LOCATION)
  await form.locator('input[name="start_time"]').fill('07:30')
  await form.locator('input[name="end_time"]').fill('08:00')
  await form.locator('select[name="repeat"]').selectOption('weekly')
  await form.locator('input[name="repeat_count"]').fill('3')
  await form.getByRole('button', { name: 'Add event' }).click()
  await page.waitForURL(/\/calendar\/events\/[0-9a-f-]{36}$/, { timeout: 60000 })
  state.event = page.url().split('/').pop()
  await expect(page.getByRole('heading', { name: TITLE })).toBeVisible()
  await expect(page.locator('[data-repeat]')).toHaveText('Every week, 3 times')

  // Saved at 7:30 company time (Chicago, daylight time in April: UTC-5).
  expect(psql(`select to_char(starts_at at time zone 'UTC', 'YYYY-MM-DD HH24:MI') || '|' || to_char(ends_at at time zone 'UTC', 'HH24:MI') from public.forge_calendar_events where id = ${q(state.event)}`)).toBe(`${FIRST} 12:30|13:00`)

  await open(page, `/calendar?view=month&date=${FIRST}`)
  for (const day of [FIRST, SECOND, THIRD]) await expect(page.locator(`[data-day="${day}"] [data-event-chip="${TITLE}"]`)).toContainText('7:30 AM')
  await expect(page.locator(`[data-day="${AFTER}"] [data-event-chip="${TITLE}"]`)).toHaveCount(0)

  await open(page, `/calendar?view=agenda&date=${FIRST}`)
  await expect(page.locator(`[data-event-row="${TITLE}"]`)).toHaveCount(2)

  await open(page, `/calendar?view=week&date=${AFTER}&category=${state.category}`)
  await expect(page.locator(`[data-event-row="${TITLE}"]`)).toHaveCount(0)
  await open(page, `/calendar?view=week&date=${THIRD}&category=${state.category}`)
  await expect(page.locator(`[data-event-row="${TITLE}"]`)).toHaveCount(1)
  const other = psql(`select id from public.forge_calendar_categories where organization_id = ${q(ORG)} and archived_at is null and id <> ${q(state.category)} limit 1`)

  await open(page, `/calendar?view=week&date=${THIRD}&category=${other}`)
  await expect(page.locator(`[data-event-row="${TITLE}"]`)).toHaveCount(0)

  await open(page, `/calendar?view=day&date=${SECOND}`)
  await page.locator(`[data-event-row="${TITLE}"] a`).first().click()
  await page.waitForURL(/\?on=/)
  await expect(page.locator('main')).toContainText('April 12, 2027, 7:30 AM')
})

test('a bad event is explained and nothing is saved', async ({ page }) => {
  await login(page)
  await open(page, `/calendar/events/new?date=${FIRST}`)
  const form = page.locator('[data-event-form]')

  await form.locator('input[name="title"]').fill(`${TAG} Backwards ${RUN}`)
  await form.locator('select[name="location_id"]').selectOption(LOCATION)
  await form.locator('input[name="start_time"]').fill('10:00')
  await form.locator('input[name="end_time"]').fill('09:00')
  await form.getByRole('button', { name: 'Add event' }).click()
  await expect(page.getByText(/end.*before.*start|ends before it starts/i).first()).toBeVisible({ timeout: 30000 })
  expect(psql(`select count(*) from public.forge_calendar_events where title = ${q(`${TAG} Backwards ${RUN}`)}`)).toBe('0')
})

test('editing, a task for it, and cancelling', async ({ page }) => {
  await login(page)
  await open(page, `/calendar/events/${state.event}/edit`)
  await expect(page.getByText('Changes apply every time it happens.', { exact: false })).toBeVisible()
  await page.locator('[data-event-form] input[name="all_day"]').check()
  await page.getByRole('button', { name: 'Save event' }).click()
  await page.waitForURL(new RegExp(`/calendar/events/${state.event}$`), { timeout: 60000 })
  await open(page, `/calendar?view=month&date=${FIRST}`)
  for (const day of [FIRST, SECOND, THIRD]) {
    const chip = page.locator(`[data-day="${day}"] [data-event-chip="${TITLE}"]`)

    await expect(chip).toBeVisible()
    await expect(chip).not.toContainText('AM')
  }

  await open(page, `/calendar/events/${state.event}`)
  await page.locator('[data-create-task]').click()
  await expect(page.locator('[data-linked-task] a')).toContainText(TITLE, { timeout: 60000 })
  const task = psql(
    `select t.location_id || '|' || t.source_type || '|' || (t.due_at = e.starts_at) from public.forge_calendar_events e join public.forge_tasks t on t.id = e.task_id where e.id = ${q(state.event)}`
  )

  expect(task).toBe(`${LOCATION}|calendar_event|true`)
  await expect(page.locator('[data-create-task]')).toHaveCount(0)

  page.once('dialog', dialog => dialog.accept())
  await page.locator('[data-cancel-event]').click()
  await page.waitForURL(/\/calendar$/, { timeout: 60000 })
  expect(psql(`select archived_at is not null from public.forge_calendar_events where id = ${q(state.event)}`)).toBe('t')
  await open(page, `/calendar?view=month&date=${FIRST}`)
  await expect(page.locator(`[data-event-chip="${TITLE}"]`)).toHaveCount(0)
})

test('an employee sees the calendar but cannot change it', async ({ page }) => {
  // A fresh event at the location, since the first was cancelled.
  psql(`
    insert into public.forge_calendar_events (organization_id, location_id, title, starts_at, ends_at)
    values (${q(ORG)}, ${q(LOCATION)}, ${q(`${TAG} Seen ${RUN}`)}, '${FIRST}T14:00:00Z', '${FIRST}T15:00:00Z');
  `)
  const id = psql(`select id from public.forge_calendar_events where title = ${q(`${TAG} Seen ${RUN}`)}`)

  await login(page, 'user@forge2.local')
  await open(page, `/calendar?view=day&date=${FIRST}`)
  await expect(page.locator(`[data-event-row="${TAG} Seen ${RUN}"]`)).toBeVisible()
  await expect(page.locator('[data-new-event]')).toHaveCount(0)
  await expect(page.getByRole('link', { name: 'Categories' })).toHaveCount(0)
  await open(page, `/calendar/events/${id}`)
  await expect(page.getByRole('heading', { name: `${TAG} Seen ${RUN}` })).toBeVisible()
  await expect(page.locator('[data-cancel-event], [data-create-task]')).toHaveCount(0)
  await expect(page.getByRole('link', { name: 'Edit' })).toHaveCount(0)
  await open(page, `/calendar/events/${id}/edit`)
  await expect(page.locator('[data-event-form]')).toHaveCount(0)
  await open(page, '/calendar/categories')
  await expect(page).toHaveURL(/\/calendar$/)
})
