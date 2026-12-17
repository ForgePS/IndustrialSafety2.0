import { createServiceRoleClient } from '@repo/supabase/server'

import { writeForgeAudit } from '@/lib/forgeAudit'
import { fetchAllRows, inChunks } from '@/lib/forgeFetchAll'
import { selectAll, selectAllPages } from '@/lib/forgeInChunks'
import { tenantPermissionOrNull } from '@/lib/forgeLotoServer'
import type { Grant } from '@/lib/forgeManufacturingAccess'
import { companyWide, inScope, MFG_KEYS, mfgRights, NO_ROWS, viewGrant } from '@/lib/forgeManufacturingAccess'
import type { MfgSettings, StartupResult } from '@/lib/forgeManufacturingRules'
import { DEFAULT_MFG_SETTINGS, isUuid } from '@/lib/forgeManufacturingRules'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

/**
 * Port slice 25: server-side loads and writes for Manufacturing Safety. Everything goes through the service role with
 * the checks made by the callers (forgeManufacturingAccess rights against the record's location). Every write goes
 * through the database workflow functions (rpc forge_mfg_*), whose errors are plain language; audit rows go through
 * writeForgeAudit.
 */

const db = () => createServiceRoleClient() as any

const num = (value: unknown) => (value === null || value === undefined ? null : Number(value))

// ---------------------------------------------------------------------------
// Session
// ---------------------------------------------------------------------------

/** The signed-in person and their manufacturing rights, for server actions and route handlers, or null without any. */
export const mfgSession = async () => {
  for (const key of Object.values(MFG_KEYS)) {
    const context = await tenantPermissionOrNull(key)

    if (!context) continue
    const organizationId = context.activeOrganization.id as string
    const userId = context.user.id as string

    return { organizationId, userId, organizationName: context.activeOrganization.name as string, rights: await mfgRights(organizationId, userId, context.access) }
  }

  return null
}

export type MfgSession = NonNullable<Awaited<ReturnType<typeof mfgSession>>>

/**
 * For the manufacturing pages: the signed-in person (manufacturing.view, which every role with a manufacturing
 * permission has), their rights per location, the widest grant for lists and whether they may make QR codes.
 * Redirects without it.
 */
export const mfgPage = async () => {
  const context = await requireTenantPermission('manufacturing.view')
  const organizationId = context.activeOrganization.id as string
  const userId = context.user.id as string
  const rights = await mfgRights(organizationId, userId, context.access)
  const can = (key: string) => context.access.effective.some(item => item.permissionKey === key && item.allowed)

  return { organizationId, userId, rights, grant: viewGrant(rights), canCreateQr: can('qr_management.create'), canSettings: companyWide(rights.manage), organizationName: context.activeOrganization.name as string }
}

export type MfgPage = Awaited<ReturnType<typeof mfgPage>>

/** Run a manufacturing workflow function and return its result, or the database's plain-language error. */
export const mfgRpc = async <T = unknown>(name: string, params: Record<string, unknown>): Promise<{ data?: T; error?: string }> => {
  const { data, error } = await db().rpc(name, params)

  if (error) return { error: error.message || 'Something went wrong.' }

  return { data: data as T }
}

export const mfgAudit = (
  who: { userId: string | null; organizationId: string },
  action: string,
  entityType: string,
  entityId: string,
  afterValue: Record<string, unknown> | null,
  beforeValue: Record<string, unknown> | null = null,
  reason: string | null = null
) => writeForgeAudit({ actorUserId: who.userId, organizationId: who.organizationId, action, entityType, entityId, beforeValue, afterValue, reason }).catch(() => {})

// ---------------------------------------------------------------------------
// Company lookups
// ---------------------------------------------------------------------------

export const companyTimeZone = async (organizationId: string) => {
  const { data } = await db().from('organizations').select('timezone').eq('id', organizationId).maybeSingle()

  return (data?.timezone as string) || 'America/Chicago'
}

