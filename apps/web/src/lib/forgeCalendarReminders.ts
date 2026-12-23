import { createServiceRoleClient } from '@repo/supabase/server'

import { getEffectiveTenantAccess } from '@/lib/forgeEffectiveAccess'
import { selectInChunks } from '@/lib/forgeInChunks'
import type { CalendarEvent, CalendarRights } from '@/lib/forgeCalendar'
import { calendarRights, canSee, companyTimeZone, eventsBetween, userNames } from '@/lib/forgeCalendar'
import type { Channel, EventTiming } from '@/lib/forgeCalendarRules'
import { addDays, dayOf, nextReminder, occurrences, reminderNotice, startOfDay, stillUseful } from '@/lib/forgeCalendarRules'

/**
 * Port slice 31b: reminders. A reminder before an event goes off before each time the event happens (next_at and
 * occurrence_at are the next one); a reminder at a set time goes off once. Each person sees the reminders they set and
 * the ones that remind them. The sweep (/api/calendar/cron, every five minutes) sends what is due: it claims each
 * reminder before sending, so two runs at once can't send it twice, and checks each person is still in the company
 * and can still see the event.
 */

const db = () => createServiceRoleClient() as any

export type Reminder = {
  id: string
  organization_id: string
  event_id: string | null
  task_id: string | null
  title: string | null
  kind: 'before' | 'at'
  offset_minutes: number | null
  next_at: string | null
  occurrence_at: string | null
  channel: Channel
  recipient_user_ids: string[]
  status: 'pending' | 'sent' | 'cancelled'
  sent_count: number
  last_sent_at: string | null
  created_by: string | null
  created_at: string
}

const REMINDER_COLUMNS =
  'id, organization_id, event_id, task_id, title, kind, offset_minutes, next_at, occurrence_at, channel, recipient_user_ids, status, sent_count, last_sent_at, created_by, created_at'

const EVENT_COLUMNS = 'id, organization_id, location_id, title, starts_at, ends_at, all_day, repeat, repeat_until, repeat_count, archived_at'

// ---------------------------------------------------------------------------
// People
// ---------------------------------------------------------------------------

/** Which of these people are active members of the company. */
export const activeMembers = async (organizationId: string, userIds: string[]) => {
  if (!userIds.length) return new Set<string>()

  const { data } = await selectInChunks<{ user_id: string }>(userIds, chunk =>
    db().from('organization_memberships').select('user_id').eq('organization_id', organizationId).eq('is_active', true).in('user_id', chunk).order('user_id')
  )

  return new Set<string>((data || []).map(row => row.user_id))
}

/** The company's active members by name, for choosing who to remind. */
export const memberChoices = async (organizationId: string) => {
  const { data } = await db().from('organization_memberships').select('user_id').eq('organization_id', organizationId).eq('is_active', true).limit(2000)
  const names = await userNames(((data || []) as any[]).map(row => row.user_id))

  return [...names.entries()].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name))
}

// ---------------------------------------------------------------------------
// Lists
// ---------------------------------------------------------------------------

export type ListedReminder = Reminder & { about: { event: { id: string; title: string } | null; task: { id: string; task_number: string; title: string } | null } }

/** Adds what each reminder is about. A task or event the person can't open is named but not linked by the page. */
const withAbout = async (organizationId: string, rows: Reminder[]): Promise<ListedReminder[]> => {
  const eventIds = [...new Set(rows.map(row => row.event_id).filter(Boolean) as string[])]
  const taskIds = [...new Set(rows.map(row => row.task_id).filter(Boolean) as string[])]

  const [events, tasks] = await Promise.all([
    eventIds.length ? db().from('forge_calendar_events').select('id, title').eq('organization_id', organizationId).in('id', eventIds) : { data: [] },
    taskIds.length ? db().from('forge_tasks').select('id, task_number, title').eq('organization_id', organizationId).in('id', taskIds) : { data: [] }
  ])

  const eventMap = new Map<string, any>(((events.data || []) as any[]).map(row => [row.id, row]))
  const taskMap = new Map<string, any>(((tasks.data || []) as any[]).map(row => [row.id, row]))

  return rows.map(row => ({ ...row, about: { event: (row.event_id && eventMap.get(row.event_id)) || null, task: (row.task_id && taskMap.get(row.task_id)) || null } }))
}

