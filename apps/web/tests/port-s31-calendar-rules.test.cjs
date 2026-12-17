/**
 * Port slice 31a (Calendar): unit tests for src/lib/forgeCalendarRules.ts.
 * Run: node --experimental-strip-types --test apps/web/tests/port-s31-calendar-rules.test.cjs
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('path')

const rules = require(path.join(__dirname, '../src/lib/forgeCalendarRules.ts'))

const TZ = 'America/Chicago'
const base = { title: 'Safety meeting', description: '', location_id: '', category_id: '', all_day: false, start_date: '2027-03-01', start_time: '09:00', end_date: '', end_time: '10:30', repeat: 'none', repeat_until: '', repeat_count: '' }
const make = overrides => rules.eventData({ ...base, ...overrides }, TZ)
const days = list => list.map(o => rules.dayOf(o.starts_at, TZ) + ' ' + rules.clockTime(o.starts_at, TZ))
const range = (a, b) => [rules.startOfDay(a, TZ), rules.startOfDay(b, TZ)]

test('times are read in the company time zone, through daylight saving changes', () => {
  assert.equal(rules.zonedInstant(2027, 1, 15, 9, 0, TZ).toISOString(), '2027-01-15T15:00:00.000Z', 'CST is UTC-6')
  assert.equal(rules.zonedInstant(2027, 7, 15, 9, 0, TZ).toISOString(), '2027-07-15T14:00:00.000Z', 'CDT is UTC-5')
  assert.equal(rules.zonedInstant(2027, 3, 14, 2, 30, TZ).toISOString(), '2027-03-14T08:30:00.000Z', '2:30 is skipped on Mar 14: it moves forward to 3:30 CDT')
  assert.equal(rules.zonedInstant(2027, 11, 7, 1, 30, TZ).toISOString(), '2027-11-07T06:30:00.000Z', '1:30 happens twice on Nov 7: the first one')
  assert.equal(rules.dayOf('2027-03-02T05:59:00Z', TZ), '2027-03-01', 'late evening is still the local day')
  assert.equal(rules.addMonths('2027-01-31', 1), '2027-02-28')
  assert.equal(rules.addMonths('2028-01-31', 1), '2028-02-29', 'leap year')
  assert.equal(rules.addMonths('2027-02-28', 1, 31), '2027-03-31', 'back to the 31st when the month has it')
  assert.equal(rules.addMonths('2027-01-15', -1), '2026-12-15')
  assert.equal(rules.parseDay('2027-02-30'), null)
  assert.equal(rules.weekday('2027-03-07'), 0, 'a Sunday')
})

test('the event form: checks, an all-day event, and a timed one', () => {
  const timed = make({})

  assert.equal(timed.error, null)
  assert.equal(timed.data.starts_at, '2027-03-01T15:00:00.000Z')
  assert.equal(timed.data.ends_at, '2027-03-01T16:30:00.000Z', 'no end day: the same day')
  assert.equal(timed.data.repeat, 'none')

  const allDay = make({ all_day: true, start_date: '2027-03-13', end_date: '2027-03-15' })

  assert.equal(allDay.data.starts_at, '2027-03-13T06:00:00.000Z')
  assert.equal(allDay.data.ends_at, '2027-03-16T05:00:00.000Z', 'midnight after the last day, in CDT')
  assert.deepEqual(rules.eventValues({ ...allDay.data, title: 'x', description: null, location_id: null, category_id: null }, TZ).end_date, '2027-03-15', 'read back as its last day')
  assert.deepEqual(rules.eventValues({ ...timed.data, title: 'x', description: null, location_id: null, category_id: null }, TZ).start_time, '09:00')

  for (const [overrides, message] of [
    [{ title: '  ' }, /title/],
    [{ title: 'x'.repeat(501) }, /500/],
    [{ description: 'x'.repeat(5001) }, /5,000/],
    [{ start_date: '' }, /day the event starts/],
    [{ start_time: '' }, /time the event starts/],
    [{ start_time: '25:00' }, /time the event starts/],
    [{ end_time: '08:00' }, /ends before it starts/],
    [{ all_day: true, end_date: '2027-02-28' }, /ends before it starts/],
    [{ end_date: '2028-03-05' }, /366 days/],
    [{ repeat: 'yearly' }, /repeats/],
    [{ repeat: 'weekly', repeat_until: '2027-02-01' }, /stops repeating before/],
    [{ repeat: 'weekly', repeat_count: '0' }, /1 to 366/],
    [{ repeat: 'weekly', repeat_count: '2.5' }, /1 to 366/]
  ])
    assert.match(make(overrides).error, message, JSON.stringify(overrides))

  assert.deepEqual([make({ repeat: 'none', repeat_until: '2027-05-01', repeat_count: '3' }).data.repeat_until, make({ repeat: 'none', repeat_count: '3' }).data.repeat_count], [null, null], "a one-off event keeps no repeat limits")
  assert.equal(make({ location_id: 'not-an-id' }).data.location_id, null)
})

test('a weekly meeting keeps 9:00 across the daylight saving change', () => {
  const { data } = make({ repeat: 'weekly' })
  const found = rules.occurrences(data, ...range('2027-03-01', '2027-03-23'), TZ)

  assert.deepEqual(days(found), ['2027-03-01 9:00 AM', '2027-03-08 9:00 AM', '2027-03-15 9:00 AM', '2027-03-22 9:00 AM'])
  assert.deepEqual(found.map(o => o.index), [0, 1, 2, 3])
  assert.equal(new Date(found[2].ends_at) - new Date(found[2].starts_at), 90 * 60000, 'each lasts as long as the first')
})

test('monthly on the 31st falls on the last day of shorter months', () => {
  const { data } = make({ start_date: '2027-01-31', repeat: 'monthly' })

  assert.deepEqual(days(rules.occurrences(data, ...range('2027-01-01', '2027-06-01'), TZ)).map(d => d.slice(0, 10)), ['2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30', '2027-05-31'])
})

test('repeating stops at its last day or count; a range far ahead starts near it', () => {
  const until = make({ repeat: 'daily', repeat_until: '2027-03-03' }).data

  assert.deepEqual(days(rules.occurrences(until, ...range('2027-02-01', '2027-04-01'), TZ)).map(d => d.slice(0, 10)), ['2027-03-01', '2027-03-02', '2027-03-03'], 'the last day counts')
  const counted = make({ repeat: 'weekly', repeat_count: '2' }).data

  assert.equal(rules.occurrences(counted, ...range('2027-03-01', '2027-06-01'), TZ).length, 2)
  const both = make({ repeat: 'daily', repeat_count: '10', repeat_until: '2027-03-04' }).data

  assert.equal(rules.occurrences(both, ...range('2027-03-01', '2027-04-01'), TZ).length, 4, 'whichever comes first')

  const daily = make({ start_date: '2020-01-01', repeat: 'daily' }).data
  const later = rules.occurrences(daily, ...range('2027-03-10', '2027-03-12'), TZ)

  assert.deepEqual(days(later), ['2027-03-10 9:00 AM', '2027-03-11 9:00 AM'])
  assert.equal(later[0].index, rules.daysBetween('2020-01-01', '2027-03-10'), 'its place in the series')
  const capped = make({ start_date: '2020-01-01', repeat: 'daily' }).data

  assert.equal(rules.occurrences(capped, ...range('2020-01-01', '2027-01-01'), TZ, 50).length, 50)
  assert.deepEqual(rules.occurrences(make({ repeat: 'monthly', start_date: '2020-01-31' }).data, ...range('2027-02-01', '2027-03-01'), TZ).map(o => rules.dayOf(o.starts_at, TZ)), ['2027-02-28'])
})

test('an all-day event over several days shows on each day, and one-off events only where they fall', () => {
  const trip = make({ all_day: true, start_date: '2027-03-13', end_date: '2027-03-15', repeat: 'weekly', repeat_count: '2' }).data
  const found = rules.occurrences(trip, ...range('2027-03-01', '2027-04-01'), TZ)

  assert.deepEqual(found.map(o => rules.whenText(o, true, TZ)), ['March 13, 2027 – March 15, 2027, all day', 'March 20, 2027 – March 22, 2027, all day'])
  const view = rules.viewRange('week', '2027-03-17', TZ)
  const shown = rules.byDay(found, view.days, TZ)

  assert.deepEqual([...shown.entries()].filter(([, items]) => items.length).map(([day]) => day), ['2027-03-14', '2027-03-15', '2027-03-20'])

  const once = make({}).data

  assert.equal(rules.occurrences(once, ...range('2027-03-02', '2027-03-03'), TZ).length, 0)
  const instant = make({ end_time: '09:00' }).data

  assert.equal(rules.occurrences(instant, ...range('2027-03-01', '2027-03-02'), TZ).length, 1, 'an event with no length still shows')
  assert.equal(rules.whenText(rules.occurrences(instant, ...range('2027-03-01', '2027-03-02'), TZ)[0], false, TZ), 'March 1, 2027, 9:00 AM')
  assert.equal(rules.whenText({ starts_at: once.starts_at, ends_at: once.ends_at }, false, TZ), 'March 1, 2027, 9:00 AM – 10:30 AM')
})

test('views: whole weeks for a month, paging, and titles', () => {
  const month = rules.viewDays('month', '2027-03-17')

  assert.equal(month[0], '2027-02-28', 'the Sunday before March 1')
  assert.equal(month[month.length - 1], '2027-04-03', 'the Saturday after March 31')
  assert.equal(month.length % 7, 0)
  assert.deepEqual(rules.viewDays('week', '2027-03-17'), ['2027-03-14', '2027-03-15', '2027-03-16', '2027-03-17', '2027-03-18', '2027-03-19', '2027-03-20'])
  assert.equal(rules.viewDays('agenda', '2027-03-17').length, 14)
  assert.equal(rules.shiftDay('month', '2027-01-31', 1), '2027-02-01')
  assert.equal(rules.shiftDay('week', '2027-03-17', -1), '2027-03-10')
  assert.equal(rules.shiftDay('agenda', '2027-03-17', 1), '2027-03-31')
  assert.equal(rules.viewTitle('month', '2027-03-17'), 'March 2027')
  assert.equal(rules.viewTitle('week', '2027-03-31'), 'March 28 – April 3, 2027')
  assert.equal(rules.viewTitle('week', '2027-12-29'), 'December 26 – January 1, 2028'.replace('December 26', 'December 26, 2027'))
  assert.equal(rules.viewTitle('day', '2027-03-17'), 'Wednesday, March 17, 2027')
  const { from, to } = rules.viewRange('day', '2027-03-14', TZ)

  assert.equal((to - from) / 3600000, 23, 'the day the clocks go forward has 23 hours')
})

test('repeat wording, categories and readable text on a color', () => {
  assert.equal(rules.repeatText({ repeat: 'none' }), 'Does not repeat')
  assert.equal(rules.repeatText({ repeat: 'weekly', repeat_until: '2027-06-30', repeat_count: null }), 'Every week, until June 30, 2027')
  assert.equal(rules.repeatText({ repeat: 'monthly', repeat_until: null, repeat_count: 6 }), 'Every month, 6 times')
  assert.deepEqual(rules.categoryData({ name: ' Drills ', color: '#FF3E1D', sort_order: '5' }), { data: { name: 'Drills', color: '#ff3e1d', sort_order: 5 }, error: null })
  assert.match(rules.categoryData({ name: '', color: '#ffffff' }).error, /name/)
  assert.match(rules.categoryData({ name: 'x', color: 'red' }).error, /color/)
  assert.match(rules.categoryData({ name: 'x', color: '#ffffff', sort_order: -1 }).error, /order/)
  assert.equal(rules.categoryData({ name: 'x', color: '#ffffff' }).data.sort_order, 100)
  assert.equal(rules.DEFAULT_CATEGORIES.length, 8)
  assert.equal(rules.textOn('#ffab00'), '#000000')
  assert.equal(rules.textOn('#233446'), '#ffffff')
})

// ---------------------------------------------------------------------------
// 31b: reminders
// ---------------------------------------------------------------------------

test('reminder offsets: wording and the event form', () => {
  assert.deepEqual(rules.REMINDER_OFFSETS.map(rules.offsetText), [
    'At the start',
    '5 minutes before',
    '15 minutes before',
    '30 minutes before',
    '1 hour before',
    '2 hours before',
    '1 day before',
    '2 days before',
    '1 week before'
  ])
  assert.equal(rules.offsetText(90), '90 minutes before')
  assert.deepEqual(rules.reminderOffsets([60, '15', 15, 0]).data, [0, 15, 60])
  assert.deepEqual(rules.reminderOffsets(undefined).data, [])
  assert.match(rules.reminderOffsets([-1]).error, /0 minutes to a year/)
  assert.match(rules.reminderOffsets([1.5]).error, /0 minutes to a year/)
  assert.match(rules.reminderOffsets([525601]).error, /0 minutes to a year/)
  assert.match(rules.reminderOffsets([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]).error, /up to 10/)
})

test('a reminder before a weekly meeting comes before every time, through daylight saving', () => {
  const weekly = make({ start_date: '2027-03-01', repeat: 'weekly', repeat_count: '4' }).data
  const at = iso => rules.dayOf(iso, TZ) + ' ' + rules.clockTime(iso, TZ)
  let after = new Date('2027-02-20T00:00:00Z')
  const seen = []

  for (let step = 0; step < 6; step += 1) {
    const next = rules.nextReminder(weekly, 15, after, TZ)

    if (!next) break
    seen.push(at(next.next_at) + ' for ' + at(next.occurrence_at))
    after = new Date(next.occurrence_at)
  }

  assert.deepEqual(seen, [
    '2027-03-01 8:45 AM for 2027-03-01 9:00 AM',
    '2027-03-08 8:45 AM for 2027-03-08 9:00 AM',
    '2027-03-15 8:45 AM for 2027-03-15 9:00 AM',
    '2027-03-22 8:45 AM for 2027-03-22 9:00 AM'
  ])

  // Part-way through, the next one is for the next time not yet started; a one-off event over is null.
  assert.equal(at(rules.nextReminder(weekly, 1440, new Date('2027-03-08T15:30:00Z'), TZ).occurrence_at), '2027-03-15 9:00 AM')
  const once = make({}).data

  assert.equal(rules.nextReminder(once, 15, new Date('2027-03-01T15:00:00Z'), TZ), null)
  assert.equal(at(rules.nextReminder(once, 60, new Date('2027-02-01T00:00:00Z'), TZ).next_at), '2027-03-01 8:00 AM')

  // An all-day event is reminded before its local midnight.
  const allDay = make({ all_day: true, start_date: '2027-03-10', end_date: '2027-03-10' }).data

  assert.equal(at(rules.nextReminder(allDay, 1440, new Date('2027-03-01T00:00:00Z'), TZ).next_at), '2027-03-09 12:00 AM')
})

test('a late reminder is sent until the event is over', () => {
  const occurrence = { starts_at: '2027-03-01T15:00:00.000Z', ends_at: '2027-03-01T16:00:00.000Z' }

  assert.equal(rules.stillUseful(occurrence, new Date('2027-03-01T15:59:00Z')), true)
  assert.equal(rules.stillUseful(occurrence, new Date('2027-03-01T16:00:00Z')), false)
  const instant = { starts_at: '2027-03-01T15:00:00.000Z', ends_at: '2027-03-01T15:00:00.000Z' }

  assert.equal(rules.stillUseful(instant, new Date('2027-03-01T15:30:00Z')), true)
  assert.equal(rules.stillUseful(instant, new Date('2027-03-01T16:01:00Z')), false)
})

test('a reminder at a set time: checks, company time and the notice', () => {
  const now = new Date('2027-03-01T12:00:00Z')
  const me = '20000000-0000-4000-8000-000000000001'
  const good = { title: 'Renew the permit', date: '2027-03-14', time: '08:30', channel: 'both', event_id: '', task_id: '', recipient_user_ids: [me, me.toUpperCase()] }
  const made = rules.reminderData(good, TZ, now)

  assert.equal(made.error, null)
  assert.equal(made.data.next_at, '2027-03-14T13:30:00.000Z', 'daylight time had started (UTC-5)')
  assert.deepEqual(made.data.recipient_user_ids, [me])
  assert.match(rules.reminderData({ ...good, title: '' }, TZ, now).error, /title, or choose/)
  assert.equal(rules.reminderData({ ...good, title: '', task_id: me }, TZ, now).error, null, 'about a task, no title needed')
  assert.match(rules.reminderData({ ...good, title: 'x'.repeat(201) }, TZ, now).error, /up to 200/)
  assert.match(rules.reminderData({ ...good, date: '2027-02-30' }, TZ, now).error, /day/)
  assert.match(rules.reminderData({ ...good, time: '24:00' }, TZ, now).error, /time to be reminded/)
  assert.match(rules.reminderData({ ...good, date: '2027-03-01', time: '05:00' }, TZ, now).error, /still ahead/)
  assert.match(rules.reminderData({ ...good, channel: 'text' }, TZ, now).error, /how to be reminded/)
  assert.match(rules.reminderData({ ...good, recipient_user_ids: ['nope'] }, TZ, now).error, /who to remind/)

  const notice = rules.reminderNotice(
    { kind: 'before', offset_minutes: 15, title: null },
    { event: { title: 'Safety huddle', all_day: false, occurrence: { starts_at: '2027-03-01T15:00:00.000Z', ends_at: '2027-03-01T15:30:00.000Z' } } },
    TZ
  )

  assert.equal(notice.title, 'Reminder: Safety huddle')
  assert.equal(notice.body, 'Starts in 15 minutes: Safety huddle, March 1, 2027, 9:00 AM – 9:30 AM')
  assert.equal(rules.reminderNotice({ kind: 'before', offset_minutes: 0, title: null }, { event: { title: 'Drill', all_day: true, occurrence: { starts_at: '2027-03-02T06:00:00.000Z', ends_at: '2027-03-03T06:00:00.000Z' } } }, TZ).body, 'Starting now: Drill, March 2, 2027, all day')
  assert.equal(
    rules.reminderNotice({ kind: 'at', offset_minutes: null, title: 'Call the vendor' }, { task: { title: 'Fix the dock', task_number: 'TASK-000001', due_at: null } }, TZ).body,
    'Task TASK-000001: Fix the dock'
  )
  assert.equal(rules.reminderNotice({ kind: 'at', offset_minutes: null, title: 'Call the vendor' }, {}, TZ).body, 'Call the vendor')
})
