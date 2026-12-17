import { createServiceRoleClient } from '@repo/supabase/server'

import type { ChartPoint, CraneSettings, InspectionItem, LoadChart } from '@/lib/forgeCraneRules'
import { isUuid, normalizeSettings } from '@/lib/forgeCraneRules'
import type { EffectivePermission } from '@/lib/forgeEffectiveAccess'
import { fetchAllRows, inChunks } from '@/lib/forgeFetchAll'
import { byColumns, selectAll, selectAllPages, selectInChunks } from '@/lib/forgeInChunks'
import { getTenantScopeAssignments } from '@/lib/forgeScope'

/**
 * Port slice 20: server-side access to cranes, rigging, crew qualifications and lift plans. Everything goes through the
 * service role with the checks made here. A crane is an asset with a profile, so its location is the asset's; a rigging
 * item and a lift plan have their own location; a qualification's location is the person's. Rigging with no location is
 * shared: everyone who can see cranes sees it, and only company-wide grants act on it. Inspections, defects, rigging
 * status, qualifications and lift plans change only through the database workflow functions (rpc forge_crane_*,
 * forge_rigging_*, forge_lift_plan_*), never a direct write.
 */

const db = () => createServiceRoleClient() as any

type Access = { effective: EffectivePermission[] }

export type Grant = { locations: string[] | null }

export const CRANE_KEYS = {
  view: 'cranes.view',
  inspect: 'cranes.inspect',
  plan: 'cranes.plan',
  manage: 'cranes.manage',
  qualify: 'cranes.qualify',
  approve: 'cranes.approve'
} as const

type RightName = keyof typeof CRANE_KEYS

const grantOf = (access: Access, key: string) => access.effective.find(item => item.permissionKey === key && item.allowed) || null

/** What the person can do with cranes & rigging, with the locations behind each grant (null = everywhere). */
export const craneRights = async (organizationId: string, userId: string, access: Access) => {
  let assigned: string[] | undefined

  const locationsFor = async (grant: EffectivePermission | null): Promise<Grant | null> => {
    if (!grant) return null
    if (grant.scope === 'organization') return { locations: null }
    if (!assigned) assigned = ((await getTenantScopeAssignments({ organizationId, userId })).locationIds || []) as string[]

    return { locations: assigned }
  }

  const entries = await Promise.all(Object.entries(CRANE_KEYS).map(async ([name, key]) => [name, await locationsFor(grantOf(access, key))] as const))

  return { userId, organizationId, ...(Object.fromEntries(entries) as Record<RightName, Grant | null>) }
}

export type CraneRights = Awaited<ReturnType<typeof craneRights>>

/** Whether a grant reaches a location. A null location is reached only by a company-wide grant. */
export const covers = (grant: Grant | null, locationId: string | null | undefined) =>
  Boolean(grant) && (grant!.locations === null || (Boolean(locationId) && grant!.locations!.includes(locationId as string)))

/** The flags for one location (view is implied by any of the others). */
export const rightsAt = (rights: CraneRights, locationId: string | null | undefined) => {
  const flags = Object.fromEntries((Object.keys(CRANE_KEYS) as RightName[]).map(name => [name, covers(rights[name], locationId)])) as Record<RightName, boolean>

  return { ...flags, view: (Object.keys(CRANE_KEYS) as RightName[]).some(name => flags[name]) }
}

/** Rigging with no location is shared: anyone who can see cranes may see it. */
export const riggingRightsAt = (rights: CraneRights, locationId: string | null | undefined) => {
  const flags = rightsAt(rights, locationId)

  return locationId ? flags : { ...flags, view: Boolean(viewGrant(rights)) }
}

/** The widest of the person's grants, for listing. */
export const viewGrant = (rights: CraneRights): Grant | null => {
  const grants = (Object.keys(CRANE_KEYS) as RightName[]).map(name => rights[name]).filter(Boolean) as Grant[]

  if (!grants.length) return null
  if (grants.some(grant => grant.locations === null)) return { locations: null }

  return { locations: [...new Set(grants.flatMap(grant => grant.locations || []))] }
}

export const anyRight = (rights: CraneRights, name: RightName) => Boolean(rights[name])

const NO_ROWS = '00000000-0000-0000-0000-000000000000'

