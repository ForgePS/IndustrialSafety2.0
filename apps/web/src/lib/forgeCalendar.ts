import { createServiceRoleClient } from '@repo/supabase/server'

import type { EffectivePermission } from '@/lib/forgeEffectiveAccess'
import { tenantPermissionOrNull } from '@/lib/forgeLotoServer'
import { getTenantScopeAssignments } from '@/lib/forgeScope'
import { getScopedTasks } from '@/lib/forgeTasks'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'
import type { EventTiming, Occurrence } from '@/lib/forgeCalendarRules'
import { dayOf, MAX_OCCURRENCES, occurrences } from '@/lib/forgeCalendarRules'

/**
 * Port slice 31a: server-side access to the company calendar. Everything goes through the service role with the
 * checks made here. An event at a location is seen by people whose calendar.view (or calendar.manage) reaches it and
 * changed by those whose calendar.manage does. An event with no location is the whole company's: everyone with the
 * calendar sees it, and company-wide managers change it, as they do the categories.
 */

const db = () => createServiceRoleClient() as any

type Access = { effective: EffectivePermission[] }

export type Grant = { locations: string[] | null }

export const CALENDAR_KEYS = { view: 'calendar.view', manage: 'calendar.manage' } as const

const grantOf = (access: Access, key: string) => access.effective.find(item => item.permissionKey === key && item.allowed) || null

/** What the person can do in the calendar, with the locations behind each grant (null = everywhere). */
export const calendarRights = async (organizationId: string, userId: string, access: Access) => {
  let assigned: string[] | undefined

  const locationsFor = async (grant: EffectivePermission | null): Promise<Grant | null> => {
    if (!grant) return null
    if (grant.scope === 'organization') return { locations: null }
    if (!assigned) assigned = ((await getTenantScopeAssignments({ organizationId, userId })).locationIds || []) as string[]

    return { locations: assigned }
  }

  const [view, manage] = await Promise.all([locationsFor(grantOf(access, CALENDAR_KEYS.view)), locationsFor(grantOf(access, CALENDAR_KEYS.manage))])


  // Managing a location includes seeing it.
  const seen: Grant | null =
    !view && !manage ? null : view?.locations === null || manage?.locations === null ? { locations: null } : { locations: [...new Set([...(view?.locations || []), ...(manage?.locations || [])])] }

  return { userId, organizationId, view: seen, manage }
}

export type CalendarRights = Awaited<ReturnType<typeof calendarRights>>

/** Whether a grant reaches a location. A null location (the whole company's) is reached only by a company-wide grant. */
export const covers = (grant: Grant | null, locationId: string | null | undefined) =>
  Boolean(grant) && (grant!.locations === null || (Boolean(locationId) && grant!.locations!.includes(locationId as string)))

export const companyWide = (grant: Grant | null) => Boolean(grant) && grant!.locations === null

/** Whether the person sees an event: the company's own events are everyone's. */
export const canSee = (rights: CalendarRights, locationId: string | null) => Boolean(rights.view) && (!locationId || covers(rights.view, locationId))

/** Whether the person changes an event at a location (or the company's own, with a null location). */
export const canManage = (rights: CalendarRights, locationId: string | null) => covers(rights.manage, locationId)

const tasksView = (access: Access) => grantOf(access, 'tasks.view')

/** The time zone the company's calendar is read in. */
export const companyTimeZone = async (organizationId: string) => {
  const { data } = await db().from('organizations').select('timezone').eq('id', organizationId).maybeSingle()

  return (data?.timezone as string) || 'America/Chicago'
}

/** For the calendar pages: the signed-in person with calendar.view, their rights and the company's time zone. Redirects without it. */
export const calendarPage = async () => {
  const context = await requireTenantPermission('calendar.view')
  const organizationId = context.activeOrganization.id as string
  const userId = context.user.id as string
  const [rights, timeZone] = await Promise.all([calendarRights(organizationId, userId, context.access), companyTimeZone(organizationId)])

  return {
    organizationId,
    userId,
    rights,
    timeZone,
    tasksPermission: tasksView(context.access),
    canCreateTask: Boolean(grantOf(context.access, 'tasks.create')),
    canCategories: companyWide(rights.manage)
  }
}

export type CalendarPage = Awaited<ReturnType<typeof calendarPage>>

/** The signed-in person and their calendar rights, for server actions; null without calendar.view. */
export const calendarSession = async () => {
  const context = await tenantPermissionOrNull('calendar.view')

  if (!context) return null
  const organizationId = context.activeOrganization.id as string
  const userId = context.user.id as string

  return {
    organizationId,
    userId,
    rights: await calendarRights(organizationId, userId, context.access),
    timeZone: await companyTimeZone(organizationId),
    canCreateTask: Boolean(grantOf(context.access, 'tasks.create')),
    tasksPermission: tasksView(context.access)
  }
}

export type CalendarSession = NonNullable<Awaited<ReturnType<typeof calendarSession>>>

// ---------------------------------------------------------------------------
// Categories and locations
// ---------------------------------------------------------------------------

export type Category = { id: string; name: string; color: string; sort_order: number }

/** The company's categories, making 1.0's starting eight the first time. */
export const listCategories = async (organizationId: string): Promise<Category[]> => {
  await db().rpc('forge_calendar_default_categories', { p_organization_id: organizationId })

  const { data } = await db()
    .from('forge_calendar_categories')
    .select('id, name, color, sort_order')
    .eq('organization_id', organizationId)
    .is('archived_at', null)
    .order('sort_order')
    .order('name')

  return (data || []) as Category[]
}

export type Place = { id: string; name: string }