export const loadMfgSettings = async (organizationId: string): Promise<MfgSettings> => {
  const { data } = await db().from('forge_mfg_settings').select('*').eq('organization_id', organizationId).maybeSingle()

  if (!data) return { ...DEFAULT_MFG_SETTINGS }

  return {
    require_startup_check: Boolean(data.require_startup_check),
    block_untrained_crew: Boolean(data.block_untrained_crew),
    hazard_review_months: Number(data.hazard_review_months),
    stop_review_days: Number(data.stop_review_days),
    reminder_days: Number(data.reminder_days)
  }
}

export const companyLocations = async (organizationId: string) => {
  const { data } = await db().from('locations').select('id, name').eq('organization_id', organizationId).eq('is_active', true).order('name')

  return (data || []) as { id: string; name: string }[]
}

export const locationNames = async (organizationId: string) => {
  const { data } = await db().from('locations').select('id, name').eq('organization_id', organizationId)

  return new Map<string, string>(((data || []) as any[]).map(row => [row.id, row.name]))
}

export const companyDepartments = async (organizationId: string) => {
  const { data } = await db().from('forge_departments').select('id, name, location_id').eq('organization_id', organizationId).eq('is_active', true).order('name')

  return (data || []) as { id: string; name: string; location_id: string | null }[]
}

/** Active members, for the line supervisor. */
export const companyMembers = async (organizationId: string) => {
  const { data } = await selectAllPages<any>((from, to) =>
    db().from('organization_memberships').select('user_id').eq('organization_id', organizationId).eq('is_active', true).order('user_id').range(from, to)
  )
  const names = await userNameMap(((data || []) as any[]).map(row => row.user_id))

  return [...names.entries()].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name))
}

export type Person = { id: string; name: string; location_id: string | null; employee_number: string | null }

/** Active personnel, for crews and corrective action owners. */
export const companyPersonnel = async (organizationId: string) => {
  const data = await fetchAllRows(
    () =>
      db()
        .from('forge_personnel')
        .select('id, first_name, last_name, preferred_name, employee_number, employment_status, location_id')
        .eq('organization_id', organizationId)
        .is('archived_at', null)
        .order('last_name')
        .order('id'),
    'Unable to load personnel'
  )

  return data
    .filter((row: any) => !row.employment_status || row.employment_status === 'active')
    .map((row: any): Person => ({ id: row.id, name: `${row.preferred_name || row.first_name} ${row.last_name}`.trim(), location_id: row.location_id, employee_number: row.employee_number }))
}

export const userNameMap = async (ids: (string | null | undefined)[]) => {
  const unique = [...new Set(ids.filter(Boolean) as string[])]
  const names = new Map<string, string>()

  for (const chunk of inChunks(unique)) {
    const { data } = await db().from('users').select('user_id, name, email').in('user_id', chunk)

    for (const row of (data || []) as any[]) names.set(row.user_id, row.name || row.email || 'Unknown user')
  }

  return names
}

export const personnelNameMap = async (organizationId: string, ids: (string | null | undefined)[]) => {
  const unique = [...new Set(ids.filter(Boolean) as string[])]
  const names = new Map<string, string>()

  for (const chunk of inChunks(unique)) {
    const { data } = await db().from('forge_personnel').select('id, first_name, last_name, preferred_name').eq('organization_id', organizationId).in('id', chunk)

    for (const row of (data || []) as any[]) names.set(row.id, `${row.preferred_name || row.first_name} ${row.last_name}`.trim())
  }

  return names
}

/** Corrective action numbers and statuses by id. */
export const capaSummaries = async (organizationId: string, ids: (string | null | undefined)[]) => {
  const unique = [...new Set(ids.filter(Boolean) as string[])]
  const found = new Map<string, { id: string; action_number: string; status: string; title: string }>()

  for (const chunk of inChunks(unique)) {
    const { data } = await db().from('forge_corrective_actions').select('id, action_number, status, title').eq('organization_id', organizationId).in('id', chunk)

    for (const row of (data || []) as any[]) found.set(row.id, row)
  }

  return found
}

export type IncidentChoice = { id: string; incident_number: string; summary: string | null; occurred_at: string | null; location_id: string | null; involves_injury: boolean }

