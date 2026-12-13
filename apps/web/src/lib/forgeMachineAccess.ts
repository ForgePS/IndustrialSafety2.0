import { createServiceRoleClient } from '@repo/supabase/server'

import type { EffectivePermission } from '@/lib/forgeEffectiveAccess'
import { fetchAllRows, inChunks } from '@/lib/forgeFetchAll'
import { byColumns, selectAllPages, selectInChunks } from '@/lib/forgeInChunks'
import type { InspectionItem, MachineSettings } from '@/lib/forgeMachineRules'
import { isUuid, machineStanding, normalizeMachineSettings } from '@/lib/forgeMachineRules'
import { getTenantScopeAssignments } from '@/lib/forgeScope'

/**
 * Port slice 21: server-side access to machine safety. Everything goes through the service role with the checks made
 * here. A machine is an asset with a profile, so its location is the asset's. Inspections, defects, assessments and
 * service status change only through the database workflow functions (rpc forge_machine_*); safeguards, checklist
 * items, settings and the descriptive profile are edited directly.
 */

const db = () => createServiceRoleClient() as any

type Access = { effective: EffectivePermission[] }

export type Grant = { locations: string[] | null }

export const MACHINE_KEYS = {
  view: 'machines.view',
  inspect: 'machines.inspect',
  assess: 'machines.assess',
  manage: 'machines.manage'
} as const

type RightName = keyof typeof MACHINE_KEYS

const grantOf = (access: Access, key: string) => access.effective.find(item => item.permissionKey === key && item.allowed) || null

/** What the person can do with machines, with the locations behind each grant (null = everywhere). */
export const machineRights = async (organizationId: string, userId: string, access: Access) => {
  let assigned: string[] | undefined

  const locationsFor = async (grant: EffectivePermission | null): Promise<Grant | null> => {
    if (!grant) return null
    if (grant.scope === 'organization') return { locations: null }
    if (!assigned) assigned = ((await getTenantScopeAssignments({ organizationId, userId })).locationIds || []) as string[]

    return { locations: assigned }
  }

  const entries = await Promise.all(Object.entries(MACHINE_KEYS).map(async ([name, key]) => [name, await locationsFor(grantOf(access, key))] as const))

  return { userId, organizationId, ...(Object.fromEntries(entries) as Record<RightName, Grant | null>) }
}

export type MachineRights = Awaited<ReturnType<typeof machineRights>>

/** Whether a grant reaches a location. A null location is reached only by a company-wide grant. */
export const covers = (grant: Grant | null, locationId: string | null | undefined) =>
  Boolean(grant) && (grant!.locations === null || (Boolean(locationId) && grant!.locations!.includes(locationId as string)))

/** The flags for one location (view is implied by any of the others). */
export const rightsAt = (rights: MachineRights, locationId: string | null | undefined) => {
  const flags = Object.fromEntries((Object.keys(MACHINE_KEYS) as RightName[]).map(name => [name, covers(rights[name], locationId)])) as Record<RightName, boolean>

  return { ...flags, view: (Object.keys(MACHINE_KEYS) as RightName[]).some(name => flags[name]) }
}

/** The widest of the person's grants, for listing. */
export const viewGrant = (rights: MachineRights): Grant | null => {
  const grants = (Object.keys(MACHINE_KEYS) as RightName[]).map(name => rights[name]).filter(Boolean) as Grant[]

  if (!grants.length) return null
  if (grants.some(grant => grant.locations === null)) return { locations: null }

  return { locations: [...new Set(grants.flatMap(grant => grant.locations || []))] }
}

const NO_ROWS = '00000000-0000-0000-0000-000000000000'

/** Apply a grant's location list to a query on a column holding a location id. */
export const inScope = (query: any, grant: Grant, column = 'location_id') =>
  grant.locations === null ? query : query.in(column, grant.locations.length ? grant.locations : [NO_ROWS])

// ---------------------------------------------------------------------------
// Company lookups
// ---------------------------------------------------------------------------

export const companyTimeZone = async (organizationId: string) => {
  const { data } = await db().from('organizations').select('timezone').eq('id', organizationId).maybeSingle()

  return (data?.timezone as string) || 'America/Chicago'
}

