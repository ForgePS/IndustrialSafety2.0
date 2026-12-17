/**
 * Port slice 31a: the rules behind the company calendar, kept free of server code so they can be unit tested.
 *
 * 1.0 (industrial-calendar.service.ts) repeated events by adding days or months to the time in the server's clock, so
 * a weekly 9:00 meeting moved to 8:00 or 10:00 after a daylight saving change, and a monthly event on the 31st slid
 * into the next month (Jan 31, Mar 3, Apr 3...). Here every time is read in the company's time zone: a repeating event
 * keeps its wall-clock time, and a monthly event on a day a month doesn't have falls on that month's last day.
 */

export const REPEATS = {
  none: 'Does not repeat',
  daily: 'Every day',
  weekly: 'Every week',
  monthly: 'Every month'
} as const

export type Repeat = keyof typeof REPEATS

export const VIEWS = { month: 'Month', week: 'Week', day: 'Day', agenda: 'Agenda' } as const

export type View = keyof typeof VIEWS

/** 1.0's starting categories, made for a company the first time its calendar opens. */
export const DEFAULT_CATEGORIES = [
  { name: 'General', color: '#696cff', sort_order: 10 },
  { name: 'Meeting', color: '#03c3ec', sort_order: 20 },
  { name: 'Training', color: '#71dd37', sort_order: 30 },
  { name: 'Inspection', color: '#ffab00', sort_order: 40 },
  { name: 'Safety', color: '#ff3e1d', sort_order: 50 },
  { name: 'Compliance', color: '#8592a3', sort_order: 60 },
  { name: 'Maintenance', color: '#233446', sort_order: 70 },
  { name: 'Deadline', color: '#e83e8c', sort_order: 80 }
] as const

export const MAX_TITLE = 500
export const MAX_DESCRIPTION = 5000
export const MAX_CATEGORY_NAME = 120
export const MAX_REPEAT_COUNT = 366

/** An event (one occurrence) can last up to this many days. */
export const MAX_EVENT_DAYS = 366
export const AGENDA_DAYS = 14

/** Occurrences shown for one range; a month view needs far fewer. */
export const MAX_OCCURRENCES = 1000

const DAY_MS = 86_400_000
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const DAY = /^(\d{4})-(\d{2})-(\d{2})$/
const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/
const COLOR = /^#[0-9a-f]{6}$/i

export const isUuid = (value: unknown): value is string => typeof value === 'string' && UUID.test(value)

export const uuidOrNull = (value: unknown) => (isUuid(value) ? value.toLowerCase() : null)

/** Trimmed text up to `max` characters, or null when blank. */
export const text = (value: unknown, max: number) => {
  const cleaned = typeof value === 'string' ? value.trim() : ''

  return cleaned ? cleaned.slice(0, max) : null
}

export const isRepeat = (value: unknown): value is Repeat => typeof value === 'string' && Object.hasOwn(REPEATS, value)

export const isView = (value: unknown): value is View => typeof value === 'string' && Object.hasOwn(VIEWS, value)

// ---------------------------------------------------------------------------
// Days and times in a time zone
// ---------------------------------------------------------------------------

export type Parts = { year: number; month: number; day: number; hour: number; minute: number; second: number }

const formatters = new Map<string, Intl.DateTimeFormat>()

/** The wall-clock reading of an instant in a time zone. */
export const zonedParts = (instant: Date, timeZone: string): Parts => {
  let formatter = formatters.get(timeZone)

  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
    formatters.set(timeZone, formatter)
  }

  const parts = Object.fromEntries(formatter.formatToParts(instant).map(part => [part.type, part.value]))

  return { year: Number(parts.year), month: Number(parts.month), day: Number(parts.day), hour: Number(parts.hour), minute: Number(parts.minute), second: Number(parts.second) }
}

/** How far a time zone's clock is ahead of UTC at an instant, in milliseconds. */
const offsetAt = (instant: number, timeZone: string) => {
  const seen = zonedParts(new Date(instant), timeZone)

  return Date.UTC(seen.year, seen.month - 1, seen.day, seen.hour, seen.minute, seen.second) - Math.floor(instant / 1000) * 1000
}

/**
 * The instant a wall-clock time happens in a time zone. A time skipped when the clocks go forward moves forward by
 * the change (2:30 becomes 3:30); a time that happens twice when they go back takes the first.
 */