/** The reminders a person set or is reminded by, newest first (pending ones soonest first). */
export const remindersFor = async ({ organizationId, userId, status }: { organizationId: string; userId: string; status: Reminder['status'] | null }) => {
  let query = db().from('forge_calendar_reminders').select(REMINDER_COLUMNS).eq('organization_id', organizationId).or(`created_by.eq.${userId},recipient_user_ids.cs.{${userId}}`)

  if (status) query = query.eq('status', status)
  query = status === 'pending' ? query.order('next_at', { ascending: true }) : query.order('created_at', { ascending: false })
  const { data } = await query.limit(500)

  return withAbout(organizationId, (data || []) as Reminder[])
}

/** A person's reminders for one event (set by them or reminding them), pending first. */
export const eventRemindersFor = async ({ organizationId, userId, eventId }: { organizationId: string; userId: string; eventId: string }) => {
  const { data } = await db()
    .from('forge_calendar_reminders')
    .select(REMINDER_COLUMNS)
    .eq('organization_id', organizationId)
    .eq('event_id', eventId)
    .eq('status', 'pending')
    .or(`created_by.eq.${userId},recipient_user_ids.cs.{${userId}}`)
    .order('next_at')

  return (data || []) as Reminder[]
}

/** One reminder the person set or is reminded by. */
export const loadReminder = async (organizationId: string, userId: string, id: string) => {
  const { data } = await db().from('forge_calendar_reminders').select(REMINDER_COLUMNS).eq('organization_id', organizationId).eq('id', id).maybeSingle()
  const row = data as Reminder | null

  return row && (row.created_by === userId || row.recipient_user_ids.includes(userId)) ? row : null
}

// ---------------------------------------------------------------------------
// Reminders before events
// ---------------------------------------------------------------------------

/** Adds reminders before an event for one person. Those that would never go off (the event is over) are left out. */
export const addEventReminders = async ({
  organizationId,
  event,
  offsets,
  channel,
  userId,
  timeZone
}: {
  organizationId: string
  event: EventTiming & { id: string }
  offsets: number[]
  channel: Channel
  userId: string
  timeZone: string
}) => {
  const now = new Date()

  const rows = offsets
    .map(minutes => ({ minutes, next: nextReminder(event, minutes, now, timeZone) }))
    .filter(item => item.next)
    .map(item => ({
      organization_id: organizationId,
      event_id: event.id,
      kind: 'before',
      offset_minutes: item.minutes,
      next_at: item.next!.next_at,
      occurrence_at: item.next!.occurrence_at,
      channel,
      recipient_user_ids: [userId],
      created_by: userId
    }))

  if (!rows.length) return { added: 0, error: null }
  const { error } = await db().from('forge_calendar_reminders').insert(rows)

  return { added: error ? 0 : rows.length, error: error ? 'Unable to add the reminders.' : null }
}

/**
 * After an event's times change: each pending reminder before it moves to the next time the event happens. One whose
 * event won't happen again is cancelled. (1.0 left them at the old time.)
 */
export const retimeEventReminders = async ({ organizationId, event, timeZone, userId }: { organizationId: string; event: EventTiming & { id: string }; timeZone: string; userId: string }) => {
  const { data } = await db().from('forge_calendar_reminders').select('id, offset_minutes').eq('organization_id', organizationId).eq('event_id', event.id).eq('kind', 'before').eq('status', 'pending')
  const now = new Date()

  for (const row of (data || []) as { id: string; offset_minutes: number }[]) {
    const next = nextReminder(event, row.offset_minutes, now, timeZone)

    await db()
      .from('forge_calendar_reminders')
      .update(next ? { next_at: next.next_at, occurrence_at: next.occurrence_at } : { status: 'cancelled', next_at: null, cancelled_at: now.toISOString(), cancelled_by: userId })
      .eq('id', row.id)
      .eq('status', 'pending')
  }
}

// ---------------------------------------------------------------------------
// Sending
// ---------------------------------------------------------------------------

