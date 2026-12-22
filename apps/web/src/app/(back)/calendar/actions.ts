'use server'

import { revalidatePath } from 'next/cache'
import { createServiceRoleClient } from '@repo/supabase/server'

import { createTask } from '@/app/(back)/tasks/actions'
import { writeForgeAudit } from '@/lib/forgeAudit'
import { calendarSession, canManage, companyWide, loadEvent } from '@/lib/forgeCalendar'
import type { CalendarSession } from '@/lib/forgeCalendar'
import type { CategoryValues, EventValues } from '@/lib/forgeCalendarRules'
import { categoryData, eventData, isUuid, reminderOffsets } from '@/lib/forgeCalendarRules'
import { addEventReminders, retimeEventReminders } from '@/lib/forgeCalendarReminders'

/**
 * Port slice 31a: calendar actions. Each finds the signed-in person's rights again and checks them against the event's
 * location (the old one and the new one when it moves), whatever the page showed. An event with no location is the
 * whole company's, so only company-wide calendar managers change it, and they alone change the categories.
 */

type Result = { error?: string; message?: string; id?: string }

const db = () => createServiceRoleClient() as any
const NO_RIGHT = 'You do not have permission to do that here.'
const NOT_FOUND = "That event wasn't found, or you can't change it."
const refresh = () => revalidatePath('/calendar', 'layout')

const audit = (who: CalendarSession, action: string, entityType: string, entityId: string, afterValue: Record<string, unknown> | null) =>
  writeForgeAudit({ actorUserId: who.userId, organizationId: who.organizationId, action, entityType, entityId, afterValue })