/** Apply a grant's location list to a query on a column holding a location id. */
export const inScope = (query: any, grant: Grant, column = 'location_id') =>
  grant.locations === null ? query : query.in(column, grant.locations.length ? grant.locations : [NO_ROWS])

/** Like inScope, but rows with no location are included (shared rigging). */
export const inScopeOrShared = (query: any, grant: Grant, column = 'location_id') =>
  grant.locations === null ? query : query.or(`${column}.is.null,${column}.in.(${(grant.locations.length ? grant.locations : [NO_ROWS]).join(',')})`)

// ---------------------------------------------------------------------------
// Company lookups
// ---------------------------------------------------------------------------

export const companyTimeZone = async (organizationId: string) => {
  const { data } = await db().from('organizations').select('timezone').eq('id', organizationId).maybeSingle()

  return (data?.timezone as string) || 'America/Chicago'
}

export const loadCraneSettings = async (organizationId: string): Promise<CraneSettings> => {
  const { data } = await db().from('forge_crane_settings').select('*').eq('organization_id', organizationId).maybeSingle()

  return normalizeSettings(data)
}

export const companyLocations = async (organizationId: string) => {
  const { data } = await db().from('locations').select('id, name').eq('organization_id', organizationId).eq('is_active', true).order('name')

  return (data || []) as { id: string; name: string }[]
}

export const locationNames = async (organizationId: string) => {
  const { data } = await db().from('locations').select('id, name').eq('organization_id', organizationId)

  return new Map<string, string>(((data || []) as any[]).map(row => [row.id, row.name]))
}