export const loadMachineSettings = async (organizationId: string): Promise<MachineSettings> => {
  const { data } = await db().from('forge_machine_settings').select('*').eq('organization_id', organizationId).maybeSingle()

  return normalizeMachineSettings(data)
}

export const companyLocations = async (organizationId: string) => {
  const { data } = await db().from('locations').select('id, name').eq('organization_id', organizationId).eq('is_active', true).order('name')

  return (data || []) as { id: string; name: string }[]
}

export const locationNames = async (organizationId: string) => {
  const { data } = await db().from('locations').select('id, name').eq('organization_id', organizationId)

  return new Map<string, string>(((data || []) as any[]).map(row => [row.id, row.name]))
}

/** Active personnel, for choosing inspectors, assessors and corrective action owners. */
export const companyPersonnel = async (organizationId: string) => {
  const data = await fetchAllRows(
    () =>
      db()
        .from('forge_personnel')
        .select('id, first_name, last_name, employee_number, employment_status, location_id')
        .eq('organization_id', organizationId)
        .is('archived_at', null)
        .order('last_name')
        .order('id'),
    'Unable to load personnel'
  )

  return data
    .filter((row: any) => !row.employment_status || row.employment_status === 'active')
    .map((row: any) => ({
      id: row.id as string,
      name: `${row.first_name} ${row.last_name}`.trim(),
      employeeNumber: (row.employee_number as string) || null,
      locationId: row.location_id as string | null
    }))
}

/** The personnel record linked to a signed-in user, if any. */
export const personnelForUser = async (organizationId: string, userId: string) => {
  const { data } = await db()
    .from('forge_personnel')
    .select('id, first_name, last_name, location_id')
    .eq('organization_id', organizationId)
    .eq('auth_user_id', userId)
    .is('archived_at', null)
    .maybeSingle()

  return data ? { id: data.id as string, name: `${data.first_name} ${data.last_name}`.trim(), locationId: data.location_id as string | null } : null
}