/** The company's incidents for linking to a stop: the line's location first, newest first (every one). */
export const companyIncidents = async (organizationId: string, locationId: string | null) => {
  const { data } = await selectAll<any>(
    db()
      .from('forge_incidents')
      .select('id, incident_number, summary, occurred_at, location_id, involves_injury')
      .eq('organization_id', organizationId)
      .order('occurred_at', { ascending: false, nullsFirst: false })
      .order('id')
  )

  const rows = (data || []) as IncidentChoice[]

  return [...rows.filter(row => row.location_id === locationId), ...rows.filter(row => row.location_id !== locationId)]
}

export const incidentSummaries = async (organizationId: string, ids: (string | null | undefined)[]) => {
  const unique = [...new Set(ids.filter(Boolean) as string[])]
  const found = new Map<string, IncidentChoice>()

  for (const chunk of inChunks(unique)) {
    const { data } = await db().from('forge_incidents').select('id, incident_number, summary, occurred_at, location_id, involves_injury').eq('organization_id', organizationId).in('id', chunk)

    for (const row of (data || []) as any[]) found.set(row.id, row)
  }

  return found
}

/** Machines (assets, not retired) at a location, for the line form. */
export const companyAssets = async (organizationId: string, locationIds?: string[] | null) => {
  // .limit(2000) alone stopped at max_rows (1,000); read page by page and keep the 2,000 cap.
  const { data } = await selectAllPages<any>((from, to) => {
    let query = db().from('forge_assets').select('id, asset_number, name, status, location_id').eq('organization_id', organizationId).is('retired_at', null)

    if (locationIds) query = query.in('location_id', locationIds.length ? locationIds : [NO_ROWS])

    return query.order('asset_number').order('id').range(from, to)
  })

  return (data || []).slice(0, 2000) as { id: string; asset_number: string; name: string; status: string; location_id: string | null }[]
}

export const companyCourses = async (organizationId: string) => {
  const { data } = await selectAllPages<any>((from, to) =>
    db().from('forge_training_courses').select('id, course_code, title, is_active').eq('organization_id', organizationId).order('title').order('id').range(from, to)
  )

  return (data || []) as { id: string; course_code: string | null; title: string; is_active: boolean }[]
}

export const companyJsas = async (organizationId: string) => {
  const { data } = await selectAllPages<any>((from, to) =>
    db()
      .from('forge_jsas')
      .select('id, jsa_number, title, status, location_id')
      .eq('organization_id', organizationId)
      .is('archived_at', null)
      .order('jsa_number')
      .order('id')
      .range(from, to)
  )

  return (data || []) as { id: string; jsa_number: string; title: string; status: string; location_id: string | null }[]
}

export type LotoProcedure = { id: string; procedure_number: string; title: string; status: string; asset_id: string; revision_number: number | null }

/** LOTO procedures (not retired) on these machines. */
export const lotoForAssets = async (organizationId: string, assetIds: string[]) => {
  const rows: LotoProcedure[] = []

  for (const chunk of inChunks([...new Set(assetIds)])) {
    const { data } = await db()
      .from('forge_loto_procedures')
      .select('id, procedure_number, title, status, asset_id, revision_number')
      .eq('organization_id', organizationId)
      .in('asset_id', chunk)
      .is('retired_at', null)
      .order('procedure_number')

    rows.push(...((data || []) as LotoProcedure[]))
  }

  return rows
}

/** Machine safety profiles (slice 21) by asset id. */
export const machineProfiles = async (organizationId: string, assetIds: string[]) => {
  const found = new Map<string, string>()

  for (const chunk of inChunks([...new Set(assetIds)])) {
    const { data } = await db().from('forge_machines').select('id, asset_id').eq('organization_id', organizationId).in('asset_id', chunk)

    for (const row of (data || []) as any[]) found.set(row.asset_id, row.id)
  }

  return found
}

