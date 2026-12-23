import { createServiceRoleClient } from '@repo/supabase/server'

import { inChunks } from '@/lib/forgeFetchAll'
import type { Grant } from '@/lib/forgeSanitation'
import { inScope } from '@/lib/forgeSanitation'
import { queueSanitationNotice, recordNoticeFailure } from '@/lib/forgeSanitationNotify'
import { taskOverdue } from '@/lib/forgeSanitationRules'

/**
 * Port slice 30b: server-side reads for Sanitation cleaning (master schedule, cleaning tasks, verifications,
 * sanitation chemicals and compressed-air requests), the choices the forms offer, and the hourly run that makes due
 * cleaning tasks. Callers check rights; lists take the person's grant.
 */

const db = () => createServiceRoleClient() as any

// ---------------------------------------------------------------------------
// Sanitation chemicals
// ---------------------------------------------------------------------------

export type SanitationChemical = {
  id: string
  chemical_id: string
  purpose: string
  concentration: string | null
  application_method: string | null
  contact_time: string | null
  food_contact_approved: boolean
  restricted_area_ids: string[]
  notes: string | null
  archived_at: string | null
  product_name: string
  manufacturer: string | null
  chemical_number: string
  catalog_status: string
  ppe_required: string[] | null
}

export const listSanitationChemicals = async (organizationId: string, includeArchived = false) => {
  let query = db()
    .from('forge_sanitation_chemicals')
    .select('*, forge_chemicals!inner(product_name, manufacturer, chemical_number, status, ppe_required)')
    .eq('organization_id', organizationId)

  if (!includeArchived) query = query.is('archived_at', null)
  const { data } = await query.limit(1000)

  return ((data || []) as any[])
    .map(({ forge_chemicals: chemical, ...row }) => ({
      ...row,
      product_name: chemical.product_name,
      manufacturer: chemical.manufacturer,
      chemical_number: chemical.chemical_number,
      catalog_status: chemical.status,
      ppe_required: chemical.ppe_required
    }))
    .sort((a, b) => a.product_name.localeCompare(b.product_name)) as SanitationChemical[]
}

/** Chemical Safety chemicals that can be added: approved or restricted, not yet on the sanitation list. */
export const catalogChoices = async (organizationId: string) => {
  const [{ data }, current] = await Promise.all([
    db()
      .from('forge_chemicals')
      .select('id, product_name, manufacturer, chemical_number, status')
      .eq('organization_id', organizationId)
      .in('status', ['approved', 'restricted'])
      .order('product_name')
      .limit(2000),
    listSanitationChemicals(organizationId)
  ])

  const taken = new Set(current.map(row => row.chemical_id))

  return ((data || []) as any[]).filter(row => !taken.has(row.id)) as { id: string; product_name: string; manufacturer: string | null; chemical_number: string; status: string }[]
}

// ---------------------------------------------------------------------------
// Choices: people, equipment, LOTO procedures
// ---------------------------------------------------------------------------

export type Person = { id: string; name: string; location_id: string | null; auth_user_id: string | null }

export const personnelChoices = async (organizationId: string) => {
  const { data } = await db()
    .from('forge_personnel')
    .select('id, first_name, last_name, preferred_name, location_id, auth_user_id')
    .eq('organization_id', organizationId)
    .is('archived_at', null)
    .order('last_name')
    .limit(5000)

  return ((data || []) as any[]).map(row => ({
    id: row.id,
    name: `${row.preferred_name || row.first_name || ''} ${row.last_name || ''}`.trim() || 'Unnamed',
    location_id: row.location_id,
    auth_user_id: row.auth_user_id
  })) as Person[]
}

export const assetChoices = async (organizationId: string) => {
  const { data } = await db()
    .from('forge_assets')
    .select('id, asset_number, name, location_id')
    .eq('organization_id', organizationId)
    .is('retired_at', null)
    .order('name')
    .limit(5000)

  return ((data || []) as any[]).map(row => ({ id: row.id, name: `${row.asset_number ? row.asset_number + ' ' : ''}${row.name}`, location_id: row.location_id })) as {
    id: string
    name: string
    location_id: string | null
  }[]
}