export const zonedInstant = (year: number, month: number, day: number, hour: number, minute: number, timeZone: string) => {
  const wall = Date.UTC(year, month - 1, day, hour, minute)

  // The offsets half a day either side cover any change near this time.
  const before = offsetAt(wall - 43_200_000, timeZone)
  const after = offsetAt(wall + 43_200_000, timeZone)

  const reads = (instant: number) => {
    const seen = zonedParts(new Date(instant), timeZone)

    return seen.year === year && seen.month === month && seen.day === day && seen.hour === hour && seen.minute === minute
  }

  const matching = [wall - before, wall - after].filter(reads).sort((a, b) => a - b)

  return new Date(matching.length ? matching[0] : wall - before)
}

/** A YYYY-MM-DD day as numbers, or null when it isn't a real day. */
export const parseDay = (value: unknown) => {
  const match = typeof value === 'string' ? DAY.exec(value.trim()) : null

  if (!match) return null
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])]
  const check = new Date(Date.UTC(year, month - 1, day))

  if (year < 1900 || year > 2200 || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return null

  return { year, month, day }
}

const dayString = (year: number, month: number, day: number) => `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`

/** The local day (YYYY-MM-DD) an instant falls on in a time zone. */
export const dayOf = (instant: Date | string, timeZone: string) => {
  const parts = zonedParts(new Date(instant), timeZone)

  return dayString(parts.year, parts.month, parts.day)
}

/** A day moved by whole days. */
export const addDays = (day: string, count: number) => {
  const parsed = parseDay(day)!
  const moved = new Date(Date.UTC(parsed.year, parsed.month - 1, parsed.day) + count * DAY_MS)

  return dayString(moved.getUTCFullYear(), moved.getUTCMonth() + 1, moved.getUTCDate())
}

const daysInMonth = (year: number, month: number) => new Date(Date.UTC(year, month, 0)).getUTCDate()

/** A day moved by whole months, on the same day of the month or that month's last day. */
export const addMonths = (day: string, count: number, dayOfMonth?: number) => {
  const parsed = parseDay(day)!
  const index = parsed.year * 12 + (parsed.month - 1) + count
  const [year, month] = [Math.floor(index / 12), (index % 12) + 1]

  return dayString(year, month, Math.min(dayOfMonth ?? parsed.day, daysInMonth(year, month)))
}

/** Whole days from one day to another. */
export const daysBetween = (from: string, to: string) => {
  const a = parseDay(from)!
  const b = parseDay(to)!

  return Math.round((Date.UTC(b.year, b.month - 1, b.day) - Date.UTC(a.year, a.month - 1, a.day)) / DAY_MS)
}

/** 0 for Sunday to 6 for Saturday. */
export const weekday = (day: string) => {
  const parsed = parseDay(day)!

  return new Date(Date.UTC(parsed.year, parsed.month - 1, parsed.day)).getUTCDay()
}

/** Local midnight at the start of a day. */
export const startOfDay = (day: string, timeZone: string) => {
  const parsed = parseDay(day)!

  return zonedInstant(parsed.year, parsed.month, parsed.day, 0, 0, timeZone)
}

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------

/** An event as saved: one occurrence's times, and how it repeats. */
export type EventTiming = {
  starts_at: string
  ends_at: string
  all_day: boolean
  repeat: Repeat | string
  repeat_until: string | null
  repeat_count: number | null
}

/** What the event form sends: days and times as the person reads them in the company's time zone. */
export type EventValues = {
  title: string
  description: string
  location_id: string
  category_id: string
  all_day: boolean
  start_date: string
  start_time: string
  end_date: string
  end_time: string
  repeat: string
  repeat_until: string
  repeat_count: string
}

export type EventData = {
  title: string
  description: string | null
  location_id: string | null
  category_id: string | null
  all_day: boolean
  starts_at: string
  ends_at: string
  repeat: Repeat
  repeat_until: string | null
  repeat_count: number | null
}

/**
 * Checks the event form and turns it into the times to save. An all-day event runs from local midnight on its first
 * day to local midnight after its last. A timed event without an end date ends on its start day.
 */