/** The production line walkthrough in Inspections (forge_mfg_ensure_templates), if seeded. */
export const mfgTemplate = async (organizationId: string) => {
  const { data } = await db().from('forge_inspection_templates').select('id, template_key, name, is_active').eq('organization_id', organizationId).eq('template_key', 'mfg_production_line').maybeSingle()

  return (data || null) as { id: string; template_key: string; name: string; is_active: boolean } | null
}

/** Open corrective actions opened from stops, hazards or startup checks, at the grant's locations. */
export const openMfgCapas = async (organizationId: string, grant: Grant | null) => {
  if (!grant) return [] as { id: string; action_number: string; title: string; status: string; due_at: string | null; source_type: string; source_id: string; location_id: string | null }[]

  const rows = await fetchAllRows(
    () =>
      inScope(
        db()
          .from('forge_corrective_actions')
          .select('id, action_number, title, status, due_at, source_type, source_id, location_id')
          .eq('organization_id', organizationId)
          .in('source_type', ['mfg_safety_stop', 'mfg_hazard', 'mfg_startup_check'])
          .is('archived_at', null)
          .not('status', 'in', '(closed,canceled,verified)'),
        grant
      )
        .order('due_at', { ascending: true, nullsFirst: false })
        .order('id'),
    'Unable to load corrective actions'
  )

  return rows as any[]
}

// ---------------------------------------------------------------------------
// Lines
// ---------------------------------------------------------------------------

export const LINE_COLUMNS =
  'id, organization_id, line_number, location_id, department_id, name, line_type, shifts, products, supervisor_user_id, status, hold_reason, held_at, last_startup_on, notes, archived_note, created_at, updated_at'

export type Line = {
  id: string
  line_number: string
  location_id: string
  department_id: string | null
  name: string
  line_type: string
  shifts: number
  products: string | null
  supervisor_user_id: string | null
  status: string
  hold_reason: string | null
  held_at: string | null
  last_startup_on: string | null
  notes: string | null
  archived_note: string | null
  created_at: string
  updated_at: string
}

export const listLines = async ({
  organizationId,
  grant,
  locationId,
  status,
  includeArchived = false
}: {
  organizationId: string
  grant: Grant | null
  locationId?: string | null
  status?: string | null
  includeArchived?: boolean
}) => {
  if (!grant) return [] as Line[]

  const rows = await fetchAllRows(() => {
    let query = inScope(db().from('forge_mfg_lines').select(LINE_COLUMNS).eq('organization_id', organizationId), grant)

    if (locationId) query = query.eq('location_id', locationId)
    if (status) query = query.eq('status', status)
    else if (!includeArchived) query = query.neq('status', 'archived')

    return query.order('line_number').order('id')
  }, 'Unable to load production lines')

  return rows as Line[]
}

/** One line (any status) in this company, without a permission check. */
export const loadLine = async (organizationId: string, lineId: string) => {
  if (!isUuid(lineId)) return null
  const { data } = await db().from('forge_mfg_lines').select(LINE_COLUMNS).eq('organization_id', organizationId).eq('id', lineId).maybeSingle()

  return (data || null) as Line | null
}

export type LineMachine = { line_id: string; asset_id: string; station: string | null; sort_order: number; asset: { id: string; asset_number: string; name: string; status: string; location_id: string | null; retired_at: string | null } | null }

/** The machines on some lines, in order, with their assets. */
export const lineMachines = async (organizationId: string, lineIds: string[]) => {
  const rows: LineMachine[] = []

  for (const chunk of inChunks([...new Set(lineIds)])) {
    const data = await fetchAllRows(
      () =>
        db()
          .from('forge_mfg_line_machines')
          .select('line_id, asset_id, station, sort_order, forge_assets(id, asset_number, name, status, location_id, retired_at)')
          .eq('organization_id', organizationId)
          .in('line_id', chunk)
          .order('sort_order')
          .order('id'),
      'Unable to load line machines'
    )

    rows.push(...(data as any[]).map(row => ({ line_id: row.line_id, asset_id: row.asset_id, station: row.station, sort_order: row.sort_order, asset: row.forge_assets || null })))
  }

  return rows.sort((a, b) => a.sort_order - b.sort_order)
}