export const lotoChoices = async (organizationId: string) => {
  const { data } = await db()
    .from('forge_loto_procedures')
    .select('id, procedure_number, title, status')
    .eq('organization_id', organizationId)
    .is('retired_at', null)
    .order('procedure_number')
    .limit(5000)

  return ((data || []) as any[]).map(row => ({ id: row.id, name: `${row.procedure_number} ${row.title}` })) as { id: string; name: string }[]
}

/** Names for a few records by id, for detail pages. */
export const namesFor = async (table: 'forge_assets' | 'forge_loto_procedures' | 'forge_personnel', organizationId: string, ids: (string | null | undefined)[]) => {
  const unique = [...new Set(ids.filter(Boolean) as string[])]
  const out = new Map<string, string>()
  const columns = { forge_assets: 'id, asset_number, name', forge_loto_procedures: 'id, procedure_number, title', forge_personnel: 'id, first_name, last_name, preferred_name' }[table]

  for (const chunk of inChunks(unique)) {
    const { data } = await db().from(table).select(columns).eq('organization_id', organizationId).in('id', chunk)

    for (const row of (data || []) as any[])
      out.set(
        row.id,
        table === 'forge_assets'
          ? `${row.asset_number ? row.asset_number + ' ' : ''}${row.name}`
          : table === 'forge_loto_procedures'
            ? `${row.procedure_number} ${row.title}`
            : `${row.preferred_name || row.first_name || ''} ${row.last_name || ''}`.trim()
      )
  }

  return out
}

/** The person record linked to a signed-in user, if any. */
export const personnelForUser = async (organizationId: string, userId: string) => {
  const { data } = await db().from('forge_personnel').select('id').eq('organization_id', organizationId).eq('auth_user_id', userId).is('archived_at', null).limit(1).maybeSingle()

  return (data?.id as string) || null
}

// ---------------------------------------------------------------------------
// Master schedule
// ---------------------------------------------------------------------------

export type Schedule = {
  id: string
  location_id: string
  zone_id: string | null
  area_id: string | null
  asset_id: string | null
  loto_procedure_id: string | null
  title: string
  procedure: string | null
  frequency: string
  cleaning_method: string | null
  assigned_personnel_id: string | null
  estimated_minutes: number | null
  requires_shutdown: boolean
  requires_loto: boolean
  confined_space: boolean
  ppe: string[]
  chemical_ids: string[]
  tools: string[]
  food_contact: boolean
  allergen_concern: boolean
  dust_hazard: boolean
  verification_required: boolean
  verification_method: string
  next_due_at: string
  last_completed_at: string | null
  status: 'active' | 'paused'
  revision: number
  archived_at: string | null
}

export const listSchedules = async (organizationId: string, grant: Grant | null) => {
  if (!grant) return []

  const { data } = await inScope(db().from('forge_sanitation_schedules').select('*').eq('organization_id', organizationId).is('archived_at', null), grant)
    .order('next_due_at')
    .limit(2000)

  return (data || []) as Schedule[]
}

export const loadSchedule = async (organizationId: string, id: string) => {
  const { data } = await db().from('forge_sanitation_schedules').select('*').eq('organization_id', organizationId).eq('id', id).maybeSingle()

  return (data as Schedule) || null
}

// ---------------------------------------------------------------------------
// Cleaning tasks and verifications
// ---------------------------------------------------------------------------

