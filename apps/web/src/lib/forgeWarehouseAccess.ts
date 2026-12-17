import { createServiceRoleClient } from '@repo/supabase/server'

import type { EffectivePermission } from '@/lib/forgeEffectiveAccess'
import { fetchAllRows, inChunks } from '@/lib/forgeFetchAll'
import { selectAllPages, selectInChunks } from '@/lib/forgeInChunks'
import { getTenantScopeAssignments } from '@/lib/forgeScope'
import type { WarehouseSettings } from '@/lib/forgeWarehouseRules'
import { isUuid, normalizeWarehouseSettings } from '@/lib/forgeWarehouseRules'

/**
 * Port slice 24: server-side access to warehouse safety. Everything goes through the service role with the checks made
 * here. Zones, racks, docks and everything under them belong to a location, and every right is checked against it.
 * Every write goes through the database workflow functions (rpc forge_warehouse_*), settings included.
 */

const db = () => createServiceRoleClient() as any

type Access = { effective: EffectivePermission[] }

export type Grant = { locations: string[] | null }

export const WAREHOUSE_KEYS = {
  view: 'warehouse.view',
  report: 'warehouse.report',
  inspect: 'warehouse.inspect',
  manage: 'warehouse.manage'
} as const

export const WAREHOUSE_BUCKET = 'forge-warehouse' as const

type RightName = keyof typeof WAREHOUSE_KEYS

const grantOf = (access: Access, key: string) => access.effective.find(item => item.permissionKey === key && item.allowed) || null

/** What the person can do in warehouse safety, with the locations behind each grant (null = everywhere). */
export const warehouseRights = async (organizationId: string, userId: string, access: Access) => {
  let assigned: string[] | undefined

  const locationsFor = async (grant: EffectivePermission | null): Promise<Grant | null> => {
    if (!grant) return null
    if (grant.scope === 'organization') return { locations: null }
    if (!assigned) assigned = ((await getTenantScopeAssignments({ organizationId, userId })).locationIds || []) as string[]

    return { locations: assigned }
  }

  const entries = await Promise.all(Object.entries(WAREHOUSE_KEYS).map(async ([name, key]) => [name, await locationsFor(grantOf(access, key))] as const))

  return { userId, organizationId, ...(Object.fromEntries(entries) as Record<RightName, Grant | null>) }
}

export type WarehouseRights = Awaited<ReturnType<typeof warehouseRights>>

/** Whether a grant reaches a location. A null location is reached only by a company-wide grant. */
export const covers = (grant: Grant | null, locationId: string | null | undefined) =>
  Boolean(grant) && (grant!.locations === null || (Boolean(locationId) && grant!.locations!.includes(locationId as string)))

export const companyWide = (grant: Grant | null) => Boolean(grant) && grant!.locations === null

/** The flags for one location (view is implied by any of the others). */
export const rightsAt = (rights: WarehouseRights, locationId: string | null | undefined) => {
  const flags = Object.fromEntries((Object.keys(WAREHOUSE_KEYS) as RightName[]).map(name => [name, covers(rights[name], locationId)])) as Record<RightName, boolean>

  return { ...flags, view: (Object.keys(WAREHOUSE_KEYS) as RightName[]).some(name => flags[name]) }
}

export type RightsHere = ReturnType<typeof rightsAt>

/** The widest of the person's grants, for listing. */
export const viewGrant = (rights: WarehouseRights): Grant | null => {
  const grants = (Object.keys(WAREHOUSE_KEYS) as RightName[]).map(name => rights[name]).filter(Boolean) as Grant[]

  if (!grants.length) return null
  if (grants.some(grant => grant.locations === null)) return { locations: null }

  return { locations: [...new Set(grants.flatMap(grant => grant.locations || []))] }
}

const NO_ROWS = '00000000-0000-0000-0000-000000000000'

/** Apply a grant's location list to a query on a column holding a location id. */
export const inScope = (query: any, grant: Grant, column = 'location_id') =>
  grant.locations === null ? query : query.in(column, grant.locations.length ? grant.locations : [NO_ROWS])

/** Locations a grant reaches, from the company's list. */
export const locationsIn = (grant: Grant | null, locations: { id: string; name: string }[]) => (grant ? locations.filter(location => covers(grant, location.id)) : [])

// ---------------------------------------------------------------------------
// Company lookups
// ---------------------------------------------------------------------------

export const companyTimeZone = async (organizationId: string) => {
  const { data } = await db().from('organizations').select('timezone').eq('id', organizationId).maybeSingle()

  return (data?.timezone as string) || 'America/Chicago'
}