export const lineCourses = async (organizationId: string, lineId: string) => {
  const { data } = await db().from('forge_mfg_line_courses').select('course_id, forge_training_courses(id, course_code, title)').eq('organization_id', organizationId).eq('line_id', lineId)

  return ((data || []) as any[]).map(row => ({ id: row.course_id as string, title: (row.forge_training_courses?.title as string) || 'Course', code: (row.forge_training_courses?.course_code as string) || null }))
}

export const lineJsas = async (organizationId: string, lineId: string) => {
  const { data } = await db().from('forge_mfg_line_jsas').select('jsa_id, forge_jsas(id, jsa_number, title, status)').eq('organization_id', organizationId).eq('line_id', lineId)

  return ((data || []) as any[]).map(row => ({ id: row.jsa_id as string, number: (row.forge_jsas?.jsa_number as string) || '', title: (row.forge_jsas?.title as string) || 'JSA', status: (row.forge_jsas?.status as string) || '' }))
}

/** forge_mfg_crew_gaps: crew members without current required training for the line. */
export const crewGaps = async (organizationId: string, lineId: string, personnelIds: string[]) => {
  if (!personnelIds.length) return [] as { personnel_id: string; name: string; course_id: string; course: string }[]
  const { data, error } = await db().rpc('forge_mfg_crew_gaps', { p_organization_id: organizationId, p_line_id: lineId, p_personnel: personnelIds })

  if (error) throw new Error('Unable to check crew training: ' + error.message)

  return (data || []) as { personnel_id: string; name: string; course_id: string; course: string }[]
}

/**
 * The people who can be picked as crew on a line's startup check (active personnel at the line's location, or with no
 * location), with each one's missing required training, so the form can warn as they are picked.
 */
export const startupCrew = async (organizationId: string, line: { id: string; location_id: string }) => {
  const crew = (await companyPersonnel(organizationId)).filter(person => !person.location_id || person.location_id === line.location_id)
  const gaps: Record<string, string[]> = {}

  for (const chunk of inChunks(crew.map(person => person.id))) {
    for (const gap of await crewGaps(organizationId, line.id, chunk)) (gaps[gap.personnel_id] ||= []).push(gap.course)
  }

  return { crew: crew.map(person => ({ id: person.id, name: person.name, employee_number: person.employee_number })), gaps }
}

// ---------------------------------------------------------------------------
// Hazards
// ---------------------------------------------------------------------------

export const HAZARD_COLUMNS =
  'id, line_id, hazard_number, station, asset_id, category, description, severity, likelihood, controls, residual_severity, residual_likelihood, noise_twa_dba, lift_load_lb, lift_h_in, lift_v_in, lift_d_in, lift_a_deg, lift_per_min, lift_duration, lift_coupling, lift_rwl_lb, lift_index, status, reviewed_on, review_due_on, closed_note, capa_id, created_at, updated_at'

export type Hazard = {
  id: string
  line_id: string
  hazard_number: string
  station: string | null
  asset_id: string | null
  category: string
  description: string
  severity: number
  likelihood: number
  controls: { level: string; text: string }[]
  residual_severity: number | null
  residual_likelihood: number | null
  noise_twa_dba: number | null
  lift_load_lb: number | null
  lift_h_in: number | null
  lift_v_in: number | null
  lift_d_in: number | null
  lift_a_deg: number | null
  lift_per_min: number | null
  lift_duration: string | null
  lift_coupling: string | null
  lift_rwl_lb: number | null
  lift_index: number | null
  status: string
  reviewed_on: string | null
  review_due_on: string | null
  closed_note: string | null
  capa_id: string | null
  created_at: string
}

const toHazard = (row: any): Hazard => ({
  ...row,
  controls: Array.isArray(row.controls) ? row.controls : [],
  noise_twa_dba: num(row.noise_twa_dba),
  lift_load_lb: num(row.lift_load_lb),
  lift_h_in: num(row.lift_h_in),
  lift_v_in: num(row.lift_v_in),
  lift_d_in: num(row.lift_d_in),
  lift_a_deg: num(row.lift_a_deg),
  lift_per_min: num(row.lift_per_min),
  lift_rwl_lb: num(row.lift_rwl_lb),
  lift_index: num(row.lift_index)
})