export type CleaningTask = {
  id: string
  task_number: string
  schedule_id: string | null
  location_id: string
  zone_id: string | null
  area_id: string | null
  asset_id: string | null
  loto_procedure_id: string | null
  title: string
  procedure: string | null
  due_at: string
  assigned_personnel_id: string | null
  status: string
  requires_loto: boolean
  loto_confirmed_at: string | null
  food_contact: boolean
  verification_required: boolean
  verification_method: string
  started_at: string | null
  started_by: string | null
  completed_at: string | null
  completed_by: string | null
  chemicals_used: { id: string; name: string | null; concentration: string | null }[]
  before_photos: string[]
  after_photos: string[]
  issues_found: string | null
  notes: string | null
  signature: { kind: string; name: string; value: string | null; signed_at: string } | null
  reclean_count: number
  cancel_reason: string | null
  created_at: string
}

export const TASK_FILTERS = {
  open: { label: 'Open', statuses: ['scheduled', 'in_progress', 'reclean_required', 'awaiting_verification'] },
  overdue: { label: 'Overdue', statuses: ['scheduled', 'in_progress', 'reclean_required'] },
  to_do: { label: 'To clean', statuses: ['scheduled', 'in_progress', 'reclean_required'] },
  awaiting_verification: { label: 'Awaiting verification', statuses: ['awaiting_verification'] },
  done: { label: 'Verified and closed', statuses: ['verified', 'closed'] },
  cancelled: { label: 'Cancelled', statuses: ['cancelled'] },
  all: { label: 'All', statuses: null }
} as const

export type TaskFilter = keyof typeof TASK_FILTERS

export const listTasks = async ({
  organizationId,
  grant,
  filter = 'open',
  personnelId,
  scheduleId,
  limit = 500,
  now = new Date()
}: {
  organizationId: string
  grant: Grant | null
  filter?: TaskFilter
  personnelId?: string | null
  scheduleId?: string | null
  limit?: number
  now?: Date
}) => {
  if (!grant) return []
  let query = inScope(db().from('forge_sanitation_tasks').select('*').eq('organization_id', organizationId), grant)
  const statuses = TASK_FILTERS[filter].statuses

  if (statuses) query = query.in('status', statuses as unknown as string[])
  if (filter === 'overdue') query = query.lt('due_at', now.toISOString())
  if (personnelId) query = query.eq('assigned_personnel_id', personnelId)
  if (scheduleId) query = query.eq('schedule_id', scheduleId)
  const { data } = await query.order('due_at', { ascending: !['done', 'cancelled', 'all'].includes(filter) }).limit(limit)

  return (data || []) as CleaningTask[]
}

export const loadTask = async (organizationId: string, id: string) => {
  const { data } = await db().from('forge_sanitation_tasks').select('*').eq('organization_id', organizationId).eq('id', id).maybeSingle()

  return (data as CleaningTask) || null
}

export type Verification = {
  id: string
  task_id: string
  method: string
  result: 'pass' | 'fail'
  atp_rlu: number | null
  notes: string | null
  photos: string[]
  signature: { kind: string; name: string; value: string | null; signed_at: string }
  finding_id: string | null
  verified_by: string | null
  verified_at: string
}

export const verificationsFor = async (taskId: string) => {
  const { data } = await db().from('forge_sanitation_verifications').select('*').eq('task_id', taskId).order('verified_at', { ascending: false })

  return (data || []) as Verification[]
}

// ---------------------------------------------------------------------------
// Compressed-air requests
// ---------------------------------------------------------------------------

export type AirRequest = {
  id: string
  request_number: string
  location_id: string
  area_id: string | null
  area_description: string
  reason: string | null
  planned_at: string | null
  equipment_status_confirmed: boolean
  ignition_sources_addressed: boolean
  other_ignition_controlled: boolean
  ppe_confirmed: boolean
  area_barricaded: boolean
  dust_collection_reviewed: boolean
  status: string
  requested_by: string | null
  decided_by: string | null
  decided_at: string | null
  decision_note: string | null
  completed_by: string | null
  completed_at: string | null
  completion_note: string | null
  verified_by: string | null
  verified_at: string | null
  created_at: string
}