export const eventData = (values: Partial<EventValues>, timeZone: string): { data: EventData; error: null } | { data: null; error: string } => {
  const fail = (error: string) => ({ data: null, error })
  const title = text(values.title, MAX_TITLE + 1)

  if (!title) return fail('Give the event a title.')
  if (title.length > MAX_TITLE) return fail(`The title can be up to ${MAX_TITLE} characters.`)
  const description = text(values.description, MAX_DESCRIPTION + 1)

  if (description && description.length > MAX_DESCRIPTION) return fail(`The description can be up to ${MAX_DESCRIPTION.toLocaleString('en-US')} characters.`)
  const start = parseDay(values.start_date)

  if (!start) return fail('Choose the day the event starts.')
  const endDay = values.end_date ? parseDay(values.end_date) : start

  if (!endDay) return fail('The end day is not a real day.')
  const allDay = Boolean(values.all_day)
  let startsAt: Date
  let endsAt: Date

  if (allDay) {
    const last = dayString(endDay.year, endDay.month, endDay.day)

    if (daysBetween(dayString(start.year, start.month, start.day), last) < 0) return fail('The event ends before it starts.')
    startsAt = zonedInstant(start.year, start.month, start.day, 0, 0, timeZone)
    const after = parseDay(addDays(last, 1))!

    endsAt = zonedInstant(after.year, after.month, after.day, 0, 0, timeZone)
  } else {
    const startTime = TIME.exec(String(values.start_time || '').trim())

    if (!startTime) return fail('Choose the time the event starts.')
    const endTime = values.end_time ? TIME.exec(String(values.end_time).trim()) : startTime

    if (!endTime) return fail('The end time is not a real time.')
    startsAt = zonedInstant(start.year, start.month, start.day, Number(startTime[1]), Number(startTime[2]), timeZone)
    endsAt = zonedInstant(endDay.year, endDay.month, endDay.day, Number(endTime[1]), Number(endTime[2]), timeZone)
    if (endsAt.getTime() < startsAt.getTime()) return fail('The event ends before it starts.')
  }

  if (endsAt.getTime() - startsAt.getTime() > MAX_EVENT_DAYS * DAY_MS) return fail(`An event can last up to ${MAX_EVENT_DAYS} days. Make it repeat instead.`)
  const repeat = values.repeat ? String(values.repeat) : 'none'

  if (!isRepeat(repeat)) return fail('Choose how the event repeats.')
  let repeatUntil: string | null = null
  let repeatCount: number | null = null

  if (repeat !== 'none') {
    if (values.repeat_until) {
      const until = parseDay(values.repeat_until)

      if (!until) return fail('The last day it repeats is not a real day.')
      repeatUntil = dayString(until.year, until.month, until.day)
      if (daysBetween(dayString(start.year, start.month, start.day), repeatUntil) < 0) return fail('It stops repeating before it starts.')
    }

    if (values.repeat_count !== undefined && String(values.repeat_count).trim() !== '') {
      const count = Number(values.repeat_count)

      if (!Number.isInteger(count) || count < 1 || count > MAX_REPEAT_COUNT) return fail(`It can happen 1 to ${MAX_REPEAT_COUNT} times.`)
      repeatCount = count
    }
  }

  return {
    data: {
      title,
      description,
      location_id: uuidOrNull(values.location_id),
      category_id: uuidOrNull(values.category_id),
      all_day: allDay,
      starts_at: startsAt.toISOString(),
      ends_at: endsAt.toISOString(),
      repeat,
      repeat_until: repeatUntil,
      repeat_count: repeatCount
    },
    error: null
  }
}

const hhmm = (parts: Parts) => `${String(parts.hour).padStart(2, '0')}:${String(parts.minute).padStart(2, '0')}`

/** A saved event back as the form's values, read in the company's time zone. */
export const eventValues = (
  event: EventTiming & { title: string; description: string | null; location_id: string | null; category_id: string | null },
  timeZone: string
): EventValues => {
  const start = zonedParts(new Date(event.starts_at), timeZone)
  const end = zonedParts(new Date(event.ends_at), timeZone)
  const startDay = dayString(start.year, start.month, start.day)

  return {
    title: event.title,
    description: event.description || '',
    location_id: event.location_id || '',
    category_id: event.category_id || '',
    all_day: event.all_day,
    start_date: startDay,
    start_time: event.all_day ? '' : hhmm(start),

    // An all-day event's end is midnight after its last day.
    end_date: event.all_day ? addDays(dayString(end.year, end.month, end.day), -1) : dayString(end.year, end.month, end.day),
    end_time: event.all_day ? '' : hhmm(end),
    repeat: event.repeat,
    repeat_until: event.repeat_until || '',
    repeat_count: event.repeat_count ? String(event.repeat_count) : ''
  }
}