export const listHazards = async ({ organizationId, lineIds, includeClosed = false }: { organizationId: string; lineIds: string[]; includeClosed?: boolean }) => {
  const rows: Hazard[] = []

  for (const chunk of inChunks([...new Set(lineIds)])) {
    const data = await fetchAllRows(() => {
      let query = db().from('forge_mfg_hazards').select(HAZARD_COLUMNS).eq('organization_id', organizationId).in('line_id', chunk)

      if (!includeClosed) query = query.neq('status', 'closed')

      return query.order('hazard_number').order('id')
    }, 'Unable to load hazards')

    rows.push(...(data as any[]).map(toHazard))
  }

  return rows
}

export const loadHazard = async (organizationId: string, hazardId: string) => {
  if (!isUuid(hazardId)) return null
  const { data } = await db().from('forge_mfg_hazards').select(HAZARD_COLUMNS).eq('organization_id', organizationId).eq('id', hazardId).maybeSingle()

  return data ? toHazard(data) : null
}

// ---------------------------------------------------------------------------
// Startup checks, stops and changeovers
// ---------------------------------------------------------------------------

export const CHECK_COLUMNS = 'id, line_id, check_number, check_date, shift, checked_by_user_id, crew_personnel_ids, answers, result, problems, notes, capa_id, created_at'

export type StartupCheck = {
  id: string
  line_id: string
  check_number: string
  check_date: string
  shift: number
  checked_by_user_id: string | null
  crew_personnel_ids: string[]
  answers: Record<string, string>
  result: StartupResult
  problems: string[]
  notes: string | null
  capa_id: string | null
  created_at: string
}

const toCheck = (row: any): StartupCheck => ({ ...row, crew_personnel_ids: row.crew_personnel_ids || [], answers: row.answers || {}, problems: row.problems || [] })

export const listStartupChecks = async ({ organizationId, lineIds, since, limit }: { organizationId: string; lineIds: string[]; since?: string; limit?: number }) => {
  const rows: StartupCheck[] = []

  for (const chunk of inChunks([...new Set(lineIds)])) {
    const run = () => {
      let query = db().from('forge_mfg_startup_checks').select(CHECK_COLUMNS).eq('organization_id', organizationId).in('line_id', chunk)

      if (since) query = query.gte('check_date', since)

      return query.order('check_date', { ascending: false }).order('created_at', { ascending: false }).order('id')
    }

    if (limit) {
      const { data, error } = await run().limit(limit)

      if (error) throw new Error('Unable to load startup checks: ' + error.message)
      rows.push(...((data || []) as any[]).map(toCheck))
    } else {
      rows.push(...((await fetchAllRows(run, 'Unable to load startup checks')) as any[]).map(toCheck))
    }
  }

  const sorted = rows.sort((a, b) => b.check_date.localeCompare(a.check_date) || b.created_at.localeCompare(a.created_at))

  // The limit is per slice of lines; keep it overall once the slices are joined.
  return limit ? sorted.slice(0, limit) : sorted
}

export const loadStartupCheck = async (organizationId: string, checkId: string) => {
  if (!isUuid(checkId)) return null
  const { data } = await db().from('forge_mfg_startup_checks').select(CHECK_COLUMNS).eq('organization_id', organizationId).eq('id', checkId).maybeSingle()

  return data ? toCheck(data) : null
}

export const STOP_COLUMNS =
  'id, line_id, stop_number, occurred_at, station, asset_id, category, description, injury, holds_line, reported_via, stopped_by_user_id, stopped_by_name, status, resumed_at, resumed_by, resume_note, duration_minutes, reviewed_at, reviewed_by, root_cause, review_note, capa_id, incident_id, photo_paths, created_at'