export const listAirRequests = async (organizationId: string, grant: Grant | null, statuses: string[] | null, limit = 500) => {
  if (!grant) return []
  let query = inScope(db().from('forge_sanitation_air_requests').select('*').eq('organization_id', organizationId), grant)

  if (statuses) query = query.in('status', statuses)
  const { data } = await query.order('created_at', { ascending: false }).limit(limit)

  return (data || []) as AirRequest[]
}

export const loadAirRequest = async (organizationId: string, id: string) => {
  const { data } = await db().from('forge_sanitation_air_requests').select('*').eq('organization_id', organizationId).eq('id', id).maybeSingle()

  return (data as AirRequest) || null
}

// ---------------------------------------------------------------------------
// Overview figures
// ---------------------------------------------------------------------------

export const cleaningOverview = async (organizationId: string, grant: Grant | null, now = new Date()) => {
  const [open, pendingAir] = await Promise.all([
    listTasks({ organizationId, grant, filter: 'open', limit: 5000, now }),
    listAirRequests(organizationId, grant, ['requested', 'approved', 'completed'], 500)
  ])

  return {
    overdue: open.filter(task => taskOverdue(task, now)),
    awaitingVerification: open.filter(task => task.status === 'awaiting_verification'),
    reclean: open.filter(task => task.status === 'reclean_required'),
    dueToday: open.filter(task => task.status === 'scheduled' && new Date(task.due_at).getTime() - now.getTime() < 86400000 && !taskOverdue(task, now)),
    pendingAir
  }
}

// ---------------------------------------------------------------------------
// Generating due tasks
// ---------------------------------------------------------------------------

type Generated = { id: string; task_number: string; organization_id: string; location_id: string; assigned_personnel_id: string | null; title: string; due_at: string }

/** Tells each assigned person (with a sign-in) about their new cleaning tasks. Never throws; returns how many failed. */
export const noticeNewTasks = async (tasks: Generated[], actorUserId: string | null) => {
  const people = [...new Set(tasks.map(task => task.assigned_personnel_id).filter(Boolean) as string[])]
  let failures = 0

  if (!people.length) return failures
  const unread = new Map<string, string>()
  const users = new Map<string, string>()

  for (const chunk of inChunks(people)) {
    const { data, error } = await db().from('forge_personnel').select('id, auth_user_id').in('id', chunk).not('auth_user_id', 'is', null)

    if (error) for (const id of chunk) unread.set(id, 'Unable to load the assigned person: ' + error.message)
    for (const row of (data || []) as any[]) users.set(row.id, row.auth_user_id)
  }

  for (const task of tasks) {
    const userId = task.assigned_personnel_id ? users.get(task.assigned_personnel_id) : null
    const resource = { type: 'sanitation_task', id: task.id }
    const problem = task.assigned_personnel_id ? unread.get(task.assigned_personnel_id) : undefined

    if (problem) {
      failures += 1
      await recordNoticeFailure({ organizationId: task.organization_id, eventType: 'task_assigned', resource, actorUserId, reason: problem })
    }

    if (!userId || userId === actorUserId) continue

    const sent = await queueSanitationNotice({
      organizationId: task.organization_id,
      eventType: 'task_assigned',
      resource,
      notice: { title: `Cleaning task ${task.task_number}`, body: `${task.title} is due. Open the task to start it.`, link: `/sanitation/tasks/${task.id}` },
      recipients: [userId],
      actorUserId
    })

    if (!sent.ok) failures += 1
  }

  return failures
}

/** The hourly run: due cleaning tasks for every company. */
export const runSanitationCron = async (now = new Date()) => {
  const { data, error } = await db().rpc('forge_sanitation_generate_due', {
    p_organization_id: null,
    p_actor_user_id: null,
    p_location_ids: null,
    p_now: now.toISOString()
  })

  if (error) return { generated: 0, error: error.message }
  const tasks = (data || []) as Generated[]

  const failures = await noticeNewTasks(tasks, null)

  return { generated: tasks.length, ...(failures ? { failures } : {}) }
}