export const loadWarehouseSettings = async (organizationId: string): Promise<WarehouseSettings> => {
  const { data } = await db().from('forge_warehouse_settings').select('*').eq('organization_id', organizationId).maybeSingle()

  return normalizeWarehouseSettings(
    data
      ? {
          internal_rack_days: data.internal_rack_days,
          expert_rack_days: data.expert_rack_days,
          amber_repair_days: data.amber_repair_days,
          sprinkler_clearance_in: data.sprinkler_clearance_in,
          esfr_clearance_in: data.esfr_clearance_in,
          reminder_days: data.reminder_days
        }
      : null
  )
}

export const companyLocations = async (organizationId: string) => {
  const { data } = await db().from('locations').select('id, name').eq('organization_id', organizationId).eq('is_active', true).order('name')

  return (data || []) as { id: string; name: string }[]
}

export const locationNames = async (organizationId: string) => {
  const { data } = await db().from('locations').select('id, name').eq('organization_id', organizationId)

  return new Map<string, string>(((data || []) as any[]).map(row => [row.id, row.name]))
}

/** Active personnel, for corrective action owners. */
export const companyPersonnel = async (organizationId: string) => {
  const data = await fetchAllRows(
    () =>
      db()
        .from('forge_personnel')
        .select('id, first_name, last_name, employment_status')
        .eq('organization_id', organizationId)
        .is('archived_at', null)
        .order('last_name')
        .order('id'),
    'Unable to load personnel'
  )

  return data
    .filter((row: any) => !row.employment_status || row.employment_status === 'active')
    .map((row: any) => ({ id: row.id as string, name: `${row.first_name} ${row.last_name}`.trim() }))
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

/** Open corrective actions opened from rack damage or dock checks, at the grant's locations. */
export const openWarehouseCapas = async (organizationId: string, grant: Grant | null) => {
  if (!grant) return [] as { id: string; action_number: string; title: string; status: string; due_at: string | null; source_type: string; source_id: string; location_id: string | null }[]

  const rows = await fetchAllRows(
    () =>
      inScope(
        db()
          .from('forge_corrective_actions')
          .select('id, action_number, title, status, due_at, source_type, source_id, location_id')
          .eq('organization_id', organizationId)
          .in('source_type', ['warehouse_rack_damage', 'warehouse_dock_check'])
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

/** The two walkthrough templates in Inspections (forge_warehouse_ensure_templates), by key. */
export const warehouseTemplates = async (organizationId: string) => {
  const { data } = await db()
    .from('forge_inspection_templates')
    .select('id, template_key, name, is_active')
    .eq('organization_id', organizationId)
    .in('template_key', ['warehouse_housekeeping', 'warehouse_traffic'])
    .order('template_key')

  return (data || []) as { id: string; template_key: string; name: string; is_active: boolean }[]
}

// ---------------------------------------------------------------------------
// Zones
// ---------------------------------------------------------------------------

export const ZONE_COLUMNS =
  'id, organization_id, location_id, name, zone_type, max_stack_height_in, sprinkler_type, sprinkler_deflector_in, floor_load_psf, load_rating_posted, traffic, aisle_width_in, widest_vehicle_in, pedestrian_separation, speed_limit_mph, mirrors_at_intersections, notes, archived_at, created_at, updated_at'

const num = (value: unknown) => (value === null || value === undefined ? null : Number(value))

export type Zone = {
  id: string
  location_id: string
  name: string
  zone_type: string
  max_stack_height_in: number | null
  sprinkler_type: string
  sprinkler_deflector_in: number | null
  floor_load_psf: number | null
  load_rating_posted: boolean
  traffic: string
  aisle_width_in: number | null
  widest_vehicle_in: number | null
  pedestrian_separation: string
  speed_limit_mph: number | null
  mirrors_at_intersections: boolean
  notes: string | null
  archived_at: string | null
  created_at: string
}

const toZone = (row: any): Zone => ({
  ...row,
  max_stack_height_in: num(row.max_stack_height_in),
  sprinkler_deflector_in: num(row.sprinkler_deflector_in),
  floor_load_psf: num(row.floor_load_psf),
  aisle_width_in: num(row.aisle_width_in),
  widest_vehicle_in: num(row.widest_vehicle_in),
  speed_limit_mph: num(row.speed_limit_mph)
})

export const listZones = async ({ organizationId, grant, locationId, includeArchived = false }: { organizationId: string; grant: Grant | null; locationId?: string | null; includeArchived?: boolean }) => {
  if (!grant) return [] as Zone[]

  const rows = await fetchAllRows(() => {
    let query = inScope(db().from('forge_warehouse_zones').select(ZONE_COLUMNS).eq('organization_id', organizationId), grant)

    if (locationId) query = query.eq('location_id', locationId)
    if (!includeArchived) query = query.is('archived_at', null)

    return query.order('name').order('id')
  }, 'Unable to load zones')

  return (rows as any[]).map(toZone)
}

export const loadZone = async (organizationId: string, zoneId: string) => {
  if (!isUuid(zoneId)) return null
  const { data } = await db().from('forge_warehouse_zones').select(ZONE_COLUMNS).eq('organization_id', organizationId).eq('id', zoneId).maybeSingle()

  return data ? toZone(data) : null
}

export type ZoneProblem = { zone_id: string; location_id: string; code: string; message: string }

/** forge_warehouse_zone_problems: traffic, sprinkler clearance and mezzanine problems, for one zone or all. */
export const zoneProblemsFromDb = async (organizationId: string, zoneId?: string | null) => {
  const { data, error } = await db().rpc('forge_warehouse_zone_problems', { p_organization_id: organizationId, p_zone_id: zoneId || null })

  if (error) throw new Error(error.message)

  return (data || []) as ZoneProblem[]
}

// ---------------------------------------------------------------------------
// Racks
// ---------------------------------------------------------------------------

export const RACK_COLUMNS =
  'id, organization_id, rack_number, location_id, zone_id, label, rack_type, manufacturer, bays, levels, beam_capacity_lb, bay_capacity_lb, top_of_storage_in, flue_space_in, load_plaque_posted, anchored, column_protection, end_of_aisle_guards, installed_on, last_internal_on, last_expert_on, status, removed_note, notes, created_by, created_at, updated_at'

export type Rack = {
  id: string
  rack_number: string
  location_id: string
  zone_id: string | null
  label: string
  rack_type: string
  manufacturer: string | null
  bays: number | null
  levels: number | null
  beam_capacity_lb: number | null
  bay_capacity_lb: number | null
  top_of_storage_in: number | null
  flue_space_in: number | null
  load_plaque_posted: boolean
  anchored: boolean
  column_protection: boolean
  end_of_aisle_guards: boolean
  installed_on: string | null
  last_internal_on: string | null
  last_expert_on: string | null
  status: string
  removed_note: string | null
  notes: string | null
  created_at: string
  updated_at: string
}

const toRack = (row: any): Rack => ({
  ...row,
  beam_capacity_lb: num(row.beam_capacity_lb),
  bay_capacity_lb: num(row.bay_capacity_lb),
  top_of_storage_in: num(row.top_of_storage_in),
  flue_space_in: num(row.flue_space_in)
})

/** Racks at the grant's locations; removed racks only when asked. */
export const listRacks = async ({
  organizationId,
  grant,
  locationId,
  zoneId,
  status,
  includeRemoved = false
}: {
  organizationId: string
  grant: Grant | null
  locationId?: string | null
  zoneId?: string | null
  status?: string | null
  includeRemoved?: boolean
}) => {
  if (!grant) return [] as Rack[]

  const rows = await fetchAllRows(() => {
    let query = inScope(db().from('forge_warehouse_racks').select(RACK_COLUMNS).eq('organization_id', organizationId), grant)

    if (locationId) query = query.eq('location_id', locationId)
    if (zoneId) query = query.eq('zone_id', zoneId)
    if (status) query = query.eq('status', status)
    else if (!includeRemoved) query = query.neq('status', 'removed')

    return query.order('rack_number').order('id')
  }, 'Unable to load racks')

  return (rows as any[]).map(toRack)
}

/** One rack (any status) in this company, without a permission check. */
export const loadRack = async (organizationId: string, rackId: string) => {
  if (!isUuid(rackId)) return null
  const { data } = await db().from('forge_warehouse_racks').select(RACK_COLUMNS).eq('organization_id', organizationId).eq('id', rackId).maybeSingle()

  return data ? toRack(data) : null
}

export type RackStanding = {
  rack_id: string
  location_id: string
  status: string
  internal_due_on: string
  expert_due_on: string
  open_red: number
  open_amber: number
  amber_overdue: number
  red_not_offloaded: number
  problems: string[]
}

/** forge_warehouse_rack_standing rows, one per rack, read past the 1,000-row cap (it applies to function results too). */
export const rackStandingRows = (organizationId: string, rackId?: string | null) =>
  selectAllPages<any>((from, to) => db().rpc('forge_warehouse_rack_standing', { p_organization_id: organizationId, p_rack_id: rackId || null }).order('rack_id').range(from, to))

/** forge_warehouse_rack_standing by rack id (every rack not removed, or one). */
export const rackStandingFromDb = async (organizationId: string, rackId?: string | null) => {
  const { data, error } = await rackStandingRows(organizationId, rackId)

  if (error) throw new Error(error.message)

  return new Map<string, RackStanding>(((data || []) as any[]).map(row => [row.rack_id, { ...row, problems: row.problems || [] }]))
}

// ---------------------------------------------------------------------------
// Damage and inspections
// ---------------------------------------------------------------------------

export const DAMAGE_COLUMNS =
  'id, rack_id, inspection_id, bay, level, component, measurement_kind, measurement_mm, span_mm, severity, description, photo_paths, reported_via, reported_by_user_id, reporter_name, reported_on, repair_due_on, status, offloaded_at, offloaded_by, offload_note, repaired_at, repaired_by, repair_note, capa_id, cause, forklift_id, created_at'

export type Damage = {
  id: string
  rack_id: string
  inspection_id: string | null
  bay: string | null
  level: string | null
  component: string
  measurement_kind: string
  measurement_mm: number | null
  span_mm: number | null
  severity: 'green' | 'amber' | 'red'
  description: string
  photo_paths: string[]
  reported_via: string
  reported_by_user_id: string | null
  reporter_name: string | null
  reported_on: string
  repair_due_on: string | null
  status: string
  offloaded_at: string | null
  offloaded_by: string | null
  offload_note: string | null
  repaired_at: string | null
  repaired_by: string | null
  repair_note: string | null
  capa_id: string | null

  /** Slice 24d: what caused it, and the forklift for a forklift impact. */
  cause: string
  forklift_id: string | null
  created_at: string
}

const toDamage = (row: any): Damage => ({ ...row, measurement_mm: num(row.measurement_mm), span_mm: num(row.span_mm), photo_paths: row.photo_paths || [] })

/** Damage on some racks (or the whole company), newest first. Callers scope by rack. */
export const listDamage = async ({ organizationId, rackIds, openOnly = false, since }: { organizationId: string; rackIds?: string[]; openOnly?: boolean; since?: string }) => {
  const run = (ids?: string[]) =>
    fetchAllRows(() => {
      let query = db().from('forge_warehouse_rack_damage').select(DAMAGE_COLUMNS).eq('organization_id', organizationId)

      if (ids) query = query.in('rack_id', ids)
      if (openOnly) query = query.eq('status', 'open')
      if (since) query = query.gte('reported_on', since)

      return query.order('created_at', { ascending: false }).order('id')
    }, 'Unable to load rack damage')

  if (!rackIds) return ((await run()) as any[]).map(toDamage)
  const rows: Damage[] = []

  for (const chunk of inChunks([...new Set(rackIds)])) rows.push(...((await run(chunk)) as any[]).map(toDamage))

  return rows
}

/** Slice 24d: damage a forklift caused (any rack in the company), newest first. Callers check the forklift's access. */
export const listForkliftDamage = async (organizationId: string, forkliftId: string, limit = 100) => {
  if (!isUuid(forkliftId)) return [] as Damage[]

  const { data, error } = await db()
    .from('forge_warehouse_rack_damage')
    .select(DAMAGE_COLUMNS)
    .eq('organization_id', organizationId)
    .eq('forklift_id', forkliftId)
    .order('reported_on', { ascending: false })
    .order('created_at', { ascending: false })
    .limit(limit)

  if (error) throw new Error('Unable to load rack damage: ' + error.message)

  return ((data || []) as any[]).map(toDamage)
}

/** Slice 24d: the rack damage a forklift caused on racks the grant reaches, with each rack, for the forklift's page. */
export const forkliftRackDamage = async (organizationId: string, forkliftId: string, grant: Grant | null) => {
  if (!grant) return []
  const damage = await listForkliftDamage(organizationId, forkliftId)
  const ids = [...new Set(damage.map(item => item.rack_id))]

  if (!ids.length) return []
  const { data, error } = await db().from('forge_warehouse_racks').select('id, rack_number, label, location_id').eq('organization_id', organizationId).in('id', ids)

  if (error) throw new Error('Unable to load racks: ' + error.message)
  const racks = new Map(((data || []) as { id: string; rack_number: string; label: string; location_id: string }[]).map(rack => [rack.id, rack]))

  return damage.flatMap(item => {
    const rack = racks.get(item.rack_id)

    return rack && covers(grant, rack.location_id) ? [{ damage: item, rack }] : []
  })
}

export type ForkliftChoice = { id: string; name: string; locationId: string | null }

/**
 * Slice 24d: the company's forklifts (slice 19, not retired) for the damage forms, as "asset number name". Those at
 * locationId come first.
 */
export const companyForklifts = async (organizationId: string, locationId?: string | null, includeIds: (string | null | undefined)[] = []) => {
  // .limit(2000) alone stopped at max_rows (1,000); read page by page and keep the 2,000 cap.
  const data = (
    await fetchAllRows(
      () => db().from('forge_forklifts').select('id, forge_assets!inner(asset_number, name, location_id, retired_at)').eq('organization_id', organizationId).order('id'),
      'Unable to load forklifts'
    )
  ).slice(0, 2000)
  const keep = new Set(includeIds.filter(Boolean) as string[])

  return (data as any[])
    .filter(row => !row.forge_assets?.retired_at || keep.has(row.id))
    .map(row => ({ id: row.id as string, name: `${row.forge_assets.asset_number} ${row.forge_assets.name}`.trim(), locationId: (row.forge_assets.location_id as string | null) ?? null }))
    .sort((a, b) => Number(b.locationId === locationId) - Number(a.locationId === locationId) || a.name.localeCompare(b.name)) as ForkliftChoice[]
}

export const loadDamage = async (organizationId: string, damageId: string) => {
  if (!isUuid(damageId)) return null
  const { data } = await db().from('forge_warehouse_rack_damage').select(DAMAGE_COLUMNS).eq('organization_id', organizationId).eq('id', damageId).maybeSingle()

  return data ? toDamage(data) : null
}

export const INSPECTION_COLUMNS = 'id, rack_id, kind, inspected_on, inspector_user_id, inspector_name, checklist, result, notes, created_by, created_at'

export const listRackInspections = async (organizationId: string, rackId: string, limit = 50) => {
  const { data } = await db()
    .from('forge_warehouse_rack_inspections')
    .select(INSPECTION_COLUMNS)
    .eq('organization_id', organizationId)
    .eq('rack_id', rackId)
    .order('inspected_on', { ascending: false })
    .order('created_at', { ascending: false })
    .limit(limit)

  return (data || []) as any[]
}

export const loadRackInspection = async (organizationId: string, inspectionId: string) => {
  if (!isUuid(inspectionId)) return null
  const { data } = await db().from('forge_warehouse_rack_inspections').select(INSPECTION_COLUMNS).eq('organization_id', organizationId).eq('id', inspectionId).maybeSingle()

  return data || null
}

// ---------------------------------------------------------------------------
// Docks and dock checks
// ---------------------------------------------------------------------------

export const DOCK_COLUMNS = 'id, organization_id, location_id, zone_id, door_number, leveler_type, plate_capacity_lb, restraint, has_lights, has_signal_light, status, notes, archived_at, created_at, updated_at'

export type Dock = {
  id: string
  location_id: string
  zone_id: string | null
  door_number: string
  leveler_type: string
  plate_capacity_lb: number | null
  restraint: string
  has_lights: boolean
  has_signal_light: boolean
  status: string
  notes: string | null
  archived_at: string | null
  created_at: string
}

const toDock = (row: any): Dock => ({ ...row, plate_capacity_lb: num(row.plate_capacity_lb) })

export const listDocks = async ({ organizationId, grant, locationId }: { organizationId: string; grant: Grant | null; locationId?: string | null }) => {
  if (!grant) return [] as Dock[]

  const rows = await fetchAllRows(() => {
    let query = inScope(db().from('forge_warehouse_docks').select(DOCK_COLUMNS).eq('organization_id', organizationId).is('archived_at', null), grant)

    if (locationId) query = query.eq('location_id', locationId)

    return query.order('door_number').order('id')
  }, 'Unable to load docks')

  return (rows as any[]).map(toDock)
}

export const loadDock = async (organizationId: string, dockId: string) => {
  if (!isUuid(dockId)) return null
  const { data } = await db().from('forge_warehouse_docks').select(DOCK_COLUMNS).eq('organization_id', organizationId).eq('id', dockId).maybeSingle()

  return data ? toDock(data) : null
}

export const DOCK_CHECK_COLUMNS =
  'id, dock_id, check_number, checked_at, checked_by_user_id, operation, carrier, trailer_number, tractor_attached, heaviest_load_lb, answers, result, problems, notes, released_at, released_by, capa_id, created_at'

export type DockCheck = {
  id: string
  dock_id: string
  check_number: string
  checked_at: string
  checked_by_user_id: string | null
  operation: string
  carrier: string | null
  trailer_number: string
  tractor_attached: boolean
  heaviest_load_lb: number | null
  answers: Record<string, string>
  result: 'safe' | 'unsafe'
  problems: string[]
  notes: string | null
  released_at: string | null
  released_by: string | null
  capa_id: string | null
}

const toCheck = (row: any): DockCheck => ({ ...row, heaviest_load_lb: num(row.heaviest_load_lb), answers: row.answers || {}, problems: row.problems || [] })

/** Dock checks for some docks, newest first. `atDock`: not released yet. */
export const listDockChecks = async ({
  organizationId,
  dockIds,
  unsafeOnly = false,
  atDock = false,
  limit
}: {
  organizationId: string
  dockIds: string[]
  unsafeOnly?: boolean
  atDock?: boolean
  limit?: number
}) => {
  // Without a limit each slice of docks is read page by page; with one, each slice takes its newest `limit` and the
  // joined rows are cut to `limit` again.
  const { data, error } = await selectInChunks<any>(dockIds, chunk => {
    let query = db().from('forge_warehouse_dock_checks').select(DOCK_CHECK_COLUMNS).eq('organization_id', organizationId).in('dock_id', chunk)

    if (unsafeOnly) query = query.eq('result', 'unsafe')
    if (atDock) query = query.is('released_at', null)
    query = query.order('checked_at', { ascending: false }).order('id')

    return limit ? query.limit(limit) : query
  })

  if (error) throw new Error(error.message)
  const rows = ((data || []) as any[]).map(toCheck).sort((a, b) => b.checked_at.localeCompare(a.checked_at))

  return limit ? rows.slice(0, limit) : rows
}

export const loadDockCheck = async (organizationId: string, checkId: string) => {
  if (!isUuid(checkId)) return null
  const { data } = await db().from('forge_warehouse_dock_checks').select(DOCK_CHECK_COLUMNS).eq('organization_id', organizationId).eq('id', checkId).maybeSingle()

  return data ? toCheck(data) : null
}

// ---------------------------------------------------------------------------
// History, QR codes and workflow calls
// ---------------------------------------------------------------------------

/** Activity for a rack (its own rows and its damage) or for one subject, newest first. */
export const loadActivity = async (organizationId: string, filter: { rackId?: string; subjectKind?: string; subjectIds?: string[] }) => {
  let query = db().from('forge_warehouse_activity').select('id, subject_kind, subject_id, rack_id, action, message, actor_user_id, metadata, created_at').eq('organization_id', organizationId)

  if (filter.rackId) query = query.eq('rack_id', filter.rackId)
  if (filter.subjectKind) query = query.eq('subject_kind', filter.subjectKind)
  if (filter.subjectIds) query = query.in('subject_id', filter.subjectIds.length ? filter.subjectIds : [NO_ROWS])
  const { data } = await query.order('created_at', { ascending: false }).order('id').limit(200)

  return (data || []) as any[]
}

/** The QR codes on a rack or a dock door (not archived). */
export const warehouseQrCodes = async (organizationId: string, targetType: 'warehouse_rack' | 'warehouse_dock', targetId: string) => {
  const { data, error } = await db()
    .from('forge_qr_codes')
    .select('id, qr_number, name, token, status, access_mode, scan_count, last_scanned_at')
    .eq('organization_id', organizationId)
    .eq('target_type', targetType)
    .eq('target_id', targetId)
    .neq('status', 'archived')
    .is('archived_at', null)
    .order('qr_number')

  if (error) throw new Error('Unable to load QR codes: ' + error.message)

  return (data || []) as { id: string; qr_number: string; name: string; token: string; status: string; access_mode: string; scan_count: number; last_scanned_at: string | null }[]
}

/** Run a warehouse safety workflow function and return its result, or the database's plain-language error. */
export const warehouseRpc = async <T = unknown>(name: string, params: Record<string, unknown>): Promise<{ data?: T; error?: string }> => {
  const { data, error } = await db().rpc(name, params)

  if (error) return { error: error.message || 'Something went wrong.' }

  return { data: data as T }
}
