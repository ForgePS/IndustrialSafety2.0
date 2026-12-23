// eslint-disable-next-line import/named
import { cache } from 'react'

import { cookies } from 'next/headers'
import { redirect } from 'next/navigation'
import { createServiceRoleClient } from '@repo/supabase/server'

import { pendingAcknowledgments } from '@/lib/forgeDocumentAccess'
import { alertsAwaitingMe } from '@/lib/forgeEmergency'
import type { EffectivePermission } from '@/lib/forgeEffectiveAccess'
import { getEffectiveTenantAccess } from '@/lib/forgeEffectiveAccess'
import { getEffectiveExperience } from '@/lib/forgeExperience'
import {
  dueDay,
  FIELD_ACCESS,
  FIELD_LOCATION_COOKIE,
  fieldActionPath,
  fieldInspectionPath,
  inspectionInScope,
  OPEN_ACTION_STATUSES,
  OPEN_INSPECTION_STATUSES,
  OPEN_JSA_EXECUTION_STATUSES,
  OPEN_TASK_STATUSES,
  OPEN_TRAINING_STATUSES,
  pickFieldLocation,
  type FieldAccessView,
  type WorkItem
} from '@/lib/forgeFieldRules'
import { fieldFormPath, fieldSubmissionPath, fieldTrainingPath } from '@/lib/forgeFieldFormsRules'
import { listMyFormAssignments } from '@/lib/forgeFormAssignments'
import { unreadCount } from '@/lib/forgeNotifications'
import { getTenantScopeAssignments } from '@/lib/forgeScope'
import { getTenantContext } from '@/lib/forgeTenantContext'
import { getMyTraining } from '@/lib/forgeTraining'
import { trainingTodayIso } from '@/lib/forgeTrainingLms'

/**
 * Field slice F1: who is using the Field app and what it may show them. Every screen is a view over a module, so this
 * only gathers what the frame needs: the company, the person's permissions, which modules' menu entries they can see,
 * their locations and the chosen one. Each linked page still checks its own permission.
 */

type Access = { effective: EffectivePermission[] }

const db = () => createServiceRoleClient() as any

const grantOf = (access: Access, key: string) => access.effective.find(item => item.permissionKey === key && item.allowed) || null

export const hasFieldAccess = (access: Access) => Boolean(grantOf(access, FIELD_ACCESS))

/** Locations the person can pick: the ones they're placed at, or every active location when they have none. */
const fieldLocations = async (organizationId: string, userId: string) => {
  const [{ locationIds }, { data }] = await Promise.all([
    getTenantScopeAssignments({ organizationId, userId }),
    db().from('locations').select('id, name').eq('organization_id', organizationId).eq('is_active', true).order('name')
  ])

  const all = (data || []) as Array<{ id: string; name: string }>
  const placed = all.filter(location => (locationIds as string[]).includes(location.id))

  return placed.length ? placed : all
}

/** Once per request: the layout and the page both ask. */
export const fieldSession = cache(async () => {
  const context = await getTenantContext()

  if (!context.user || !context.activeOrganization) return null

  const organizationId = context.activeOrganization.id
  const userId = context.user.id as string
  const access = await getEffectiveTenantAccess({ organizationId, userId })

  if (!hasFieldAccess(access)) return { allowed: false as const, organizationId, userId }

  const [menu, locations, cookieStore] = await Promise.all([getEffectiveExperience({ organizationId, userId, types: ['menu'] }), fieldLocations(organizationId, userId), cookies()])

  const view: FieldAccessView = {
    moduleRoutes: new Set(menu.filter(item => item.routeLive && !item.hidden && item.route).map(item => item.route as string)),
    permissions: new Set(access.effective.filter(item => item.allowed).map(item => item.permissionKey))
  }

  return {
    allowed: true as const,
    organizationId,
    userId,
    user: context.user,
    organizationName: context.activeOrganization.name as string,
    organizations: context.organizations,
    access,
    view,
    locations,
    locationId: pickFieldLocation(cookieStore.get(FIELD_LOCATION_COOKIE)?.value, locations),
    todayIso: trainingTodayIso()
  }
})

export type FieldSession = Extract<NonNullable<Awaited<ReturnType<typeof fieldSession>>>, { allowed: true }>

/** For Field pages: the session, or sign-in / the full site when the person can't use the Field app. */
export const fieldPage = async (): Promise<FieldSession> => {
  const session = await fieldSession()

  if (!session) redirect('/auth/login')
  if (!session.allowed) redirect('/dashboard')

  return session
}