export type Occurrence = { index: number; starts_at: string; ends_at: string }

/**
 * The occurrences of an event that overlap [from, to). Each keeps the first one's wall-clock start in the company's
 * time zone, and its length (in days for an all-day event, in time otherwise). Stops at the last day or count it
 * repeats to, and after `cap` occurrences.
 */
export const occurrences = (event: EventTiming, from: Date, to: Date, timeZone: string, cap = MAX_OCCURRENCES): Occurrence[] => {
  const first = { start: new Date(event.starts_at), end: new Date(event.ends_at) }

  const overlaps = (start: Date, end: Date) =>
    end.getTime() === start.getTime() ? start >= from && start < to : end > from && start < to

  if (!isRepeat(event.repeat) || event.repeat === 'none') {
    return overlaps(first.start, first.end) ? [{ index: 0, starts_at: first.start.toISOString(), ends_at: first.end.toISOString() }] : []
  }

  const local = zonedParts(first.start, timeZone)
  const startDay = dayString(local.year, local.month, local.day)
  const lengthDays = event.all_day ? Math.max(1, daysBetween(startDay, dayOf(first.end, timeZone))) : 0
  const lengthMs = first.end.getTime() - first.start.getTime()
  const step = event.repeat === 'daily' ? 1 : event.repeat === 'weekly' ? 7 : 0
  const dayAt = (index: number) => (step ? addDays(startDay, index * step) : addMonths(startDay, index, local.day))
  const limit = event.repeat_count ?? Number.POSITIVE_INFINITY
  const found: Occurrence[] = []

  // Start just before the range instead of walking from the first occurrence.
  const fromDay = dayOf(from, timeZone)
  const behind = daysBetween(startDay, fromDay) - Math.ceil(lengthMs / DAY_MS) - lengthDays - 1
  let index = behind <= 0 ? 0 : step ? Math.floor(behind / step) : Math.max(0, Math.floor(behind / 31) - 1)

  for (; index < limit && found.length < cap; index += 1) {
    const day = dayAt(index)

    if (event.repeat_until && daysBetween(event.repeat_until, day) > 0) break
    const parsed = parseDay(day)!
    const start = zonedInstant(parsed.year, parsed.month, parsed.day, local.hour, local.minute, timeZone)

    if (start >= to) break
    let end: Date

    if (event.all_day) {
      const after = parseDay(addDays(day, lengthDays))!

      end = zonedInstant(after.year, after.month, after.day, 0, 0, timeZone)
    } else end = new Date(start.getTime() + lengthMs)
    if (overlaps(start, end)) found.push({ index, starts_at: start.toISOString(), ends_at: end.toISOString() })
  }

  return found
}

/** How an event repeats, in words. */
export const repeatText = (event: Pick<EventTiming, 'repeat' | 'repeat_until' | 'repeat_count'>) => {
  if (!isRepeat(event.repeat) || event.repeat === 'none') return REPEATS.none
  const parts: string[] = [REPEATS[event.repeat]]

  if (event.repeat_until) parts.push(`until ${longDay(event.repeat_until)}`)
  if (event.repeat_count) parts.push(event.repeat_count === 1 ? 'once' : `${event.repeat_count} times`)

  return parts.join(', ')
}

// ---------------------------------------------------------------------------
// Views
// ---------------------------------------------------------------------------

/** The days a view shows around a day: whole weeks (Sunday to Saturday) for a month, a week, a day, or the agenda's two weeks. */
export const viewDays = (view: View, day: string) => {
  if (view === 'day') return [day]
  if (view === 'agenda') return Array.from({ length: AGENDA_DAYS }, (_, i) => addDays(day, i))

  if (view === 'week') {
    const sunday = addDays(day, -weekday(day))

    return Array.from({ length: 7 }, (_, i) => addDays(sunday, i))
  }

  const parsed = parseDay(day)!
  const first = dayString(parsed.year, parsed.month, 1)
  const last = dayString(parsed.year, parsed.month, daysInMonth(parsed.year, parsed.month))
  const gridStart = addDays(first, -weekday(first))
  const gridEnd = addDays(last, 6 - weekday(last))

  return Array.from({ length: daysBetween(gridStart, gridEnd) + 1 }, (_, i) => addDays(gridStart, i))
}