/** A database refusal in words for people. */
const friendly = (error: { message?: string; code?: string } | null, fallback: string) => {
  const message = error?.message || ''

  if (error?.code === '23505') return 'A category with that name already exists.'
  if (/this company's|stays with its company/.test(message)) return message

  return fallback
}

/**
 * Adds or changes an event. A new event gets reminders for the person adding it at the minutes chosen (1.0 added one
 * 15 minutes before unless told otherwise); changing an event's times moves the reminders before it (31b).
 */
export const saveEvent = async (id: string | null, values: EventValues, reminderMinutes: number[] = []): Promise<Result> => {
  const who = await calendarSession()

  if (!who || !who.rights.manage) return { error: NO_RIGHT }
  if (id && !isUuid(id)) return { error: NOT_FOUND }
  const checked = eventData(values, who.timeZone)

  if (checked.error) return { error: checked.error }
  const offsets = reminderOffsets(id ? [] : reminderMinutes)

  if (offsets.error) return { error: offsets.error }
  const data = checked.data!

  if (!canManage(who.rights, data.location_id)) {
    return { error: data.location_id ? 'You can add events only at the locations you manage the calendar for.' : 'Only company-wide calendar managers add events for the whole company. Choose a location.' }
  }

  if (id) {
    const existing = await loadEvent(who.organizationId, id, who.rights)

    if (!existing || !canManage(who.rights, existing.location_id)) return { error: NOT_FOUND }

    const { error } = await db()
      .from('forge_calendar_events')
      .update({ ...data, updated_by: who.userId })
      .eq('organization_id', who.organizationId)
      .eq('id', id)
      .is('archived_at', null)

    if (error) return { error: friendly(error, 'Unable to save the event.') }
    await retimeEventReminders({ organizationId: who.organizationId, event: { ...data, id }, timeZone: who.timeZone, userId: who.userId })
    await audit(who, 'calendar_event.updated', 'forge_calendar_events', id, data)
    refresh()

    return { id, message: 'Event saved.' }
  }

  const { data: row, error } = await db()
    .from('forge_calendar_events')
    .insert({ ...data, organization_id: who.organizationId, created_by: who.userId, updated_by: who.userId })
    .select('id')
    .single()

  if (error || !row) return { error: friendly(error, 'Unable to add the event.') }
  const reminders = await addEventReminders({ organizationId: who.organizationId, event: { ...data, id: row.id }, offsets: offsets.data!, channel: 'in_app', userId: who.userId, timeZone: who.timeZone })

  await audit(who, 'calendar_event.added', 'forge_calendar_events', row.id, { ...data, reminder_minutes: offsets.data })
  refresh()

  return { id: row.id, message: reminders.error ? 'Event added, but its reminders could not be set.' : 'Event added.' }
}

/** Cancels an event, every occurrence of it (1.0 archived the event the same way). */
export const cancelEvent = async (id: string): Promise<Result> => {
  const who = await calendarSession()

  if (!who || !isUuid(id)) return { error: NOT_FOUND }
  const existing = await loadEvent(who.organizationId, id, who.rights)

  if (!existing || !canManage(who.rights, existing.location_id)) return { error: NOT_FOUND }

  const { error } = await db()
    .from('forge_calendar_events')
    .update({ archived_at: new Date().toISOString(), archived_by: who.userId, updated_by: who.userId })
    .eq('organization_id', who.organizationId)
    .eq('id', id)
    .is('archived_at', null)

  if (error) return { error: 'Unable to cancel the event.' }
  await audit(who, 'calendar_event.cancelled', 'forge_calendar_events', id, { title: existing.title })
  refresh()

  return { id, message: 'Event cancelled.' }
}

/**
 * Makes a task for an event through the Tasks module (its form, permissions and numbering), due when the event starts
 * and at its location, and links it. As in 1.0, an event already linked keeps its task.
 */
export const createTaskForEvent = async (id: string): Promise<Result> => {
  const who = await calendarSession()

  if (!who || !isUuid(id)) return { error: NOT_FOUND }
  const existing = await loadEvent(who.organizationId, id, who.rights)

  if (!existing || !canManage(who.rights, existing.location_id)) return { error: NOT_FOUND }
  if (existing.task_id) return { error: 'This event already has a task.' }
  if (!who.canCreateTask) return { error: 'You do not have permission to create tasks.' }

  const created = await createTask({
    title: existing.title.slice(0, 500),
    description: existing.description,
    location_id: existing.location_id,
    due_at: existing.starts_at,
    priority: 'normal',
    status: 'open'
  })

  if ('error' in created && created.error) return { error: created.error }
  const taskId = (created as { id: string }).id

  await db()
    .from('forge_tasks')
    .update({ source_type: 'calendar_event', source_id: existing.id, source_reference: existing.title.slice(0, 200) })
    .eq('organization_id', who.organizationId)
    .eq('id', taskId)

  const { error } = await db()
    .from('forge_calendar_events')
    .update({ task_id: taskId, updated_by: who.userId })
    .eq('organization_id', who.organizationId)
    .eq('id', id)
    .is('task_id', null)

  if (error) return { error: 'The task was made, but it could not be linked to the event.' }
  await audit(who, 'calendar_event.task_created', 'forge_calendar_events', id, { task_id: taskId })
  refresh()
  revalidatePath('/tasks')

  return { id: taskId, message: 'Task created for the event.' }
}

export const saveCategory = async (id: string | null, values: CategoryValues): Promise<Result> => {
  const who = await calendarSession()

  if (!who || !companyWide(who.rights.manage)) return { error: 'Only company-wide calendar managers change the categories.' }
  if (id && !isUuid(id)) return { error: 'That category was not found.' }
  const checked = categoryData(values)

  if (checked.error) return { error: checked.error }

  if (id) {
    const { data, error } = await db()
      .from('forge_calendar_categories')
      .update(checked.data)
      .eq('organization_id', who.organizationId)
      .eq('id', id)
      .is('archived_at', null)
      .select('id')

    if (error) return { error: friendly(error, 'Unable to save the category.') }
    if (!data?.length) return { error: 'That category was not found.' }
    await audit(who, 'calendar_category.updated', 'forge_calendar_categories', id, checked.data)
    refresh()

    return { id, message: 'Category saved.' }
  }

  const { data, error } = await db()
    .from('forge_calendar_categories')
    .insert({ ...checked.data, organization_id: who.organizationId, created_by: who.userId })
    .select('id')
    .single()

  if (error || !data) return { error: friendly(error, 'Unable to add the category.') }
  await audit(who, 'calendar_category.added', 'forge_calendar_categories', data.id, checked.data)
  refresh()

  return { id: data.id, message: 'Category added.' }
}

/** Archives a category; its events keep going without one (as in 1.0). */
export const archiveCategory = async (id: string): Promise<Result> => {
  const who = await calendarSession()

  if (!who || !companyWide(who.rights.manage)) return { error: 'Only company-wide calendar managers change the categories.' }
  if (!isUuid(id)) return { error: 'That category was not found.' }

  const { data, error } = await db()
    .from('forge_calendar_categories')
    .update({ archived_at: new Date().toISOString(), archived_by: who.userId })
    .eq('organization_id', who.organizationId)
    .eq('id', id)
    .is('archived_at', null)
    .select('id, name')

  if (error) return { error: 'Unable to archive the category.' }
  if (!data?.length) return { error: 'That category was not found.' }
  await audit(who, 'calendar_category.archived', 'forge_calendar_categories', id, { name: data[0].name })
  refresh()

  return { id, message: 'Category archived. Its events keep going without a category.' }
}