/** Queues the in-app and/or email notice of a reminder. Reported, never thrown. */
const queueReminder = async ({
  organizationId,
  reminder,
  recipients,
  notice,
  link
}: {
  organizationId: string
  reminder: Reminder
  recipients: string[]
  notice: { title: string; body: string }
  link: string
}) => {
  if (!recipients.length) return 0
  const supabase = db()

  try {
    const { data: event, error } = await supabase
      .from('forge_notification_events')
      .insert({
        organization_id: organizationId,
        source_module: 'calendar',
        event_type: 'calendar_reminder_due',
        visibility: 'customer',
        resource_type: 'forge_calendar_reminders',
        resource_id: reminder.id,
        actor_user_id: reminder.created_by,
        title: notice.title,
        body: notice.body,
        payload: { event_id: reminder.event_id, task_id: reminder.task_id, occurrence_at: reminder.occurrence_at }
      })
      .select('id')
      .single()

    if (error || !event) throw new Error(error?.message || 'no event')
    const channels: ('in_app' | 'email')[] = reminder.channel === 'both' ? ['in_app', 'email'] : [reminder.channel]
    const now = new Date().toISOString()

    const rows = recipients.flatMap(userId =>
      channels.map(channel => ({
        event_id: event.id,
        organization_id: organizationId,
        recipient_user_id: userId,
        recipient_audience: 'customer',
        channel,
        status: channel === 'in_app' ? 'sent' : 'pending',
        title: notice.title,
        body: notice.body,
        link_path: link,
        sent_at: channel === 'in_app' ? now : null
      }))
    )

    const { error: deliveryError } = await supabase.from('forge_notification_deliveries').insert(rows)

    if (deliveryError) throw new Error(deliveryError.message)

    return recipients.length
  } catch (error) {
    console.error('Calendar reminder notice failed:', error instanceof Error ? error.message : error)

    return 0
  }
}

type SweepEvent = EventTiming & { id: string; organization_id: string; location_id: string | null; title: string; archived_at: string | null }

/** The time of the event a reminder is for, when the event still happens then. */
const occurrenceOf = (event: SweepEvent, startsAt: string, timeZone: string) => {
  const start = new Date(startsAt)

  return occurrences(event, start, new Date(start.getTime() + 1), timeZone, 40).find(item => item.starts_at === start.toISOString()) || null
}

/**
 * Sends every due reminder, for every company. A reminder before an event then moves on to the next time the event
 * happens; one before a time that is already over is skipped and moved on, not sent late. Returns counts.
 */