/** The instants a view covers: local midnight before its first day to local midnight after its last. */
export const viewRange = (view: View, day: string, timeZone: string) => {
  const days = viewDays(view, day)

  return { days, from: startOfDay(days[0], timeZone), to: startOfDay(addDays(days[days.length - 1], 1), timeZone) }
}

/** The day the previous or next page of a view opens on. */
export const shiftDay = (view: View, day: string, direction: 1 | -1) =>
  view === 'month' ? addMonths(day, direction, 1) : addDays(day, direction * (view === 'week' ? 7 : view === 'agenda' ? AGENDA_DAYS : 1))

/** Whether something running from `start` to `end` shows on a local day. */
export const onDay = (start: Date | string, end: Date | string, day: string, timeZone: string) => {
  const dayStart = startOfDay(day, timeZone)
  const dayEnd = startOfDay(addDays(day, 1), timeZone)
  const [a, b] = [new Date(start), new Date(end)]

  return b.getTime() === a.getTime() ? a >= dayStart && a < dayEnd : b > dayStart && a < dayEnd
}

/** Items by the local days they show on (one running over several days shows on each). */
export const byDay = <T extends { starts_at: string; ends_at: string }>(items: readonly T[], days: readonly string[], timeZone: string) =>
  new Map(days.map(day => [day, items.filter(item => onDay(item.starts_at, item.ends_at, day, timeZone))]))

// ---------------------------------------------------------------------------
// Words
// ---------------------------------------------------------------------------

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

export const WEEKDAY_SHORT = WEEKDAYS.map(name => name.slice(0, 3))

/** "June 3, 2027" */
export const longDay = (day: string) => {
  const parsed = parseDay(day)

  return parsed ? `${MONTHS[parsed.month - 1]} ${parsed.day}, ${parsed.year}` : day
}

/** "Thursday, June 3" */
export const dayHeading = (day: string) => {
  const parsed = parseDay(day)!

  return `${WEEKDAYS[weekday(day)]}, ${MONTHS[parsed.month - 1]} ${parsed.day}`
}

/** The heading of a view: "June 2027", "May 30 – June 5, 2027", "Thursday, June 3, 2027". */
export const viewTitle = (view: View, day: string) => {
  const parsed = parseDay(day)!

  if (view === 'month') return `${MONTHS[parsed.month - 1]} ${parsed.year}`
  if (view === 'day') return `${dayHeading(day)}, ${parsed.year}`
  const days = viewDays(view, day)
  const [a, b] = [parseDay(days[0])!, parseDay(days[days.length - 1])!]
  const left = `${MONTHS[a.month - 1]} ${a.day}${a.year !== b.year ? ', ' + a.year : ''}`
  const right = `${a.month !== b.month || a.year !== b.year ? MONTHS[b.month - 1] + ' ' : ''}${b.day}, ${b.year}`

  return `${left} – ${right}`
}

/** "9:00 AM" in the company's time zone. */
export const clockTime = (instant: Date | string, timeZone: string) => {
  const parts = zonedParts(new Date(instant), timeZone)
  const hour = parts.hour % 12 || 12

  return `${hour}:${String(parts.minute).padStart(2, '0')} ${parts.hour < 12 ? 'AM' : 'PM'}`
}

/** When an occurrence happens, in words: "All day", "June 3 – June 5", "9:00 AM – 10:30 AM", "9:00 AM – June 4, 1:00 PM". */
export const whenText = (occurrence: { starts_at: string; ends_at: string }, allDay: boolean, timeZone: string) => {
  const startDay = dayOf(occurrence.starts_at, timeZone)

  if (allDay) {
    const lastDay = addDays(dayOf(occurrence.ends_at, timeZone), -1)

    return daysBetween(startDay, lastDay) > 0 ? `${longDay(startDay)} – ${longDay(lastDay)}, all day` : `${longDay(startDay)}, all day`
  }

  const endDay = dayOf(occurrence.ends_at, timeZone)
  const start = `${longDay(startDay)}, ${clockTime(occurrence.starts_at, timeZone)}`

  if (occurrence.ends_at === occurrence.starts_at) return start
  if (endDay === startDay) return `${start} – ${clockTime(occurrence.ends_at, timeZone)}`

  return `${start} – ${longDay(endDay)}, ${clockTime(occurrence.ends_at, timeZone)}`
}

