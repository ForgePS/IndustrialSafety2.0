'use server'

import { revalidatePath } from 'next/cache'
import { createServiceRoleClient } from '@repo/supabase/server'

import { writeForgeAudit } from '@/lib/forgeAudit'
import { calendarSession, loadEvent } from '@/lib/forgeCalendar'
import type { CalendarSession } from '@/lib/forgeCalendar'
import { activeMembers, addEventReminders, loadReminder } from '@/lib/forgeCalendarReminders'
import type { ReminderValues } from '@/lib/forgeCalendarRules'
import { isChannel, isUuid, reminderData, reminderOffsets } from '@/lib/forgeCalendarRules'
import { getScopedTasks } from '@/lib/forgeTasks'

/**
 * Port slice 31b: reminder actions. Anyone with the calendar reminds themselves: before an event they can see, or at a
 * set time about a task they can see or on its own. Reminding other people takes calendar.manage (somewhere), and
 * they must be active members of the company. The person who set a reminder cancels it; someone else it reminds can
 * stop it reminding them.
 */

type Result = { error?: string; message?: string; id?: string }

const db = () => createServiceRoleClient() as any
const NOT_FOUND = "That reminder wasn't found."

const refresh = () => {
  revalidatePath('/reminders')
  revalidatePath('/calendar', 'layout')
  revalidatePath('/dashboard')
}

const audit = (who: CalendarSession, action: string, entityId: string, afterValue: Record<string, unknown> | null) =>
  writeForgeAudit({ actorUserId: who.userId, organizationId: who.organizationId, action, entityType: 'forge_calendar_reminders', entityId, afterValue })

/** "Remind me" on an event's page: minutes before each time it happens. */
export const addEventReminder = async (eventId: string, minutes: number, channel: string): Promise<Result> => {
  const who = await calendarSession()

  if (!who || !isUuid(eventId)) return { error: "That event wasn't found." }
  const event = await loadEvent(who.organizationId, eventId, who.rights)

  if (!event) return { error: "That event wasn't found." }
  const offsets = reminderOffsets([minutes])

  if (offsets.error || offsets.data!.length !== 1) return { error: offsets.error || 'Choose when to be reminded.' }
  if (!isChannel(channel)) return { error: 'Choose how to be reminded.' }

  const { data: same } = await db()
    .from('forge_calendar_reminders')
    .select('id')
    .eq('organization_id', who.organizationId)
    .eq('event_id', eventId)
    .eq('kind', 'before')
    .eq('offset_minutes', offsets.data![0])
    .eq('status', 'pending')
    .contains('recipient_user_ids', [who.userId])
    .limit(1)

  if (same?.length) return { error: 'You already have that reminder for this event.' }
  const added = await addEventReminders({ organizationId: who.organizationId, event, offsets: offsets.data!, channel, userId: who.userId, timeZone: who.timeZone })

  if (added.error) return { error: added.error }
  if (!added.added) return { error: 'This event won’t happen again, so there is nothing to remind you of.' }
  await audit(who, 'calendar_reminder.added', eventId, { event_id: eventId, offset_minutes: offsets.data![0], channel })
  refresh()

  return { message: 'Reminder set.' }
}

/** A reminder at a set time (the Reminders page). */
export const addReminder = async (values: ReminderValues): Promise<Result> => {
  const who = await calendarSession()

  if (!who) return { error: 'You do not have permission to set reminders.' }
  const checked = reminderData(values, who.timeZone, new Date())

  if (checked.error) return { error: checked.error }
  const data = checked.data!
  const others = data.recipient_user_ids.filter(id => id !== who.userId)

  if (others.length && !who.rights.manage) return { error: 'You can set reminders only for yourself.' }
  const members = await activeMembers(who.organizationId, data.recipient_user_ids)

  if (data.recipient_user_ids.some(id => !members.has(id))) return { error: 'Remind only people in the company.' }

  if (data.event_id && !(await loadEvent(who.organizationId, data.event_id, who.rights))) return { error: "That event wasn't found." }

  if (data.task_id) {
    const tasks = who.tasksPermission ? ((await getScopedTasks({ organizationId: who.organizationId, userId: who.userId, permission: who.tasksPermission })) as any[]) : []

    if (!tasks.some(task => task.id === data.task_id)) return { error: "That task wasn't found." }
  }

  const { data: row, error } = await db()
    .from('forge_calendar_reminders')
    .insert({ ...data, organization_id: who.organizationId, kind: 'at', created_by: who.userId })
    .select('id')
    .single()

  if (error || !row) return { error: 'Unable to set the reminder.' }
  await audit(who, 'calendar_reminder.added', row.id, data)
  refresh()

  return { id: row.id, message: 'Reminder set.' }
}

/** The person who set it cancels it; anyone else it reminds stops it reminding them (the last one cancels it). */
export const cancelReminder = async (id: string): Promise<Result> => {
  const who = await calendarSession()

  if (!who || !isUuid(id)) return { error: NOT_FOUND }
  const reminder = await loadReminder(who.organizationId, who.userId, id)

  if (!reminder) return { error: NOT_FOUND }
  if (reminder.status !== 'pending') return { error: 'That reminder has already been sent or cancelled.' }
  const rest = reminder.recipient_user_ids.filter(userId => userId !== who.userId)
  const cancel = reminder.created_by === who.userId || !rest.length
  const now = new Date().toISOString()

  const { data, error } = await db()
    .from('forge_calendar_reminders')
    .update(cancel ? { status: 'cancelled', next_at: null, cancelled_at: now, cancelled_by: who.userId } : { recipient_user_ids: rest })
    .eq('organization_id', who.organizationId)
    .eq('id', id)
    .eq('status', 'pending')
    .select('id')

  if (error || !data?.length) return { error: 'Unable to change the reminder.' }
  await audit(who, cancel ? 'calendar_reminder.cancelled' : 'calendar_reminder.left', id, cancel ? null : { recipient_user_ids: rest })
  refresh()

  return { id, message: cancel ? 'Reminder cancelled.' : 'You won’t be reminded.' }
}
