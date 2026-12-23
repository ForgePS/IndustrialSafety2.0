/**
 * Port slice 31b browser checks: reminders and the dashboard blocks.
 *
 * - A new weekly event reminds its maker 15 minutes before (the default) and 1 hour before (chosen). "Remind me" adds
 *   1 day before by email; the same reminder twice is refused; one is cancelled. Moving the event an hour later moves
 *   its reminders.
 * - The Reminders page sets a reminder at a set time for yourself; an administrator can choose other people.
 * - The sweep (/api/calendar/cron) refuses a call without the secret, sends the due reminders as in-app notices with
 *   the event's time and link, moves a reminder before a weekly event on to the next week, and marks a reminder at a
 *   set time sent.
 * - The dashboard shows the event under Upcoming Events and the reminder under My Reminders.
 * - An employee sets reminders only for themselves; cancelling the event cancels its reminders.
 *
 * Everything is tagged "PW-S31B ... <run>"; clean-up removes only this run's records.
 *
 * Run from apps/web: SMOKE_BASE_URL=http://localhost:3000 npx playwright test tests/port-s31b-calendar-reminders.spec.cjs --reporter=line --workers=1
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
const ADMIN = '20000000-0000-4000-8000-000000000001'
const TAG = 'PW-S31B'
const RUN = Date.now().toString().slice(-6)
const TITLE = `${TAG} Toolbox talk ${RUN}`
const SOLO = `${TAG} Call the inspector ${RUN}`
const MINE = `${TAG} Employee note ${RUN}`
const state = {}

test.describe.configure({ mode: 'serial' })
test.setTimeout(600000)

const psql = sql => execSync(`docker exec -i ${DB_CONTAINER} psql -U supabase_admin -d postgres -v ON_ERROR_STOP=1 -q -t -A`, { input: sql, stdio: ['pipe', 'pipe', 'pipe'] }).toString().trim()
const q = value => `'${String(value).replace(/'/g, "''")}'`

// Tomorrow in the company's time zone (Chicago), so the event is ahead and within the dashboard's seven days.
const chicagoDay = offset => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(Date.now() + offset * 86400000))
const TOMORROW = chicagoDay(1)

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

const sweep = (secret = process.env.FORGE_CRON_SECRET) =>
  fetch(baseURL + '/api/calendar/cron', { method: 'POST', headers: secret ? { authorization: 'Bearer ' + secret } : {} }).then(async response => ({ status: response.status, body: await response.json() }))

const reminderRows = () =>
  psql(
    `select string_agg(kind || ':' || coalesce(offset_minutes::text, '-') || ':' || channel || ':' || status, ',' order by offset_minutes nulls last, created_at) from public.forge_calendar_reminders where event_id = ${q(state.event)}`
  )

test.afterAll(() =>
  psql(`
    delete from public.forge_notification_deliveries where event_id in (select id from public.forge_notification_events where organization_id = ${q(ORG)} and event_type = 'calendar_reminder_due' and title like ${q('%' + TAG + ' %' + RUN)});
    delete from public.forge_notification_events where organization_id = ${q(ORG)} and event_type = 'calendar_reminder_due' and title like ${q('%' + TAG + ' %' + RUN)};
    delete from public.forge_calendar_reminders where organization_id = ${q(ORG)} and (title like ${q(TAG + ' %' + RUN)} or event_id in (select id from public.forge_calendar_events where title like ${q(TAG + ' %' + RUN)}));
    delete from public.forge_calendar_events where organization_id = ${q(ORG)} and title like ${q(TAG + ' %' + RUN)};
  `)
)

test('a new event reminds its maker; Remind me adds, refuses a repeat and cancels; moving the event moves them', async ({ page }) => {
  await login(page)
  await open(page, `/calendar/events/new?date=${TOMORROW}`)
  const form = page.locator('[data-event-form]')

  await form.locator('input[name="title"]').fill(TITLE)
  await form.locator('select[name="location_id"]').selectOption(LOCATION)
  await form.locator('input[name="start_time"]').fill('10:00')
  await form.locator('input[name="end_time"]').fill('10:30')
  await form.locator('select[name="repeat"]').selectOption('weekly')
  await form.locator('input[name="repeat_count"]').fill('2')
  await expect(form.locator('[data-reminder-choices] input[value="15"]')).toBeChecked()
  await form.locator('[data-reminder-choices] input[value="60"]').check()
  await form.getByRole('button', { name: 'Add event' }).click()
  await page.waitForURL(/\/calendar\/events\/[0-9a-f-]{36}$/, { timeout: 60000 })
  state.event = page.url().split('/').pop()

  const section = page.locator('[data-event-reminders]')

  await expect(section.locator('[data-reminder]')).toHaveCount(2)
  expect(reminderRows()).toBe('before:15:in_app:pending,before:60:in_app:pending')
  const startsAt = psql(`select extract(epoch from starts_at)::bigint from public.forge_calendar_events where id = ${q(state.event)}`)

  expect(psql(`select string_agg(((extract(epoch from occurrence_at)::bigint - extract(epoch from next_at)::bigint) / 60)::text || '@' || (extract(epoch from occurrence_at)::bigint = ${startsAt}), ',' order by offset_minutes) from public.forge_calendar_reminders where event_id = ${q(state.event)}`)).toBe('15@true,60@true')

  await section.locator('select[name="minutes"]').selectOption('1440')
  await section.locator('select[name="channel"]').selectOption('email')
  await section.getByRole('button', { name: 'Remind me' }).click()
  await expect(section.locator('[data-reminder="1 day before"]')).toContainText('Email', { timeout: 30000 })
  await section.locator('select[name="minutes"]').selectOption('15')
  await section.getByRole('button', { name: 'Remind me' }).click()
  await expect(page.getByText('You already have that reminder for this event.').first()).toBeVisible({ timeout: 30000 })

  await section.locator('[data-reminder="1 hour before"] [data-cancel-reminder]').click()
  await expect(section.locator('[data-reminder]')).toHaveCount(2, { timeout: 30000 })
  expect(reminderRows()).toBe('before:15:in_app:pending,before:60:in_app:cancelled,before:1440:email:pending')

  await open(page, `/calendar/events/${state.event}/edit`)
  await page.locator('[data-event-form] input[name="start_time"]').fill('11:00')
  await page.locator('[data-event-form] input[name="end_time"]').fill('11:30')
  await page.getByRole('button', { name: 'Save event' }).click()
  await page.waitForURL(new RegExp(`/calendar/events/${state.event}$`), { timeout: 60000 })
  expect(
    psql(`select string_agg(((extract(epoch from next_at)::bigint - ${startsAt}) / 60)::text, ',' order by offset_minutes) from public.forge_calendar_reminders where event_id = ${q(state.event)} and status = 'pending'`)
  ).toBe(`${60 - 15},${60 - 1440}`)
})

test('the Reminders page sets a reminder at a set time; an administrator can choose people', async ({ page }) => {
  await login(page)
  await open(page, '/reminders')
  await expect(page.locator(`[data-reminder-row="${TITLE}"]`)).toHaveCount(2)
  const form = page.locator('[data-reminder-form]')

  await expect(form.locator('select[name="recipient_user_ids"]')).toHaveCount(1)
  await form.locator('input[name="title"]').fill(SOLO)
  await form.locator('input[name="date"]').fill(TOMORROW)
  await form.locator('input[name="time"]').fill('07:00')
  await form.getByRole('button', { name: 'Set reminder' }).click()
  await expect(page.locator(`[data-reminder-row="${SOLO}"]`)).toContainText('At a set time', { timeout: 30000 })
  expect(psql(`select kind || ':' || channel || ':' || (recipient_user_ids = array[${q(ADMIN)}]::uuid[]) from public.forge_calendar_reminders where title = ${q(SOLO)}`)).toBe('at:in_app:true')
})

test('the sweep sends what is due and moves a weekly reminder on; the dashboard shows both blocks', async ({ page }) => {
  expect((await sweep('')).status).toBe(401)
  test.skip(!process.env.FORGE_CRON_SECRET, 'FORGE_CRON_SECRET is not set locally')

  psql(`
    update public.forge_calendar_reminders set next_at = now() - interval '1 minute' where event_id = ${q(state.event)} and offset_minutes = 15 and status = 'pending';
    update public.forge_calendar_reminders set next_at = now() - interval '1 minute' where title = ${q(SOLO)};
  `)
  const result = await sweep()

  expect(result.status).toBe(200)
  expect(result.body.sent).toBeGreaterThanOrEqual(2)
  const notice = psql(
    `select d.body || '|' || d.link_path from public.forge_notification_deliveries d join public.forge_notification_events e on e.id = d.event_id where e.event_type = 'calendar_reminder_due' and d.recipient_user_id = ${q(ADMIN)} and d.title = ${q('Reminder: ' + TITLE)} and d.channel = 'in_app'`
  )

  expect(notice).toMatch(new RegExp(`^Starts in 15 minutes: ${TITLE}, .*11:00 AM – 11:30 AM\\|/calendar/events/${state.event}\\?on=`))
  expect(psql(`select sent_count || ':' || status || ':' || (occurrence_at = (select starts_at from public.forge_calendar_events where id = ${q(state.event)}) + interval '7 days') from public.forge_calendar_reminders where event_id = ${q(state.event)} and offset_minutes = 15`)).toBe('1:pending:true')
  expect(psql(`select status || ':' || sent_count from public.forge_calendar_reminders where title = ${q(SOLO)}`)).toBe('sent:1')
  expect(psql(`select count(*) from public.forge_notification_deliveries where title = ${q('Reminder: ' + SOLO)} and recipient_user_id = ${q(ADMIN)}`)).toBe('1')

  // A second run straight after sends nothing more for them.
  await sweep()
  expect(psql(`select count(*) from public.forge_notification_deliveries where channel = 'in_app' and title in (${q('Reminder: ' + SOLO)}, ${q('Reminder: ' + TITLE)})`)).toBe('2')

  await login(page)
  await open(page, '/dashboard')
  await expect(page.locator(`[data-testid="dashboard-calendar"] [data-upcoming-event="${TITLE}"]`).first()).toContainText('11:00 AM')
  await expect(page.locator(`[data-testid="dashboard-reminders"] [data-my-reminder="${TITLE}"]`).first()).toBeVisible()
})

test('an employee reminds only themselves; cancelling the event cancels its reminders', async ({ page }) => {
  await login(page, 'user@forge2.local')
  await open(page, '/reminders')
  const form = page.locator('[data-reminder-form]')

  await expect(form.locator('select[name="recipient_user_ids"]')).toHaveCount(0)
  await form.locator('input[name="title"]').fill(MINE)
  await form.locator('input[name="date"]').fill(TOMORROW)
  await form.locator('input[name="time"]').fill('07:30')
  await form.getByRole('button', { name: 'Set reminder' }).click()
  await expect(page.locator(`[data-reminder-row="${MINE}"]`)).toBeVisible({ timeout: 30000 })
  await expect(page.locator(`[data-reminder-row="${SOLO}"]`)).toHaveCount(0)

  // Sign the employee out before the administrator signs in.
  await page.context().clearCookies()
  await login(page)
  await open(page, `/calendar/events/${state.event}`)
  page.once('dialog', dialog => dialog.accept())
  await page.locator('[data-cancel-event]').click()
  await page.waitForURL(/\/calendar$/, { timeout: 60000 })
  expect(psql(`select count(*) from public.forge_calendar_reminders where event_id = ${q(state.event)} and status = 'pending'`)).toBe('0')
})