// ---------------------------------------------------------------------------
// Categories
// ---------------------------------------------------------------------------

export type CategoryValues = { name: string; color: string; sort_order: string | number }

export const categoryData = (values: Partial<CategoryValues>) => {
  const name = text(values.name, MAX_CATEGORY_NAME + 1)

  if (!name) return { data: null, error: 'Give the category a name.' }
  if (name.length > MAX_CATEGORY_NAME) return { data: null, error: `A category name can be up to ${MAX_CATEGORY_NAME} characters.` }
  const color = String(values.color || '').trim()

  if (!COLOR.test(color)) return { data: null, error: 'Choose a color.' }
  const order = values.sort_order === undefined || values.sort_order === '' ? 100 : Number(values.sort_order)

  if (!Number.isInteger(order) || order < 0 || order > 10000) return { data: null, error: 'The order is a whole number from 0 to 10,000.' }

  return { data: { name, color: color.toLowerCase(), sort_order: order }, error: null }
}

/** Black or white text, whichever reads better on a category color. */
export const textOn = (color: string) => {
  if (!COLOR.test(color)) return '#ffffff'
  const [r, g, b] = [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16) / 255).map(c => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
  const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b

  return luminance > 0.179 ? '#000000' : '#ffffff'
}

// ---------------------------------------------------------------------------
// Reminders (31b)
// ---------------------------------------------------------------------------

/** Minutes before an event, as the event form and the event page offer them (1.0 took any number up to a year). */
export const REMINDER_OFFSETS = [0, 5, 15, 30, 60, 120, 1440, 2880, 10080] as const
export const DEFAULT_REMINDER_OFFSET = 15
export const MAX_REMINDER_OFFSETS = 10
export const MAX_OFFSET_MINUTES = 525600
export const MAX_REMINDER_TITLE = 200
export const MAX_RECIPIENTS = 50

export const CHANNELS = { in_app: 'In the app', email: 'Email', both: 'In the app and by email' } as const
export type Channel = keyof typeof CHANNELS
export const isChannel = (value: unknown): value is Channel => typeof value === 'string' && Object.hasOwn(CHANNELS, value)

export const REMINDER_STATUSES = { pending: 'Pending', sent: 'Sent', cancelled: 'Cancelled' } as const

/** "15 minutes before", "1 hour before", "2 days before", "At the start". */
export const offsetText = (minutes: number) => {
  if (minutes === 0) return 'At the start'
  const unit = (count: number, name: string) => `${count} ${name}${count === 1 ? '' : 's'} before`

  if (minutes % 10080 === 0) return unit(minutes / 10080, 'week')
  if (minutes % 1440 === 0) return unit(minutes / 1440, 'day')
  if (minutes % 60 === 0) return unit(minutes / 60, 'hour')

  return unit(minutes, 'minute')
}

/** The minutes chosen on the event form: whole numbers from 0 to a year, each once, at most ten. */
export const reminderOffsets = (value: unknown): { data: number[]; error: null } | { data: null; error: string } => {
  const list = Array.isArray(value) ? value : []
  const minutes = [...new Set(list.map(item => Number(item)))]

  if (minutes.some(item => !Number.isInteger(item) || item < 0 || item > MAX_OFFSET_MINUTES)) return { data: null, error: 'A reminder is from 0 minutes to a year before.' }
  if (minutes.length > MAX_REMINDER_OFFSETS) return { data: null, error: `An event can have up to ${MAX_REMINDER_OFFSETS} reminders for you.` }

  return { data: minutes.sort((a, b) => a - b), error: null }
}

/**
 * The next reminder before an event: the first time the event starts after `after` (a reminder isn't sent for a time
 * that has started), and when to remind for it. Null when the event won't happen again.
 */