/** The company's active locations a grant reaches, by name. */
export const locationsFor = async (organizationId: string, grant: Grant | null): Promise<Place[]> => {
  if (!grant) return []
  const { data } = await db().from('locations').select('id, name').eq('organization_id', organizationId).eq('is_active', true).order('name')

  return ((data || []) as Place[]).filter(place => covers(grant, place.id))
}

export const locationNames = async (organizationId: string) => {
  const { data } = await db().from('locations').select('id, name').eq('organization_id', organizationId)

  return new Map<string, string>(((data || []) as Place[]).map(row => [row.id, row.name]))
}

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------

export type CalendarEvent = EventTiming & {
  id: string
  organization_id: string
  location_id: string | null
  category_id: string | null
  task_id: string | null
  title: string
  description: string | null
  created_by: string | null
  created_at: string
  updated_at: string
}

const EVENT_COLUMNS = 'id, organization_id, location_id, category_id, task_id, title, description, starts_at, ends_at, all_day, repeat, repeat_until, repeat_count, created_by, created_at, updated_at'

/** One event the person can see, or null. */
export const loadEvent = async (organizationId: string, id: string, rights: CalendarRights): Promise<CalendarEvent | null> => {
  const { data } = await db().from('forge_calendar_events').select(EVENT_COLUMNS).eq('organization_id', organizationId).eq('id', id).is('archived_at', null).maybeSingle()

  return data && canSee(rights, data.location_id) ? (data as CalendarEvent) : null
}

export type Shown = Occurrence & { event: CalendarEvent }

/**
 * The occurrences in [from, to) of the events the person can see, optionally of one category or location (a location
 * filter keeps the company's own events too). One-off events are found by their times; repeating ones that started
 * before the range end and haven't stopped before it are expanded.
 */
export const eventsBetween = async ({
  organizationId,
  rights,
  from,
  to,
  timeZone,
  categoryId,
  locationId
}: {
  organizationId: string
  rights: CalendarRights
  from: Date
  to: Date
  timeZone: string
  categoryId?: string | null
  locationId?: string | null
}): Promise<Shown[]> => {
  const seen = rights.view

  if (!seen) return []
  const fromDay = dayOf(from, timeZone)

  const query = (repeating: boolean) => {
    let q = db().from('forge_calendar_events').select(EVENT_COLUMNS).eq('organization_id', organizationId).is('archived_at', null).lt('starts_at', to.toISOString())

    q = repeating ? q.neq('repeat', 'none').or(`repeat_until.is.null,repeat_until.gte.${fromDay}`) : q.eq('repeat', 'none').gte('ends_at', from.toISOString())
    if (categoryId) q = q.eq('category_id', categoryId)

    if (locationId) q = q.or(`location_id.is.null,location_id.eq.${locationId}`)
    else if (seen.locations !== null) {
      const places = seen.locations.filter(id => /^[0-9a-f-]{36}$/i.test(id))

      q = places.length ? q.or(`location_id.is.null,location_id.in.(${places.join(',')})`) : q.is('location_id', null)
    }

    return q.order('starts_at').limit(MAX_OCCURRENCES)
  }

  const [single, repeating] = await Promise.all([query(false), query(true)])
  const events = [...((single.data || []) as CalendarEvent[]), ...((repeating.data || []) as CalendarEvent[])].filter(event => canSee(rights, event.location_id))
  const shown: Shown[] = []

  for (const event of events) {
    for (const occurrence of occurrences(event, from, to, timeZone, MAX_OCCURRENCES - shown.length)) shown.push({ ...occurrence, event })
    if (shown.length >= MAX_OCCURRENCES) break
  }

  return shown.sort((a, b) => a.starts_at.localeCompare(b.starts_at) || a.event.title.localeCompare(b.event.title))
}

// ---------------------------------------------------------------------------
// Tasks due
// ---------------------------------------------------------------------------

export type DueTask = { id: string; task_number: string; title: string; status: string; due_at: string; location_id: string | null }

/** The tasks due in [from, to) that the person's Tasks permission shows them (none without tasks.view); cancelled ones are left out. */
export const tasksDue = async ({
  organizationId,
  userId,
  permission,
  from,
  to,
  locationId
}: {
  organizationId: string
  userId: string
  permission: EffectivePermission | null
  from: Date
  to: Date
  locationId?: string | null
}): Promise<DueTask[]> => {
  if (!permission) return []
  const tasks = (await getScopedTasks({ organizationId, userId, permission })) as any[]

  return tasks
    .filter(task => task.due_at && new Date(task.due_at) >= from && new Date(task.due_at) < to && task.status !== 'canceled')
    .filter(task => !locationId || task.location_id === locationId)
    .map(task => ({ id: task.id, task_number: task.task_number, title: task.title, status: task.status, due_at: task.due_at, location_id: task.location_id }))
}

/** A task the event links to, when the person's Tasks permission shows it them. */
export const linkedTask = async (organizationId: string, userId: string, permission: EffectivePermission | null, taskId: string | null) => {
  if (!taskId || !permission) return null
  const tasks = (await getScopedTasks({ organizationId, userId, permission, includeArchived: true })) as any[]
  const task = tasks.find(row => row.id === taskId)

  return task ? { id: task.id as string, task_number: task.task_number as string, title: task.title as string, status: task.status as string, archived: Boolean(task.archived_at) } : null
}

/** People's names by user id. */
export const userNames = async (ids: (string | null | undefined)[]) => {
  const unique = [...new Set(ids.filter(Boolean) as string[])]

  if (!unique.length) return new Map<string, string>()
  const { data } = await db().from('users').select('user_id, name, email').in('user_id', unique)

  return new Map<string, string>(((data || []) as any[]).map(row => [row.user_id, row.name || row.email || 'Unknown user']))
}