export type Stop = {
  id: string
  line_id: string
  stop_number: string
  occurred_at: string
  station: string | null
  asset_id: string | null
  category: string
  description: string
  injury: boolean
  holds_line: boolean
  reported_via: string
  stopped_by_user_id: string | null
  stopped_by_name: string | null
  status: 'open' | 'resumed' | 'reviewed'
  resumed_at: string | null
  resumed_by: string | null
  resume_note: string | null
  duration_minutes: number | null
  reviewed_at: string | null
  reviewed_by: string | null
  root_cause: string | null
  review_note: string | null
  capa_id: string | null
  incident_id: string | null
  photo_paths: string[]
  created_at: string
}

const toStop = (row: any): Stop => ({ ...row, photo_paths: row.photo_paths || [] })

/** Stops on some lines, newest first. `notReviewed`: open or resumed. */
export const listStops = async ({ organizationId, lineIds, since, notReviewed = false }: { organizationId: string; lineIds: string[]; since?: string; notReviewed?: boolean }) => {
  const rows: Stop[] = []

  for (const chunk of inChunks([...new Set(lineIds)])) {
    const found = await fetchAllRows(() => {
      let query = db().from('forge_mfg_safety_stops').select(STOP_COLUMNS).eq('organization_id', organizationId).in('line_id', chunk)

      if (since) query = query.gte('occurred_at', since)
      if (notReviewed) query = query.neq('status', 'reviewed')

      return query.order('occurred_at', { ascending: false }).order('id')
    }, 'Unable to load safety stops')

    rows.push(...(found as any[]).map(toStop))
  }

  return rows.sort((a, b) => b.occurred_at.localeCompare(a.occurred_at))
}

export const loadStop = async (organizationId: string, stopId: string) => {
  if (!isUuid(stopId)) return null
  const { data } = await db().from('forge_mfg_safety_stops').select(STOP_COLUMNS).eq('organization_id', organizationId).eq('id', stopId).maybeSingle()

  return data ? toStop(data) : null
}

export const CHANGEOVER_COLUMNS =
  'id, line_id, changeover_number, changed_on, from_product, to_product, energy_control, loto_procedure_id, alternative_protection, guards_restored, tools_removed, first_piece_ok, completed_by_user_id, notes, created_at'

export type Changeover = {
  id: string
  line_id: string
  changeover_number: string
  changed_on: string
  from_product: string | null
  to_product: string
  energy_control: string
  loto_procedure_id: string | null
  alternative_protection: string | null
  guards_restored: boolean
  tools_removed: boolean
  first_piece_ok: boolean
  completed_by_user_id: string | null
  notes: string | null
  created_at: string
}

export const listChangeovers = async (organizationId: string, lineId: string, limit = 50) => {
  const { data } = await db()
    .from('forge_mfg_changeovers')
    .select(CHANGEOVER_COLUMNS)
    .eq('organization_id', organizationId)
    .eq('line_id', lineId)
    .order('changed_on', { ascending: false })
    .order('created_at', { ascending: false })
    .limit(limit)

  return (data || []) as Changeover[]
}

/** A line's activity (its own rows and everything under it), newest first. */
export const loadActivity = async (organizationId: string, lineId: string, limit = 200) => {
  const { data } = await db()
    .from('forge_mfg_activity')
    .select('id, subject_kind, subject_id, line_id, action, message, actor_user_id, metadata, created_at')
    .eq('organization_id', organizationId)
    .eq('line_id', lineId)
    .order('created_at', { ascending: false })
    .order('id')
    .limit(limit)

  return (data || []) as any[]
}

/** The QR codes on a line (not archived). */
export const mfgQrCodes = async (organizationId: string, lineId: string) => {
  const { data, error } = await db()
    .from('forge_qr_codes')
    .select('id, qr_number, name, token, status, access_mode, scan_count, last_scanned_at')
    .eq('organization_id', organizationId)
    .eq('target_type', 'mfg_line')
    .eq('target_id', lineId)
    .neq('status', 'archived')
    .is('archived_at', null)
    .order('qr_number')

  if (error) throw new Error('Unable to load QR codes: ' + error.message)

  return (data || []) as { id: string; qr_number: string; name: string; token: string; status: string; access_mode: string; scan_count: number; last_scanned_at: string | null }[]
}