export const nextReminder = (event: EventTiming, offsetMinutes: number, after: Date, timeZone: string) => {
  const horizon = new Date(after.getTime() + 400 * DAY_MS)
  const next = occurrences(event, after, horizon, timeZone, 40).find(item => new Date(item.starts_at) > after)

  if (!next) return null

  return { occurrence_at: next.starts_at, next_at: new Date(new Date(next.starts_at).getTime() - offsetMinutes * 60000).toISOString() }
}

/**
 * Whether a due reminder before an event is still worth sending: until that time of the event has ended (an hour after it starts when it has no length). One missed
 * while nothing ran is sent late rather than not at all, but not after the event is over.
 */
export const stillUseful = (occurrence: { starts_at: string; ends_at: string }, now: Date) => {
  const end = occurrence.ends_at === occurrence.starts_at ? new Date(occurrence.starts_at).getTime() + 3600000 : new Date(occurrence.ends_at).getTime()

  return end > now.getTime()
}

export type ReminderValues = { title: string; date: string; time: string; channel: string; event_id: string; task_id: string; recipient_user_ids: string[] }

export type ReminderData = { title: string | null; next_at: string; channel: Channel; event_id: string | null; task_id: string | null; recipient_user_ids: string[] }

/** Checks a reminder at a set time (the Reminders page). Its time is in the company's time zone and must be ahead. */
export const reminderData = (values: Partial<ReminderValues>, timeZone: string, now: Date): { data: ReminderData; error: null } | { data: null; error: string } => {
  const fail = (error: string) => ({ data: null, error })
  const title = text(values.title, MAX_REMINDER_TITLE + 1)

  if (title && title.length > MAX_REMINDER_TITLE) return fail(`A reminder's title can be up to ${MAX_REMINDER_TITLE} characters.`)
  const eventId = uuidOrNull(values.event_id)
  const taskId = uuidOrNull(values.task_id)

  if (!title && !eventId && !taskId) return fail('Give the reminder a title, or choose what it is about.')
  const day = parseDay(values.date)

  if (!day) return fail('Choose the day to be reminded.')
  const time = /^(\d{2}):(\d{2})$/.exec(String(values.time || ''))

  if (!time || Number(time[1]) > 23 || Number(time[2]) > 59) return fail('Choose the time to be reminded.')
  const at = zonedInstant(day.year, day.month, day.day, Number(time[1]), Number(time[2]), timeZone)

  if (at.getTime() <= now.getTime()) return fail('Choose a time that is still ahead.')
  if (!isChannel(values.channel)) return fail('Choose how to be reminded.')
  const people = [...new Set((values.recipient_user_ids || []).map(uuidOrNull).filter((id): id is string => Boolean(id)))]

  if (!people.length) return fail('Choose who to remind.')
  if (people.length > MAX_RECIPIENTS) return fail(`A reminder can go to up to ${MAX_RECIPIENTS} people.`)

  return { data: { title, next_at: at.toISOString(), channel: values.channel, event_id: eventId, task_id: taskId, recipient_user_ids: people }, error: null }
}

/** The notice: "Reminder: Safety huddle" and "Starts in 15 minutes: Monday, April 5, 9:00 AM – 10:00 AM". */
export const reminderNotice = (
  reminder: { kind: string; offset_minutes: number | null; title: string | null },
  about: { event?: { title: string; all_day: boolean; occurrence: { starts_at: string; ends_at: string } } | null; task?: { title: string; task_number: string; due_at: string | null } | null },
  timeZone: string
) => {
  const name = reminder.title || about.event?.title || about.task?.title || 'Reminder'
  const lines: string[] = []

  if (about.event) {
    const lead = reminder.kind === 'before' && reminder.offset_minutes !== null ? (reminder.offset_minutes === 0 ? 'Starting now' : `Starts in ${offsetText(reminder.offset_minutes).replace(' before', '')}`) : 'Event'

    lines.push(`${lead}: ${about.event.title}, ${whenText(about.event.occurrence, about.event.all_day, timeZone)}`)
  }

  if (about.task) lines.push(`Task ${about.task.task_number}: ${about.task.title}${about.task.due_at ? `, due ${whenText({ starts_at: about.task.due_at, ends_at: about.task.due_at }, false, timeZone)}` : ''}`)

  return { title: `Reminder: ${name}`.slice(0, 200), body: (lines.join('\n') || name).slice(0, 2000) }
}