export const personnelNames = async (organizationId: string, ids: (string | null | undefined)[]) => {
  const unique = [...new Set(ids.filter(Boolean) as string[])]
  const names = new Map<string, string>()

  for (const chunk of inChunks(unique)) {
    const { data } = await db().from('forge_personnel').select('id, first_name, last_name').eq('organization_id', organizationId).in('id', chunk)

    for (const row of (data || []) as any[]) names.set(row.id, `${row.first_name} ${row.last_name}`.trim())
  }

  return names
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

/** The latest status change per asset (for out-of-service reasons). */
export const latestStatusChanges = async (organizationId: string, assetIds: string[]) => {
  const latest = new Map<string, { to_status: string; reason: string | null; notes: string | null; source: string; actor_name: string | null; actor_user_id: string | null; changed_at: string }>()

  // .limit(5000) stopped at max_rows (1,000), dropping the assets whose latest change was older; each slice is read
  // page by page instead, and an asset's rows all come from one slice, newest first.
  const { data } = await selectInChunks<any>(assetIds, chunk =>
    db()
      .from('forge_asset_status_history')
      .select('asset_id, to_status, reason, notes, source, actor_name, actor_user_id, changed_at')
      .eq('organization_id', organizationId)
      .in('asset_id', chunk)
      .order('changed_at', { ascending: false })
      .order('id')
  )

  for (const row of (data || []) as any[]) if (!latest.has(row.asset_id)) latest.set(row.asset_id, row)

  return latest
}

// ---------------------------------------------------------------------------
// Machines
// ---------------------------------------------------------------------------

const MACHINE_COLUMNS =
  'id, organization_id, asset_id, machine_type, energy_sources, hazards, inspection_interval_days, last_periodic_on, assessment_due_on, operating_instructions, notes, created_by, created_at, updated_at, ' +
  'forge_assets!inner(id, asset_number, name, description, status, manufacturer, model, serial_number, location_id, in_service_date, retired_at)'

export type Machine = {
  id: string
  asset_id: string
  machine_type: string
  energy_sources: string[]
  hazards: string[]
  inspection_interval_days: number | null
  last_periodic_on: string | null
  assessment_due_on: string | null
  operating_instructions: string | null
  notes: string | null
  created_at: string
  asset: {
    id: string
    asset_number: string
    name: string
    description: string | null
    status: string
    manufacturer: string | null
    model: string | null
    serial_number: string | null
    location_id: string | null
    in_service_date: string | null
    retired_at: string | null
  }
}

const toMachine = (row: any): Machine => {
  const { forge_assets: asset, ...rest } = row

  return { ...rest, energy_sources: rest.energy_sources || [], hazards: rest.hazards || [], asset }
}

/** Machines the person can see. Retired machines only when asked. */
export const listMachines = async ({ organizationId, rights, includeRetired = false }: { organizationId: string; rights: MachineRights; includeRetired?: boolean }) => {
  const grant = viewGrant(rights)

  if (!grant) return [] as Machine[]

  const rows = await fetchAllRows(() => {
    let query = inScope(db().from('forge_machines').select(MACHINE_COLUMNS).eq('organization_id', organizationId), grant, 'forge_assets.location_id')

    if (!includeRetired) query = query.is('forge_assets.retired_at', null)

    return query.order('created_at').order('id')
  }, 'Unable to load machines')

  return (rows as any[]).map(toMachine).sort((a, b) => a.asset.asset_number.localeCompare(b.asset.asset_number) || a.asset.name.localeCompare(b.asset.name))
}

/** One machine the person may see, or null (also for a bad id or another company's machine). */
export const loadMachine = async (organizationId: string, rights: MachineRights, machineId: string) => {
  if (!isUuid(machineId)) return null
  const { data } = await db().from('forge_machines').select(MACHINE_COLUMNS).eq('organization_id', organizationId).eq('id', machineId).maybeSingle()

  if (!data) return null
  const machine = toMachine(data)

  return rightsAt(rights, machine.asset.location_id).view ? machine : null
}

/** The machine profile on an asset (for the asset page and scans), without a permission check. */
export const machineForAsset = async (organizationId: string, assetId: string) => {
  if (!isUuid(assetId)) return null
  const { data } = await db().from('forge_machines').select(MACHINE_COLUMNS).eq('organization_id', organizationId).eq('asset_id', assetId).maybeSingle()

  return data ? toMachine(data) : null
}

/** Equipment that could be set up as a machine: not retired, not already a machine, a forklift or a crane. */
export const assetsWithoutMachineProfile = async (organizationId: string, grant: Grant) => {
  const [assets, machines, cranes, forklifts] = await Promise.all([
    fetchAllRows(
      () =>
        inScope(db().from('forge_assets').select('id, asset_number, name, asset_type, location_id, status').eq('organization_id', organizationId).is('retired_at', null), grant)
          .order('asset_number')
          .order('id'),
      'Unable to load equipment'
    ),
    fetchAllRows(() => db().from('forge_machines').select('asset_id').eq('organization_id', organizationId).order('id'), 'Unable to load machines'),
    fetchAllRows(() => db().from('forge_cranes').select('asset_id').eq('organization_id', organizationId).order('id'), 'Unable to load cranes'),
    fetchAllRows(() => db().from('forge_forklifts').select('asset_id').eq('organization_id', organizationId).order('id'), 'Unable to load forklifts')
  ])

  const taken = new Set([...(machines as any[]), ...(cranes as any[]), ...(forklifts as any[])].map(row => row.asset_id))

  return (assets as any[])
    .filter(asset => !taken.has(asset.id) && asset.status !== 'retired')
    .map(asset => ({ id: asset.id as string, name: `${asset.asset_number} ${asset.name}`.trim(), assetType: asset.asset_type as string, locationId: asset.location_id as string | null }))
}

// ---------------------------------------------------------------------------
// Safeguards
// ---------------------------------------------------------------------------

const SAFEGUARD_COLUMNS =
  'id, machine_id, safeguard_type, description, hazard, performance_level, stopping_time_ms, safety_distance_in, verified_on, notes, sort_order, archived_at, created_by, created_at, updated_at'

export type Safeguard = {
  id: string
  machine_id: string
  safeguard_type: string
  description: string
  hazard: string | null
  performance_level: string | null
  stopping_time_ms: number | null
  safety_distance_in: number | null
  verified_on: string | null
  notes: string | null
  sort_order: number
  archived_at: string | null
  created_at: string
}

const decimalOrNull = (value: unknown) => (value === null || value === undefined ? null : Number(value))

const toSafeguard = (row: any): Safeguard => ({ ...row, stopping_time_ms: decimalOrNull(row.stopping_time_ms), safety_distance_in: decimalOrNull(row.safety_distance_in) })

/** The safeguards on some machines (current ones unless asked), in their order. No permission check. */
export const loadSafeguards = async (organizationId: string, machineIds: string[], { includeArchived = false } = {}) => {
  const ids = [...new Set(machineIds.filter(isUuid))]

  const { data, error } = await selectInChunks<any>(ids, chunk => {
    let query = db().from('forge_machine_safeguards').select(SAFEGUARD_COLUMNS).eq('organization_id', organizationId).in('machine_id', chunk)

    if (!includeArchived) query = query.is('archived_at', null)

    return query.order('sort_order').order('created_at').order('id')
  })

  if (error) throw new Error(error.message)

  return ((data || []) as any[]).map(toSafeguard)
}

export const loadSafeguard = async (organizationId: string, safeguardId: string) => {
  if (!isUuid(safeguardId)) return null
  const { data } = await db().from('forge_machine_safeguards').select(SAFEGUARD_COLUMNS).eq('organization_id', organizationId).eq('id', safeguardId).maybeSingle()

  return data ? toSafeguard(data) : null
}

// ---------------------------------------------------------------------------
// Inspections and defects
// ---------------------------------------------------------------------------

/** Built-in items plus the company's own. Archived company items only when asked. */
export const loadInspectionItems = async (organizationId: string, { includeArchived = false } = {}) => {
  let query = db()
    .from('forge_machine_inspection_items')
    .select('id, organization_id, item_key, kind, label, machine_groups, critical, allow_na, sort_order, archived_at')
    .or(`organization_id.is.null,organization_id.eq.${organizationId}`)

  if (!includeArchived) query = query.is('archived_at', null)
  const { data } = await query.order('sort_order').order('label')

  return (data || []) as (InspectionItem & { item_key: string | null })[]
}

export const INSPECTION_COLUMNS =
  'id, machine_id, asset_id, location_id, kind, inspected_on, inspector_personnel_id, inspector_name, performed_by_user_id, performed_at, result, answers, notes, took_out_of_service, source, qr_code_id'

export const listInspections = async ({ organizationId, machineId, kind, limit = 100 }: { organizationId: string; machineId?: string; kind?: string; limit?: number }) => {
  let query = db().from('forge_machine_inspections').select(INSPECTION_COLUMNS).eq('organization_id', organizationId)

  if (machineId) query = query.eq('machine_id', machineId)
  if (kind) query = query.eq('kind', kind)
  const { data } = await query.order('inspected_on', { ascending: false }).order('performed_at', { ascending: false }).order('id').limit(limit)

  return (data || []) as any[]
}

/** Inspections across the machines the person can see, newest first. */
export const listInspectionsInScope = async ({ organizationId, rights, since, kind, result }: { organizationId: string; rights: MachineRights; since?: string; kind?: string; result?: string }) => {
  const grant = viewGrant(rights)

  if (!grant) return []

  return fetchAllRows(() => {
    let query = inScope(db().from('forge_machine_inspections').select(INSPECTION_COLUMNS).eq('organization_id', organizationId), grant)

    if (since) query = query.gte('inspected_on', since)
    if (kind) query = query.eq('kind', kind)
    if (result) query = query.eq('result', result)

    return query.order('inspected_on', { ascending: false }).order('performed_at', { ascending: false }).order('id')
  }, 'Unable to load inspections')
}

export const loadInspection = async (organizationId: string, inspectionId: string) => {
  if (!isUuid(inspectionId)) return null
  const { data } = await db().from('forge_machine_inspections').select(INSPECTION_COLUMNS).eq('organization_id', organizationId).eq('id', inspectionId).maybeSingle()

  return data || null
}

/** The latest pre-use inspection per machine, from the last two weeks. */
export const latestPreUseInspections = async (organizationId: string, machineIds: string[]) => {
  const latest = new Map<string, any>()

  const since = new Date(Date.now() - 14 * 86400_000).toISOString()

  // A machine's rows all come from one slice, newest first.
  const { data } = await selectInChunks<any>(machineIds, chunk =>
    db()
      .from('forge_machine_inspections')
      .select('id, machine_id, kind, inspected_on, performed_at, result, inspector_name, took_out_of_service')
      .eq('organization_id', organizationId)
      .eq('kind', 'pre_use')
      .in('machine_id', chunk)
      .gte('performed_at', since)
      .order('performed_at', { ascending: false })
      .order('id')
  )

  for (const row of (data || []) as any[]) if (!latest.has(row.machine_id)) latest.set(row.machine_id, row)

  return latest
}

const DEFECT_COLUMNS =
  'id, machine_id, inspection_id, inspection_item_id, safeguard_id, item_label, description, critical, status, capa_id, reported_by_user_id, reported_by_personnel_id, reported_by_name, reported_at, resolved_by, resolved_at, resolution_note, maintenance_id'

export const listMachineDefects = async ({ organizationId, machineIds, openOnly = false }: { organizationId: string; machineIds?: string[]; openOnly?: boolean }) => {
  const build = (ids?: string[]) => {
    let query = db().from('forge_machine_defects').select(DEFECT_COLUMNS).eq('organization_id', organizationId)

    if (ids) query = query.in('machine_id', ids)
    if (openOnly) query = query.eq('status', 'open')

    return query.order('reported_at', { ascending: false }).order('id')
  }

  const { data } = machineIds
    ? await selectInChunks<any>(machineIds, chunk => build(chunk), byColumns('-reported_at', 'id'))
    : await selectAllPages<any>((from, to) => build().range(from, to))

  return (data || []) as any[]
}

export const loadMachineDefect = async (organizationId: string, defectId: string) => {
  if (!isUuid(defectId)) return null
  const { data } = await db().from('forge_machine_defects').select(DEFECT_COLUMNS).eq('organization_id', organizationId).eq('id', defectId).maybeSingle()

  return data || null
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

// ---------------------------------------------------------------------------
// LOTO
// ---------------------------------------------------------------------------

/** LOTO procedures on some assets (every status), newest first. */
export const lotoProceduresForAssets = async (organizationId: string, assetIds: string[]) => {
  const rows: { id: string; asset_id: string; procedure_number: string; title: string; status: string; next_review_date: string | null }[] = []

  const { data } = await selectInChunks<any>(assetIds.filter(isUuid), chunk =>
    db()
      .from('forge_loto_procedures')
      .select('id, asset_id, procedure_number, title, status, next_review_date')
      .eq('organization_id', organizationId)
      .in('asset_id', chunk)
      .order('updated_at', { ascending: false })
      .order('id')
  )

  rows.push(...((data || []) as any[]))

  return rows
}

// ---------------------------------------------------------------------------
// Standing for many machines (mirrors forge_machine_standing)
// ---------------------------------------------------------------------------

export type Standing = ReturnType<typeof machineStanding> & { openDefects: number; openCritical: number; approvedLoto: number }

/** Each machine's standing, worked out from one load of safeguards, open defects and approved LOTO procedures. */
export const machineStandings = async (organizationId: string, machines: Machine[], settings: MachineSettings, today: string) => {
  const ids = machines.map(machine => machine.id)

  const [safeguards, defects, loto] = await Promise.all([
    ids.length ? loadSafeguards(organizationId, ids) : Promise.resolve([] as Safeguard[]),
    ids.length ? listMachineDefects({ organizationId, machineIds: ids, openOnly: true }) : Promise.resolve([] as any[]),
    ids.length ? lotoProceduresForAssets(organizationId, machines.map(machine => machine.asset_id)) : Promise.resolve([])
  ])

  const guardsBy = new Map<string, Safeguard[]>()

  for (const guard of safeguards) guardsBy.set(guard.machine_id, [...(guardsBy.get(guard.machine_id) || []), guard])
  const standings = new Map<string, Standing>()

  for (const machine of machines) {
    const open = defects.filter(defect => defect.machine_id === machine.id)
    const openCritical = open.filter(defect => defect.critical).length
    const approvedLoto = loto.filter(row => row.asset_id === machine.asset_id && row.status === 'approved').length

    standings.set(machine.id, {
      ...machineStanding({ machine, assetStatus: machine.asset.status, openCriticalDefects: openCritical, approvedLoto, safeguards: guardsBy.get(machine.id) || [], settings, today }),
      openDefects: open.length,
      openCritical,
      approvedLoto
    })
  }

  return { standings, defects, safeguards }
}

// ---------------------------------------------------------------------------
// Assessments
// ---------------------------------------------------------------------------

export const ASSESSMENT_COLUMNS =
  'id, organization_id, machine_id, assessment_number, status, assessed_on, assessor_personnel_id, team, scope, summary, next_review_on, created_by, completed_by, completed_at, canceled_by, canceled_at, cancel_reason, created_at, updated_at'

export const HAZARD_COLUMNS =
  'id, assessment_id, task, hazard, description, severity, probability, initial_risk, safeguard_ids, controls, residual_severity, residual_probability, residual_risk, recommended_action, capa_id, sort_order, pl_severity, pl_frequency, pl_avoidance, required_pl'

export const listAssessments = async ({ organizationId, machineIds, status }: { organizationId: string; machineIds: string[]; status?: string }) => {
  const { data } = await selectInChunks<any>(machineIds, chunk => {
    let query = db().from('forge_machine_assessments').select(ASSESSMENT_COLUMNS).eq('organization_id', organizationId).in('machine_id', chunk)

    if (status) query = query.eq('status', status)

    return query.order('created_at', { ascending: false }).order('id')
  })
  const rows = (data || []) as any[]

  return rows.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
}

export const loadAssessment = async (organizationId: string, assessmentId: string) => {
  if (!isUuid(assessmentId)) return null
  const { data } = await db().from('forge_machine_assessments').select(ASSESSMENT_COLUMNS).eq('organization_id', organizationId).eq('id', assessmentId).maybeSingle()

  return data || null
}

export const loadAssessmentHazards = async (organizationId: string, assessmentId: string) => {
  const { data } = await db().from('forge_machine_assessment_hazards').select(HAZARD_COLUMNS).eq('organization_id', organizationId).eq('assessment_id', assessmentId).order('sort_order')

  return ((data || []) as any[]).map(row => ({ ...row, safeguard_ids: row.safeguard_ids || [] }))
}

/** The database's list of what stops a draft being completed. */
export const assessmentProblemsFromDb = async (organizationId: string, assessmentId: string) => {
  const { data, error } = await db().rpc('forge_machine_assessment_problems', { p_organization_id: organizationId, p_assessment_id: assessmentId })

  if (error) throw new Error(error.message)

  return (data || []) as string[]
}

// ---------------------------------------------------------------------------
// History and workflow calls
// ---------------------------------------------------------------------------

export const loadActivity = async (filter: { machineId?: string; assessmentId?: string }) => {
  let query = db().from('forge_machine_activity').select('id, machine_id, assessment_id, action, message, actor_user_id, actor_name, metadata, created_at')

  if (filter.machineId) query = query.eq('machine_id', filter.machineId)
  if (filter.assessmentId) query = query.eq('assessment_id', filter.assessmentId)
  const { data } = await query.order('created_at', { ascending: false }).order('id').limit(200)

  return (data || []) as any[]
}

/** forge_machine_standing, the database's list of what is wrong with a machine now. */
export const machineStandingFromDb = async (organizationId: string, machineId: string) => {
  const { data, error } = await db().rpc('forge_machine_standing', { p_organization_id: organizationId, p_machine_id: machineId })

  if (error) throw new Error(error.message)

  return data as { problems: string[]; interval_days: number; periodic_due_on: string | null; assessment_due_on: string | null; approved_loto: number; open_defects: number; open_critical_defects: number }
}

/** Run a machine safety workflow function and return its result, or the database's plain-language error. */
export const machineRpc = async <T = unknown>(name: string, params: Record<string, unknown>): Promise<{ data?: T; error?: string; detail?: string }> => {
  const { data, error } = await db().rpc(name, params)

  if (error) return { error: error.message || 'Something went wrong.', detail: error.details || undefined }

  return { data: data as T }
}