export const runReminderCron = async (now = new Date(), limit = 500) => {
  const { data, error } = await db().from('forge_calendar_reminders').select(REMINDER_COLUMNS).eq('status', 'pending').lte('next_at', now.toISOString()).order('next_at').limit(limit)

  if (error) return { error: 'Unable to read the due reminders.' }
  const due = (data || []) as Reminder[]
  const summary = { due: due.length, sent: 0, skipped: 0, notices: 0 }

  if (!due.length) return summary

  const zones = new Map<string, string>()
  const rightsCache = new Map<string, Promise<CalendarRights>>()
  const zoneOf = async (organizationId: string) => zones.get(organizationId) || zones.set(organizationId, await companyTimeZone(organizationId)).get(organizationId)!

  const rightsOf = (organizationId: string, userId: string) => {
    const key = organizationId + ':' + userId

    if (!rightsCache.has(key)) rightsCache.set(key, getEffectiveTenantAccess({ organizationId, userId }).then(access => calendarRights(organizationId, userId, access)))

    return rightsCache.get(key)!
  }

  const eventIds = [...new Set(due.map(row => row.event_id).filter(Boolean) as string[])]
  const taskIds = [...new Set(due.map(row => row.task_id).filter(Boolean) as string[])]

  const [events, tasks] = await Promise.all([
    eventIds.length ? selectInChunks<SweepEvent>(eventIds, chunk => db().from('forge_calendar_events').select(EVENT_COLUMNS).in('id', chunk).order('id')) : { data: [] },
    taskIds.length ? selectInChunks<any>(taskIds, chunk => db().from('forge_tasks').select('id, task_number, title, due_at').in('id', chunk).order('id')) : { data: [] }
  ])

  const eventMap = new Map<string, SweepEvent>(((events.data || []) as SweepEvent[]).map(row => [row.id, row]))
  const taskMap = new Map<string, any>(((tasks.data || []) as any[]).map(row => [row.id, row]))

  for (const reminder of due) {
    const timeZone = await zoneOf(reminder.organization_id)
    const event = reminder.event_id ? eventMap.get(reminder.event_id) || null : null
    const task = reminder.task_id ? taskMap.get(reminder.task_id) || null : null
    let occurrence: { starts_at: string; ends_at: string } | null = null
    let send = true
    let change: Record<string, unknown>

    if (reminder.kind === 'before') {
      if (!event || event.archived_at) continue // cancelled with the event
      occurrence = reminder.occurrence_at ? occurrenceOf(event, reminder.occurrence_at, timeZone) : null
      if (!occurrence || !stillUseful(occurrence, now)) send = false
      const next = nextReminder(event, reminder.offset_minutes ?? 0, new Date(Math.max(now.getTime() - 1, new Date(reminder.occurrence_at || 0).getTime())), timeZone)

      change = next ? { next_at: next.next_at, occurrence_at: next.occurrence_at } : { status: 'sent' }
    } else {
      if (event && !event.archived_at) occurrence = { starts_at: event.starts_at, ends_at: event.ends_at }
      change = { status: 'sent' }
    }

    if (send) Object.assign(change, { sent_count: reminder.sent_count + 1, last_sent_at: now.toISOString() })

    // Claim it: only the run that moves it on sends it.
    const { data: claimed } = await db().from('forge_calendar_reminders').update(change).eq('id', reminder.id).eq('status', 'pending').eq('next_at', reminder.next_at).select('id')

    if (!claimed?.length) continue

    if (!send) {
      summary.skipped += 1
      continue
    }

    const members = await activeMembers(reminder.organization_id, reminder.recipient_user_ids)
    const recipients: string[] = []

    for (const userId of reminder.recipient_user_ids) {
      if (!members.has(userId)) continue
      if (event && !canSee(await rightsOf(reminder.organization_id, userId), event.location_id)) continue
      recipients.push(userId)
    }

    const notice = reminderNotice(reminder, { event: event && occurrence ? { title: event.title, all_day: event.all_day, occurrence } : null, task }, timeZone)

    const link = event
      ? `/calendar/events/${event.id}${occurrence ? '?on=' + encodeURIComponent(occurrence.starts_at) : ''}`
      : task
        ? `/tasks/${task.id}`
        : '/reminders'

    summary.notices += await queueReminder({ organizationId: reminder.organization_id, reminder, recipients, notice, link })
    summary.sent += 1
  }

  return summary
}

// ---------------------------------------------------------------------------
// Dashboard
// ---------------------------------------------------------------------------

export const UPCOMING_DAYS = 7

/** The dashboard's Upcoming Events (the next seven days) and My Reminders (pending ones reminding the person). */
export const dashboardCalendar = async ({ organizationId, userId, access }: { organizationId: string; userId: string; access: Parameters<typeof calendarRights>[2] }) => {
  const rights = await calendarRights(organizationId, userId, access)

  if (!rights.view) return null
  const timeZone = await companyTimeZone(organizationId)
  const today = dayOf(new Date(), timeZone)
  const from = new Date()
  const to = startOfDay(addDays(today, UPCOMING_DAYS), timeZone)

  const [shown, mine] = await Promise.all([
    eventsBetween({ organizationId, rights, from, to, timeZone }),
    db()
      .from('forge_calendar_reminders')
      .select(REMINDER_COLUMNS)
      .eq('organization_id', organizationId)
      .eq('status', 'pending')
      .contains('recipient_user_ids', [userId])
      .order('next_at')
      .limit(5)
  ])

  const reminders = await withAbout(organizationId, (mine.data || []) as Reminder[])

  return {
    timeZone,
    events: shown.slice(0, 8).map(item => ({ id: item.event.id, title: item.event.title, all_day: item.event.all_day, starts_at: item.starts_at, ends_at: item.ends_at })),
    moreEvents: Math.max(0, shown.length - 8),
    reminders: reminders.map(item => ({ id: item.id, title: item.title || item.about.event?.title || item.about.task?.title || 'Reminder', next_at: item.next_at as string, kind: item.kind, offset_minutes: item.offset_minutes }))
  }
}

export type DashboardCalendar = NonNullable<Awaited<ReturnType<typeof dashboardCalendar>>>

export type { CalendarEvent }