/** Active personnel, for choosing crews, inspectors and evaluators. */
export const companyPersonnel = async (organizationId: string) => {
  const data = await fetchAllRows(
    () =>
      db()
        .from('forge_personnel')
        .select('id, first_name, last_name, employee_number, employment_status, location_id, auth_user_id')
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
      locationId: row.location_id as string | null,
      userId: row.auth_user_id as string | null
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

// ---------------------------------------------------------------------------
// Cranes
// ---------------------------------------------------------------------------

const CRANE_COLUMNS =
  'id, organization_id, asset_id, crane_type, rated_capacity_lb, span_ft, max_radius_ft, boom_length_ft, lift_height_ft, control_type, load_tested_on, periodic_inspected_on, notes, created_by, created_at, updated_at, ' +
  'forge_assets!inner(id, asset_number, name, description, status, manufacturer, model, serial_number, location_id, in_service_date, retired_at)'

export type Crane = {
  id: string
  asset_id: string
  crane_type: string
  rated_capacity_lb: number
  span_ft: number | null
  max_radius_ft: number | null
  boom_length_ft: number | null
  lift_height_ft: number | null
  control_type: string | null
  load_tested_on: string | null
  periodic_inspected_on: string | null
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

const toCrane = (row: any): Crane => {
  const { forge_assets: asset, ...rest } = row

  return { ...rest, rated_capacity_lb: Number(rest.rated_capacity_lb), asset }
}

/** Cranes the person can see. Retired cranes only when asked. */
export const listCranes = async ({ organizationId, rights, includeRetired = false }: { organizationId: string; rights: CraneRights; includeRetired?: boolean }) => {
  const grant = viewGrant(rights)

  if (!grant) return [] as Crane[]

  const rows = await fetchAllRows(() => {
    let query = inScope(db().from('forge_cranes').select(CRANE_COLUMNS).eq('organization_id', organizationId), grant, 'forge_assets.location_id')

    if (!includeRetired) query = query.is('forge_assets.retired_at', null)

    return query.order('created_at').order('id')
  }, 'Unable to load cranes')

  return (rows as any[]).map(toCrane).sort((a, b) => a.asset.asset_number.localeCompare(b.asset.asset_number) || a.asset.name.localeCompare(b.asset.name))
}

/** One crane the person may see, or null (also for a bad id or another company's crane). */
export const loadCrane = async (organizationId: string, rights: CraneRights, craneId: string) => {
  if (!isUuid(craneId)) return null
  const { data } = await db().from('forge_cranes').select(CRANE_COLUMNS).eq('organization_id', organizationId).eq('id', craneId).maybeSingle()

  if (!data) return null
  const crane = toCrane(data)

  return rightsAt(rights, crane.asset.location_id).view ? crane : null
}

/** The crane profile on an asset (for the asset page and scans), without a permission check. */
export const craneForAsset = async (organizationId: string, assetId: string) => {
  if (!isUuid(assetId)) return null
  const { data } = await db().from('forge_cranes').select(CRANE_COLUMNS).eq('organization_id', organizationId).eq('asset_id', assetId).maybeSingle()

  return data ? toCrane(data) : null
}

/** Equipment that could be set up as a crane: not retired, not already a crane or a forklift. */
export const assetsWithoutCraneProfile = async (organizationId: string, grant: Grant) => {
  const [assets, cranes, forklifts, machines] = await Promise.all([
    fetchAllRows(
      () => inScope(db().from('forge_assets').select('id, asset_number, name, asset_type, location_id').eq('organization_id', organizationId).is('retired_at', null), grant).order('asset_number').order('id'),
      'Unable to load equipment'
    ),
    fetchAllRows(() => db().from('forge_cranes').select('asset_id').eq('organization_id', organizationId).order('id'), 'Unable to load cranes'),
    fetchAllRows(() => db().from('forge_forklifts').select('asset_id').eq('organization_id', organizationId).order('id'), 'Unable to load forklifts'),
    fetchAllRows(() => db().from('forge_machines').select('asset_id').eq('organization_id', organizationId).order('id'), 'Unable to load machines')
  ])

  const taken = new Set([...(cranes as any[]), ...(forklifts as any[]), ...(machines as any[])].map(row => row.asset_id))

  return (assets as any[])
    .filter(asset => !taken.has(asset.id))
    .map(asset => ({ id: asset.id as string, name: `${asset.asset_number} ${asset.name}`.trim(), assetType: asset.asset_type as string, locationId: asset.location_id as string | null }))
}

/** The latest status change per asset (for out-of-service reasons). */
export const latestStatusChanges = async (organizationId: string, assetIds: string[]) => {
  const latest = new Map<string, { to_status: string; reason: string | null; notes: string | null; source: string; actor_name: string | null; actor_user_id: string | null; changed_at: string }>()

  const { data } = await selectInChunks(assetIds, chunk =>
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
// Inspections and defects
// ---------------------------------------------------------------------------

/** Built-in items plus the company's own. Archived company items only when asked. */
export const loadInspectionItems = async (organizationId: string, { includeArchived = false } = {}) => {
  let query = db()
    .from('forge_crane_inspection_items')
    .select('id, organization_id, item_key, kind, label, crane_groups, critical, allow_na, sort_order, archived_at')
    .or(`organization_id.is.null,organization_id.eq.${organizationId}`)

  if (!includeArchived) query = query.is('archived_at', null)
  const { data } = await query.order('sort_order').order('label')

  return (data || []) as (InspectionItem & { item_key: string | null })[]
}

export const INSPECTION_COLUMNS =
  'id, crane_id, asset_id, location_id, kind, inspected_on, inspector_personnel_id, inspector_name, inspector_company, certificate_number, performed_by_user_id, performed_at, result, answers, notes, took_out_of_service, source, qr_code_id'

export const listInspections = async ({ organizationId, craneId, kind, limit = 100 }: { organizationId: string; craneId?: string; kind?: string; limit?: number }) => {
  let query = db().from('forge_crane_inspections').select(INSPECTION_COLUMNS).eq('organization_id', organizationId)

  if (craneId) query = query.eq('crane_id', craneId)
  if (kind) query = query.eq('kind', kind)
  const { data } = await query.order('inspected_on', { ascending: false }).order('performed_at', { ascending: false }).order('id').limit(limit)

  return (data || []) as any[]
}

/** Inspections across the cranes the person can see, newest first. */
export const listInspectionsInScope = async ({ organizationId, rights, since, kind, result }: { organizationId: string; rights: CraneRights; since?: string; kind?: string; result?: string }) => {
  const grant = viewGrant(rights)

  if (!grant) return []

  return fetchAllRows(() => {
    let query = inScope(db().from('forge_crane_inspections').select(INSPECTION_COLUMNS).eq('organization_id', organizationId), grant)

    if (since) query = query.gte('inspected_on', since)
    if (kind) query = query.eq('kind', kind)
    if (result) query = query.eq('result', result)

    return query.order('inspected_on', { ascending: false }).order('performed_at', { ascending: false }).order('id')
  }, 'Unable to load inspections')
}

export const loadInspection = async (organizationId: string, inspectionId: string) => {
  if (!isUuid(inspectionId)) return null
  const { data } = await db().from('forge_crane_inspections').select(INSPECTION_COLUMNS).eq('organization_id', organizationId).eq('id', inspectionId).maybeSingle()

  return data || null
}

/** The latest shift (frequent) inspection per crane, from the last two weeks. */
export const latestShiftInspections = async (organizationId: string, craneIds: string[]) => {
  const latest = new Map<string, any>()
  const since = new Date(Date.now() - 14 * 86400_000).toISOString()
  const { data } = await selectInChunks(craneIds, chunk =>
    db()
      .from('forge_crane_inspections')
      .select('id, crane_id, kind, inspected_on, performed_at, result, inspector_name, took_out_of_service')
      .eq('organization_id', organizationId)
      .eq('kind', 'frequent')
      .in('crane_id', chunk)
      .gte('performed_at', since)
      .order('performed_at', { ascending: false })
      .order('id')
  )

  for (const row of (data || []) as any[]) if (!latest.has(row.crane_id)) latest.set(row.crane_id, row)

  return latest
}

const DEFECT_COLUMNS =
  'id, crane_id, inspection_id, inspection_item_id, item_label, description, critical, status, reported_by_user_id, reported_by_personnel_id, reported_by_name, reported_at, resolved_by, resolved_at, resolution_note, maintenance_id'

export const listCraneDefects = async ({ organizationId, craneIds, openOnly = false }: { organizationId: string; craneIds?: string[]; openOnly?: boolean }) => {
  const query = (ids?: string[]) => {
    let query = db().from('forge_crane_defects').select(DEFECT_COLUMNS).eq('organization_id', organizationId)

    if (ids) query = query.in('crane_id', ids)
    if (openOnly) query = query.eq('status', 'open')

    return query.order('reported_at', { ascending: false }).order('id')
  }

  const { data } = craneIds
    ? await selectInChunks<any>(craneIds, chunk => query(chunk), byColumns('-reported_at', 'id'))
    : await selectAllPages<any>((from, to) => query().range(from, to))

  return (data || []) as any[]
}

export const loadCraneDefect = async (organizationId: string, defectId: string) => {
  if (!isUuid(defectId)) return null
  const { data } = await db().from('forge_crane_defects').select(DEFECT_COLUMNS).eq('organization_id', organizationId).eq('id', defectId).maybeSingle()

  return data || null
}

// ---------------------------------------------------------------------------
// Rigging
// ---------------------------------------------------------------------------

export const RIGGING_COLUMNS =
  'id, organization_id, location_id, tag_number, item_type, category, description, wll_lb, length_ft, size, grade, manufacturer, serial_number, in_service_on, status, status_reason, status_changed_at, status_changed_by, last_inspected_on, notes, created_by, created_at, updated_at'

export type RiggingItem = {
  id: string
  location_id: string | null
  tag_number: string
  item_type: string
  category: 'sling' | 'hardware' | 'below_hook'
  description: string | null
  wll_lb: number
  length_ft: number | null
  size: string | null
  grade: string | null
  manufacturer: string | null
  serial_number: string | null
  in_service_on: string | null
  status: 'in_service' | 'removed' | 'destroyed'
  status_reason: string | null
  status_changed_at: string | null
  status_changed_by: string | null
  last_inspected_on: string | null
  notes: string | null
  created_at: string
}

const toRigging = (row: any): RiggingItem => ({ ...row, wll_lb: Number(row.wll_lb), length_ft: row.length_ft === null ? null : Number(row.length_ft) })

/** Rigging the person can see (their locations plus shared gear). Destroyed items only when asked. */
export const listRigging = async ({ organizationId, rights, includeDestroyed = false }: { organizationId: string; rights: CraneRights; includeDestroyed?: boolean }) => {
  const grant = viewGrant(rights)

  if (!grant) return [] as RiggingItem[]

  const rows = await fetchAllRows(() => {
    let query = inScopeOrShared(db().from('forge_rigging_items').select(RIGGING_COLUMNS).eq('organization_id', organizationId), grant)

    if (!includeDestroyed) query = query.neq('status', 'destroyed')

    return query.order('tag_number').order('id')
  }, 'Unable to load rigging')

  return (rows as any[]).map(toRigging)
}

export const loadRigging = async (organizationId: string, rights: CraneRights, riggingId: string) => {
  if (!isUuid(riggingId)) return null
  const { data } = await db().from('forge_rigging_items').select(RIGGING_COLUMNS).eq('organization_id', organizationId).eq('id', riggingId).maybeSingle()

  if (!data) return null
  const item = toRigging(data)

  return riggingRightsAt(rights, item.location_id).view ? item : null
}

export const listRiggingInspections = async (organizationId: string, riggingId: string, limit = 100) => {
  const { data } = await db()
    .from('forge_rigging_inspections')
    .select('id, rigging_item_id, inspected_on, inspector_personnel_id, inspector_name, result, findings, notes, removed_from_service, returned_to_service, performed_by_user_id, performed_at')
    .eq('organization_id', organizationId)
    .eq('rigging_item_id', riggingId)
    .order('inspected_on', { ascending: false })
    .order('performed_at', { ascending: false })
    .limit(limit)

  return (data || []) as any[]
}

// ---------------------------------------------------------------------------
// Qualifications
// ---------------------------------------------------------------------------

const QUALIFICATION_COLUMNS =
  'id, organization_id, personnel_id, role, status, crane_types, basis, certifying_body, certificate_number, issued_on, evaluated_on, evaluator_name, evaluator_personnel_id, expires_on, notes, restrictions, qualified_by, qualified_at, suspended_at, suspended_by, suspend_reason, revoked_at, revoked_by, revoke_reason, created_at, updated_at, ' +
  'forge_personnel!forge_crane_qualifications_personnel_id_fkey!inner(id, first_name, last_name, employee_number, location_id)'

export type Qualification = {
  id: string
  personnel_id: string
  role: 'operator' | 'rigger' | 'signal_person'
  status: string
  crane_types: string[] | null
  basis: string
  certifying_body: string | null
  certificate_number: string | null
  issued_on: string | null
  evaluated_on: string | null
  evaluator_name: string | null
  evaluator_personnel_id: string | null
  expires_on: string
  notes: string | null
  restrictions: string | null
  qualified_by: string | null
  qualified_at: string
  suspended_at: string | null
  suspend_reason: string | null
  revoked_at: string | null
  revoke_reason: string | null
  person: { id: string; name: string; employeeNumber: string | null; locationId: string | null }
}

const toQualification = (row: any): Qualification => {
  const { forge_personnel: person, ...rest } = row

  return {
    ...rest,
    person: { id: person.id, name: `${person.first_name} ${person.last_name}`.trim(), employeeNumber: person.employee_number || null, locationId: person.location_id || null }
  }
}

/** Qualifications the person can see (by the qualified person's location). */
export const listQualifications = async ({ organizationId, rights, role }: { organizationId: string; rights: CraneRights; role?: string }) => {
  const grant = viewGrant(rights)

  if (!grant) return [] as Qualification[]

  const rows = await fetchAllRows(() => {
    let query = inScope(db().from('forge_crane_qualifications').select(QUALIFICATION_COLUMNS).eq('organization_id', organizationId), grant, 'forge_personnel.location_id')

    if (role) query = query.eq('role', role)

    return query.order('expires_on').order('id')
  }, 'Unable to load qualifications')

  return (rows as any[]).map(toQualification).sort((a, b) => a.person.name.localeCompare(b.person.name) || a.role.localeCompare(b.role))
}

export const loadQualification = async (organizationId: string, rights: CraneRights, qualificationId: string) => {
  if (!isUuid(qualificationId)) return null
  const { data } = await db().from('forge_crane_qualifications').select(QUALIFICATION_COLUMNS).eq('organization_id', organizationId).eq('id', qualificationId).maybeSingle()

  if (!data) return null
  const qualification = toQualification(data)

  return rightsAt(rights, qualification.person.locationId).view ? qualification : null
}

/** A person's qualifications, without a permission check (for the personnel page and crew pickers). */
export const qualificationsForPerson = async (organizationId: string, personnelId: string) => {
  if (!isUuid(personnelId)) return [] as Qualification[]
  const { data } = await db().from('forge_crane_qualifications').select(QUALIFICATION_COLUMNS).eq('organization_id', organizationId).eq('personnel_id', personnelId).order('role')

  return ((data || []) as any[]).map(toQualification)
}

/** Every qualification in the company, keyed by person then role (for crew pickers). */
export const qualificationIndex = async (organizationId: string) => {
  const rows = await fetchAllRows(
    () => db().from('forge_crane_qualifications').select('id, personnel_id, role, status, crane_types, expires_on').eq('organization_id', organizationId).order('id'),
    'Unable to load qualifications'
  )

  const index = new Map<string, Map<string, { id: string; status: string; crane_types: string[] | null; expires_on: string; role: string }>>()

  for (const row of rows as any[]) {
    if (!index.has(row.personnel_id)) index.set(row.personnel_id, new Map())
    index.get(row.personnel_id)!.set(row.role, row)
  }

  return index
}

/** Why a person can't act in a role (for this crane type, on a date), straight from the database. */
export const qualificationProblem = async (organizationId: string, personnelId: string, role: string, craneType: string | null, on?: string | null) => {
  const { data, error } = await db().rpc('forge_crane_qualification_problem', {
    p_organization_id: organizationId,
    p_personnel_id: personnelId,
    p_role: role,
    p_crane_type: craneType,
    p_on: on || null
  })

  if (error) throw new Error(error.message)

  return (data as string | null) || null
}

// ---------------------------------------------------------------------------
// Lift plans
// ---------------------------------------------------------------------------

export const LIFT_PLAN_COLUMNS =
  'id, organization_id, plan_number, status, crane_id, location_id, title, lift_date, load_description, load_weight_lb, weight_source, rigging_weight_lb, deductions_lb, radius_ft, boom_length_ft, capacity_at_radius_lb, crane_configuration, ground_conditions, wind_limit_mph, exclusion_zone, communication, steps, hazards, multi_crane, personnel_lift, over_occupied, blind_lift, power_line_distance_ft, power_line_measures, other_critical_reason, operator_personnel_id, rigger_personnel_id, signal_personnel_id, director_personnel_id, gross_load_lb, percent_capacity, category, critical_reasons, ' +
  'load_chart_id, secondary_crane_id, secondary_load_chart_id, secondary_radius_ft, secondary_boom_length_ft, secondary_capacity_at_radius_lb, secondary_deductions_lb, primary_share_percent, secondary_operator_personnel_id, primary_gross_lb, secondary_gross_lb, secondary_percent_capacity, ' +
  'personnel_justification, platform_description, platform_rated_capacity_lb, platform_weight_lb, platform_max_occupants, platform_occupants, occupant_weight_lb, platform_gear_weight_lb, proof_test_on, proof_test_load_lb, prelift_meeting_on, prelift_meeting_notes, prelift_meeting_by, trial_lift_on, trial_lift_notes, trial_lift_by, ' +
  'planned_by, submitted_by, submitted_at, approved_by, approved_at, returned_by, returned_at, return_reason, completed_by, completed_at, completion_notes, canceled_by, canceled_at, cancel_reason, created_at, updated_at'

export const listLiftPlans = async ({ organizationId, rights, status, craneId }: { organizationId: string; rights: CraneRights; status?: string; craneId?: string }) => {
  const grant = viewGrant(rights)

  if (!grant) return [] as any[]

  return fetchAllRows(() => {
    let query = inScope(db().from('forge_lift_plans').select(LIFT_PLAN_COLUMNS).eq('organization_id', organizationId), grant)

    if (status) query = query.eq('status', status)

    // Either crane of a tandem lift. The id goes into a filter string, so only a real uuid is used.
    if (craneId) query = isUuid(craneId) ? query.or(`crane_id.eq.${craneId},secondary_crane_id.eq.${craneId}`) : query.eq('crane_id', NO_ROWS)

    return query.order('lift_date', { ascending: false, nullsFirst: true }).order('created_at', { ascending: false }).order('id')
  }, 'Unable to load lift plans')
}

/** One lift plan the person may see. A plan with no crane yet is visible to its planner and company-wide viewers. */
export const loadLiftPlan = async (organizationId: string, rights: CraneRights, planId: string) => {
  if (!isUuid(planId)) return null
  const { data } = await db().from('forge_lift_plans').select(LIFT_PLAN_COLUMNS).eq('organization_id', organizationId).eq('id', planId).maybeSingle()

  if (!data) return null
  if (rightsAt(rights, data.location_id).view || data.planned_by === rights.userId) return data

  return null
}

/** The rigging on a plan with each item's details. */
export const loadLiftPlanRigging = async (organizationId: string, planId: string) => {
  const { data } = await db()
    .from('forge_lift_plan_rigging')
    .select('id, rigging_item_id, hitch, sling_angle_deg, share, sort_order, forge_rigging_items!inner(id, tag_number, item_type, category, wll_lb, status, last_inspected_on, description, length_ft)')
    .eq('organization_id', organizationId)
    .eq('lift_plan_id', planId)
    .order('sort_order')

  return ((data || []) as any[]).map(row => {
    const { forge_rigging_items: item, ...rest } = row

    return { ...rest, item: { ...item, wll_lb: Number(item.wll_lb) } }
  })
}

export type LiftEvaluation = {
  gross_load_lb: number | null
  percent_capacity: number | null
  capacity_lb: number | null
  chart_capacity_lb: number | null
  tandem: boolean
  primary_share_percent: number | null
  primary_gross_lb: number | null
  secondary_gross_lb: number | null
  secondary_capacity_lb: number | null
  secondary_chart_capacity_lb: number | null
  secondary_percent_capacity: number | null
  tandem_max_percent: number
  category: 'standard' | 'critical'
  critical_reasons: string[]
  problems: string[]
  rigging: { rigging_item_id: string; tag_number: string; effective_wll_lb: number; required_lb: number }[]
  legs: number
  personnel_lift?: boolean
  personnel_total_lb?: number | null
  platform_load_lb?: number | null
  proof_test_required_lb?: number | null
  personnel_max_percent?: number
  day_problems?: string[]
}

/** The database's verdict on a lift plan (the authoritative list of problems). */
export const evaluateLiftPlan = async (organizationId: string, planId: string): Promise<LiftEvaluation> => {
  const { data, error } = await db().rpc('forge_lift_plan_evaluate', { p_organization_id: organizationId, p_lift_plan_id: planId })

  if (error) throw new Error(error.message)

  return data as LiftEvaluation
}

// ---------------------------------------------------------------------------
// Load charts
// ---------------------------------------------------------------------------

const CHART_COLUMNS =
  'id, organization_id, crane_id, name, boom_length_ft, counterweight_lb, outriggers, notes, deductions, archived_at, created_by, created_at, updated_by, updated_at, ' +
  'forge_crane_load_chart_points(radius_ft, capacity_lb)'

export type CraneLoadChart = LoadChart & {
  boom_length_ft: number | null
  counterweight_lb: number | null
  outriggers: string | null
  notes: string | null
  archived_at: string | null
  updated_by: string | null
  updated_at: string
}

const decimalOrNull = (value: unknown) => (value === null || value === undefined ? null : Number(value))

const toChart = (row: any): CraneLoadChart => {
  const { forge_crane_load_chart_points: points, ...rest } = row

  return {
    id: rest.id,
    crane_id: rest.crane_id,
    name: rest.name,
    outriggers: rest.outriggers,
    notes: rest.notes,
    archived_at: rest.archived_at,
    updated_by: rest.updated_by,
    updated_at: rest.updated_at,
    boom_length_ft: decimalOrNull(rest.boom_length_ft),
    counterweight_lb: decimalOrNull(rest.counterweight_lb),
    deductions: ((rest.deductions || []) as any[]).map(item => ({ label: String(item?.label || ''), weight_lb: Number(item?.weight_lb) || 0 })),
    points: ((points || []) as any[])
      .map((point): ChartPoint => ({ radius_ft: Number(point.radius_ft), capacity_lb: Number(point.capacity_lb) }))
      .sort((a, b) => a.radius_ft - b.radius_ft)
  }
}

/** The load charts of one or more cranes (current ones first, then by name), with their points. No permission check. */
export const loadCraneCharts = async (organizationId: string, craneIds: string[], { includeArchived = false } = {}) => {
  const ids = [...new Set(craneIds.filter(isUuid))]
  const charts: CraneLoadChart[] = []

  for (const chunk of inChunks(ids)) {
    let query = db().from('forge_crane_load_charts').select(CHART_COLUMNS).eq('organization_id', organizationId).in('crane_id', chunk)

    if (!includeArchived) query = query.is('archived_at', null)
    const { data, error } = await query.order('name').order('id')

    if (error) throw new Error(error.message)
    charts.push(...((data || []) as any[]).map(toChart))
  }

  return charts.sort((a, b) => Number(Boolean(a.archived_at)) - Number(Boolean(b.archived_at)) || a.name.localeCompare(b.name))
}

/** One load chart in the company, or null. The caller checks the crane. */
export const loadCraneChart = async (organizationId: string, chartId: string) => {
  if (!isUuid(chartId)) return null
  const { data } = await db().from('forge_crane_load_charts').select(CHART_COLUMNS).eq('organization_id', organizationId).eq('id', chartId).maybeSingle()

  return data ? toChart(data) : null
}

// ---------------------------------------------------------------------------
// History, incident links, workflow calls
// ---------------------------------------------------------------------------

export const loadActivity = async (filter: { craneId?: string; riggingItemId?: string; qualificationId?: string; liftPlanId?: string }) => {
  let query = db().from('forge_crane_activity').select('id, crane_id, rigging_item_id, qualification_id, lift_plan_id, action, message, actor_user_id, actor_name, metadata, created_at')

  if (filter.craneId) query = query.eq('crane_id', filter.craneId)
  if (filter.riggingItemId) query = query.eq('rigging_item_id', filter.riggingItemId)
  if (filter.qualificationId) query = query.eq('qualification_id', filter.qualificationId)
  if (filter.liftPlanId) query = query.eq('lift_plan_id', filter.liftPlanId)
  const { data } = await query.order('created_at', { ascending: false }).order('id').limit(200)

  return (data || []) as any[]
}

export const loadIncidentLinks = async (organizationId: string, filter: { craneId?: string; riggingItemId?: string; qualificationId?: string; liftPlanId?: string }) => {
  let query = db()
    .from('forge_crane_incident_links')
    .select('id, incident_id, crane_id, rigging_item_id, lift_plan_id, qualification_id, note, created_by, created_at, forge_incidents(incident_number, summary, occurred_at, status)')
    .eq('organization_id', organizationId)

  if (filter.craneId) query = query.eq('crane_id', filter.craneId)
  if (filter.riggingItemId) query = query.eq('rigging_item_id', filter.riggingItemId)
  if (filter.qualificationId) query = query.eq('qualification_id', filter.qualificationId)
  if (filter.liftPlanId) query = query.eq('lift_plan_id', filter.liftPlanId)
  const { data } = await query.order('created_at', { ascending: false })

  return (data || []) as any[]
}

/** Incidents to link, newest first: every one, so an older incident can still be linked. */
export const recentIncidents = async (organizationId: string) => {
  const { data } = await selectAll<any>(
    db()
      .from('forge_incidents')
      .select('id, incident_number, summary, occurred_at, location_id')
      .eq('organization_id', organizationId)
      .order('occurred_at', { ascending: false })
      .order('id')
  )

  return (data || []) as { id: string; incident_number: string; summary: string; occurred_at: string; location_id: string | null }[]
}

/** Run a cranes & rigging workflow function and return its result, or the database's plain-language error. */
export const craneRpc = async <T = unknown>(name: string, params: Record<string, unknown>): Promise<{ data?: T; error?: string; detail?: string }> => {
  const { data, error } = await db().rpc(name, params)

  if (error) return { error: error.message || 'Something went wrong.', detail: error.details || undefined }

  return { data: data as T }
}

// Agent B additions

/** Lift plans the user started that have no crane (so no location) yet; a location-scoped planner still sees their own. */
export const ownUnplacedLiftPlans = async (organizationId: string, userId: string) => {
  const { data } = await db()
    .from('forge_lift_plans')
    .select(LIFT_PLAN_COLUMNS)
    .eq('organization_id', organizationId)
    .eq('planned_by', userId)
    .is('location_id', null)
    .order('created_at', { ascending: false })
    .limit(500)

  return (data || []) as any[]
}