/** For the full site: whether to offer the Field app to this person. */
export const canUseFieldApp = async (organizationId: string, userId: string, access?: Access) =>
  hasFieldAccess(access || (await getEffectiveTenantAccess({ organizationId, userId })))

const quietly = async <T>(label: string, load: () => Promise<T>): Promise<T | null> => {
  try {
    return await load()
  } catch (error) {
    console.error(`[field] ${label} could not be loaded`, error)

    return null
  }
}

const locationName = (row: any) => row?.locations?.name || null

/**
 * The person's own open work across modules: what's assigned to them, waiting on them, or theirs to finish.
 * A source the person can't see (no view permission, or module off) is left out; a source that fails is logged and
 * left out, and listed in `failed` so the page can say so.
 */
export const loadMyWork = cache(async (session: FieldSession) => {
  const { organizationId, userId, access, view } = session
  const has = (route: string) => view.moduleRoutes.has(route)
  const failed: string[] = []

  const run = async (label: string, enabled: boolean, load: () => Promise<WorkItem[]>) => {
    if (!enabled) return []
    const items = await quietly(label, load)

    if (items === null) failed.push(label)

    return items || []
  }

  const tasks = run('tasks', has('/tasks') && Boolean(grantOf(access, 'tasks.view')), async () => {
    const { data, error } = await db()
      .from('forge_tasks')
      .select('id, task_number, title, status, due_at, location_id, locations(name)')
      .eq('organization_id', organizationId)
      .eq('assigned_user_id', userId)
      .is('archived_at', null)
      .in('status', OPEN_TASK_STATUSES)
      .order('due_at', { ascending: true, nullsFirst: false })
      .limit(200)

    if (error) throw new Error(error.message)

    return (data || []).map(
      (row: any): WorkItem => ({
        kind: 'task',
        id: row.id,
        title: row.title || row.task_number || 'Task',
        detail: [row.task_number, row.status === 'blocked' ? 'Blocked' : null].filter(Boolean).join(' · ') || null,
        due: dueDay(row.due_at),
        href: `/tasks/${row.id}`,
        locationId: row.location_id || null,
        locationName: locationName(row)
      })
    )
  })

  const actions = run('corrective actions', has('/corrective-actions') && Boolean(grantOf(access, 'corrective_actions.view')), async () => {
    const { data, error } = await db()
      .from('forge_corrective_actions')
      .select('id, action_number, title, status, severity, due_at, location_id, locations(name)')
      .eq('organization_id', organizationId)
      .eq('assigned_user_id', userId)
      .is('archived_at', null)
      .in('status', OPEN_ACTION_STATUSES)
      .order('due_at', { ascending: true, nullsFirst: false })
      .limit(200)

    if (error) throw new Error(error.message)

    return (data || []).map(
      (row: any): WorkItem => ({
        kind: 'corrective_action',
        id: row.id,
        title: row.title || row.action_number || 'Corrective action',
        detail: [row.action_number, row.severity ? `${String(row.severity).replace(/_/g, ' ')} severity` : null].filter(Boolean).join(' · ') || null,
        due: dueDay(row.due_at),
        href: fieldActionPath(row.id),
        locationId: row.location_id || null,
        locationName: locationName(row)
      })
    )
  })

  const inspectionGrant = grantOf(access, 'inspections.view')

  const inspections = run('inspections', has('/inspections') && Boolean(inspectionGrant), async () => {
    const [{ data, error }, assignments] = await Promise.all([
      db()
        .from('forge_inspections')
        .select('id, inspection_number, template_name_snapshot, status, inspection_date, location_id, division_id, inspector_user_id, assigned_to_user_id, locations(name)')
        .eq('organization_id', organizationId)
        .or(`assigned_to_user_id.eq.${userId},inspector_user_id.eq.${userId}`)
        .in('status', OPEN_INSPECTION_STATUSES)
        .order('inspection_date', { ascending: true })
        .limit(200),
      ['location', 'division'].includes(String(inspectionGrant?.scope)) ? getTenantScopeAssignments({ organizationId, userId }) : Promise.resolve({ locationIds: [], divisionIds: [] })
    ])

    if (error) throw new Error(error.message)

    const who = { userId, locationIds: (assignments.locationIds || []) as string[], divisionIds: (assignments.divisionIds || []) as string[] }

    return (data || [])
      .filter((row: any) => inspectionInScope(row, inspectionGrant?.scope || null, who))
      .map(
        (row: any): WorkItem => ({
          kind: 'inspection',
          id: row.id,
          title: row.template_name_snapshot || 'Inspection',
          detail: [row.inspection_number, row.status === 'returned' ? 'Returned for changes' : row.status === 'in_progress' ? 'In progress' : null].filter(Boolean).join(' · ') || null,
          due: dueDay(row.inspection_date),
          href: fieldInspectionPath(row.id),
          locationId: row.location_id || null,
          locationName: locationName(row)
        })
      )
  })

  const training = run('training', has('/my-training'), async () => {
    const mine = await getMyTraining({ organizationId, userId })

    return (mine.assignments as any[])
      .filter(row => OPEN_TRAINING_STATUSES.includes(row.status))
      .map(
        (row): WorkItem => ({
          kind: 'training',
          id: row.id,
          title: row.forge_training_courses?.title || 'Training',
          detail: row.forge_training_courses?.course_code || null,
          due: dueDay(row.due_date),
          href: fieldTrainingPath(row.id),
          locationId: null,
          locationName: null
        })
      )
  })

  const forms = run('forms', has('/forms') && Boolean(grantOf(access, 'forms.submit')), async () => {
    const mine = await listMyFormAssignments({ organizationId, userId })

    return mine.open
      .filter(item => item.templatePublished && item.templateStatus === 'active')
      .map(
        (item): WorkItem => ({
          kind: 'form',
          id: item.id,
          title: item.templateTitle,
          detail: item.draftSubmissionId ? 'Draft started' : item.note,
          due: dueDay(item.dueDate),
          href: item.draftSubmissionId ? fieldSubmissionPath(item.draftSubmissionId) : fieldFormPath(item.templateId, item.id),
          locationId: null,
          locationName: null
        })
      )
  })

  const jsas = run('JSA sign-offs', has('/jsas'), async () => {
    const { data, error } = await db()
      .from('forge_jsa_execution_participants')
      .select('id, execution_id, forge_jsa_executions!inner(id, jsa_id, execution_number, status, started_at, location_id, locations(name), forge_jsas(title, jsa_number))')
      .eq('organization_id', organizationId)
      .eq('user_id', userId)
      .eq('requires_acknowledgement', true)
      .is('acknowledged_at', null)
      .in('forge_jsa_executions.status', OPEN_JSA_EXECUTION_STATUSES)
      .limit(100)

    if (error) throw new Error(error.message)

    return (data || []).map((row: any): WorkItem => {
      const execution = row.forge_jsa_executions

      return {
        kind: 'jsa',
        id: row.id,
        title: execution?.forge_jsas?.title || 'JSA',
        detail: [execution?.execution_number, 'Your sign-off is needed'].filter(Boolean).join(' · '),
        due: dueDay(execution?.started_at),
        href: `/field/jsa/${execution?.id}`,
        locationId: execution?.location_id || null,
        locationName: execution?.locations?.name || null
      }
    })
  })

  const documents = run('documents to read', has('/documents') && Boolean(grantOf(access, 'documents.view')), async () =>
    (await pendingAcknowledgments(organizationId, userId)).map(
      (doc: any): WorkItem => ({
        kind: 'document',
        id: doc.id,
        title: doc.name || 'Document',
        detail: doc.document_number || null,
        due: null,
        href: `/documents/${doc.id}`,
        locationId: doc.location_id || null,
        locationName: null
      })
    )
  )

  const items = (await Promise.all([tasks, actions, inspections, training, forms, jsas, documents])).flat()

  return { items, failed }
})

/** The header bell and Home's alert strip. */
export const loadFieldAlerts = cache(async (session: FieldSession) => {
  const [unread, emergencies] = await Promise.all([
    quietly('notifications', () => unreadCount(session.userId)),

    // Anyone an alert was sent to may open it, whatever their permissions (slice 14).
    quietly('emergency alerts', () => alertsAwaitingMe(session.organizationId, session.userId))
  ])

  return { unread: unread || 0, emergencies: (emergencies || []) as Array<{ id: string; alert_number: string; headline: string; severity: string; is_drill: boolean }> }
})

/**
 * Field slice F2: the Field session for a scan page, when the scanner is a signed-in member of the QR's company who
 * may use the Field app and has that company active. Null otherwise (employees by number, anonymous visitors,
 * people signed in to another company), who keep the plain scan pages.
 */
export const fieldSessionForScan = async (qrOrganizationId: string, viewerKind: string) => {
  if (viewerKind !== 'user') return null

  const session = await fieldSession()

  return session?.allowed && session.organizationId === qrOrganizationId ? session : null
}
