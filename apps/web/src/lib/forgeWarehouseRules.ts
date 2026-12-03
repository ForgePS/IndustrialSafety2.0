/**
 * Warehouse Safety rules (port slice 24), shared by the pages and mirrored by
 * supabase/migrations/20261202100000_s24_warehouse_safety.sql. The database is the authority; these give the same
 * answers in the form as you type.
 */

// ---------------------------------------------------------------------------
// Labels
// ---------------------------------------------------------------------------

export const ZONE_TYPES = ['racking', 'bulk_storage', 'dock', 'staging', 'aisle', 'battery_charging', 'mezzanine', 'cold_storage', 'yard', 'other'] as const
export type ZoneType = (typeof ZONE_TYPES)[number]
export const ZONE_TYPE_LABELS: Record<ZoneType, string> = {
  racking: 'Racking',
  bulk_storage: 'Bulk floor storage',
  dock: 'Loading dock',
  staging: 'Staging',
  aisle: 'Aisle / traffic',
  battery_charging: 'Battery charging',
  mezzanine: 'Mezzanine',
  cold_storage: 'Cold storage',
  yard: 'Yard',
  other: 'Other'
}

export const SPRINKLER_TYPES = ['standard', 'esfr', 'in_rack', 'none'] as const
export type SprinklerType = (typeof SPRINKLER_TYPES)[number]
export const SPRINKLER_TYPE_LABELS: Record<SprinklerType, string> = { standard: 'Standard spray', esfr: 'ESFR', in_rack: 'In-rack', none: 'None' }

export const TRAFFIC = ['none', 'one_way', 'two_way'] as const
export type Traffic = (typeof TRAFFIC)[number]
export const TRAFFIC_LABELS: Record<Traffic, string> = { none: 'No vehicles', one_way: 'One-way vehicle traffic', two_way: 'Two-way vehicle traffic' }

export const PEDESTRIAN_SEPARATION = ['none', 'marked', 'barrier', 'pedestrian_free'] as const
export type PedestrianSeparation = (typeof PEDESTRIAN_SEPARATION)[number]
export const PEDESTRIAN_SEPARATION_LABELS: Record<PedestrianSeparation, string> = {
  none: 'None',
  marked: 'Marked walkways',
  barrier: 'Physical barriers',
  pedestrian_free: 'No pedestrians allowed'
}

export const RACK_TYPES = ['selective', 'drive_in', 'push_back', 'pallet_flow', 'carton_flow', 'cantilever', 'mezzanine', 'other'] as const
export type RackType = (typeof RACK_TYPES)[number]
export const RACK_TYPE_LABELS: Record<RackType, string> = {
  selective: 'Selective pallet rack',
  drive_in: 'Drive-in / drive-through',
  push_back: 'Push-back',
  pallet_flow: 'Pallet flow',
  carton_flow: 'Carton flow',
  cantilever: 'Cantilever',
  mezzanine: 'Rack-supported mezzanine',
  other: 'Other'
}

export const RACK_STATUSES = ['in_service', 'restricted', 'out_of_service', 'removed'] as const
export type RackStatus = (typeof RACK_STATUSES)[number]
export const RACK_STATUS_LABELS: Record<RackStatus, string> = {
  in_service: 'In service',
  restricted: 'Restricted (amber damage)',
  out_of_service: 'Out of service (red damage)',
  removed: 'Removed'
}

export const COMPONENTS = ['upright', 'beam', 'brace', 'base_plate', 'anchor', 'beam_connector', 'safety_lock', 'decking', 'column_protector', 'other'] as const
export type Component = (typeof COMPONENTS)[number]
export const COMPONENT_LABELS: Record<Component, string> = {
  upright: 'Upright',
  beam: 'Beam',
  brace: 'Frame brace',
  base_plate: 'Base plate',
  anchor: 'Floor anchor',
  beam_connector: 'Beam connector',
  safety_lock: 'Beam safety lock',
  decking: 'Decking / pallet support',
  column_protector: 'Column protector',
  other: 'Other'
}

export const MEASUREMENT_KINDS = ['none', 'upright_front', 'upright_side', 'beam_loaded', 'beam_residual'] as const
export type MeasurementKind = (typeof MEASUREMENT_KINDS)[number]
export const MEASUREMENT_KIND_LABELS: Record<MeasurementKind, string> = {
  none: 'No measurement',
  upright_front: 'Upright bend, front face (mm over 1 m)',
  upright_side: 'Upright bend, side (mm over 1 m)',
  beam_loaded: 'Beam deflection under load (mm)',
  beam_residual: 'Beam set after unloading (mm)'
}

export const SEVERITIES = ['green', 'amber', 'red'] as const
export type Severity = (typeof SEVERITIES)[number]
export const SEVERITY_LABELS: Record<Severity, string> = {
  green: 'Green: record and recheck',
  amber: 'Amber: repair within the repair window',
  red: 'Red: offload now and isolate'
}

export const LEVELER_TYPES = ['none', 'mechanical', 'hydraulic', 'air_powered', 'edge_of_dock', 'portable_plate'] as const
export type LevelerType = (typeof LEVELER_TYPES)[number]
export const LEVELER_TYPE_LABELS: Record<LevelerType, string> = {
  none: 'None (trailer at dock height)',
  mechanical: 'Mechanical leveler',
  hydraulic: 'Hydraulic leveler',
  air_powered: 'Air-powered leveler',
  edge_of_dock: 'Edge-of-dock leveler',
  portable_plate: 'Portable dock plate or board'
}

export const RESTRAINTS = ['vehicle_restraint', 'wheel_chocks', 'both'] as const
export type Restraint = (typeof RESTRAINTS)[number]
export const RESTRAINT_LABELS: Record<Restraint, string> = { vehicle_restraint: 'Vehicle restraint', wheel_chocks: 'Wheel chocks', both: 'Vehicle restraint and wheel chocks' }

export const DOCK_OPERATIONS = ['loading', 'unloading', 'live_load', 'drop_trailer'] as const
export type DockOperation = (typeof DOCK_OPERATIONS)[number]
export const DOCK_OPERATION_LABELS: Record<DockOperation, string> = { loading: 'Loading', unloading: 'Unloading', live_load: 'Live load (driver waiting)', drop_trailer: 'Drop trailer' }

/** Rack inspection checklist (internal and expert). A 'no' needs a damage or problem entry. */
export const WAREHOUSE_RACK_CHECKLIST = [
  { key: 'plaque', label: 'Load capacity plaque posted and legible', cite: 'ANSI MH16.1' },
  { key: 'plumb', label: 'Uprights plumb, not bent, twisted or torn', cite: 'SEMA / RMI' },
  { key: 'beams', label: 'Beams straight, seated and not overloaded', cite: 'ANSI MH16.1' },
  { key: 'locks', label: 'Beam safety locks in every connector', cite: 'ANSI MH16.1' },
  { key: 'anchors', label: 'Base plates anchored, anchors tight and complete', cite: 'ANSI MH16.1' },
  { key: 'braces', label: 'Frame bracing complete and undamaged', cite: 'SEMA / RMI' },
  { key: 'decking', label: 'Decking, pallet supports and row spacers in place', cite: 'RMI' },
  { key: 'loads', label: 'Loads within the plaque, square on the beams, pallets sound', cite: '1910.176(b)' },
  { key: 'flue', label: 'Flue spaces open', cite: 'NFPA 13' },
  { key: 'protection', label: 'Column protectors and end-of-aisle guards undamaged', cite: 'RMI' }
] as const

export type Answer = 'yes' | 'no' | 'na'

/** Dock check items; `when` says which docks or trailers ask them. */
export const WAREHOUSE_DOCK_CHECKLIST = [
  { key: 'restraint', label: 'Vehicle restraint engaged or wheels chocked', cite: '1910.178(k)(1)', when: 'always' },
  { key: 'trailer_floor', label: 'Trailer floor sound (no holes, rot or soft spots)', cite: '1910.178(k)(2)', when: 'always' },
  { key: 'trailer_jack', label: 'Jack or stand under the nose of the uncoupled trailer', cite: '1910.178(k)(3)', when: 'uncoupled' },
  { key: 'plate_secured', label: 'Dock plate or leveler secured and lip fully on the trailer', cite: '1910.30(a)', when: 'leveler' },
  { key: 'leveler_ok', label: 'Leveler working and undamaged', cite: '1910.30(a)', when: 'leveler' },
  { key: 'lights', label: 'Trailer interior lit', cite: '1910.178(h)', when: 'lights' },
  { key: 'area_clear', label: 'Dock area clear of people and obstructions', cite: '1910.176(a)', when: 'always' }
] as const

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

export const DEFAULT_WAREHOUSE_SETTINGS = {
  internal_rack_days: 30,
  expert_rack_days: 365,
  amber_repair_days: 28,
  sprinkler_clearance_in: 18,
  esfr_clearance_in: 36,
  reminder_days: 14
}
export type WarehouseSettings = typeof DEFAULT_WAREHOUSE_SETTINGS

const SETTING_RANGES: Record<keyof WarehouseSettings, [number, number, string]> = {
  internal_rack_days: [7, 90, 'Internal rack inspection'],
  expert_rack_days: [90, 730, 'Expert rack inspection'],
  amber_repair_days: [1, 90, 'Amber repair window'],
  sprinkler_clearance_in: [12, 60, 'Sprinkler clearance'],
  esfr_clearance_in: [18, 60, 'ESFR clearance'],
  reminder_days: [1, 60, 'Reminder window']
}

export const warehouseSettingsProblems = (settings: Partial<WarehouseSettings>) =>
  (Object.keys(SETTING_RANGES) as (keyof WarehouseSettings)[]).flatMap(key => {
    const [min, max, label] = SETTING_RANGES[key]
    const value = settings[key]

    return Number.isInteger(value) && (value as number) >= min && (value as number) <= max ? [] : [`${label} must be a whole number from ${min} to ${max}.`]
  })

export const normalizeWarehouseSettings = (row: Partial<WarehouseSettings> | null | undefined): WarehouseSettings => ({ ...DEFAULT_WAREHOUSE_SETTINGS, ...(row ?? {}) })

// ---------------------------------------------------------------------------
// Grading and checks (mirror the SQL)
// ---------------------------------------------------------------------------

/** forge_warehouse_damage_grade. */
export const damageGrade = (kind: MeasurementKind, mm: number | null | undefined, spanMm?: number | null): Severity | null => {
  if (mm === null || mm === undefined || !Number.isFinite(mm) || mm < 0) return null
  if (kind === 'upright_front') return mm <= 5 ? 'green' : mm <= 10 ? 'amber' : 'red'
  if (kind === 'upright_side') return mm <= 3 ? 'green' : mm <= 6 ? 'amber' : 'red'
  if (kind === 'beam_loaded' && spanMm && spanMm > 0) return mm <= spanMm / 180 ? 'green' : 'red'
  if (kind === 'beam_residual' && spanMm && spanMm > 0) return mm <= spanMm / 900 ? 'green' : 'amber'

  return null
}

const RANK: Record<Severity, number> = { green: 0, amber: 1, red: 2 }

/** The grade that is stored: a measurement sets it, the inspector may only make it worse. */
export const effectiveSeverity = (chosen: Severity | null | undefined, kind: MeasurementKind, mm?: number | null, spanMm?: number | null): Severity | null => {
  const measured = damageGrade(kind, mm, spanMm)

  if (!measured) return chosen ?? null
  if (!chosen) return measured

  return RANK[chosen] >= RANK[measured] ? chosen : measured
}

export const repairDueOn = (severity: Severity, reportedOn: string, settings: WarehouseSettings = DEFAULT_WAREHOUSE_SETTINGS) => {
  if (severity === 'green') return null
  if (severity === 'red') return reportedOn

  return addDays(reportedOn, settings.amber_repair_days)
}

export type DamageInput = {
  component?: string | null
  measurement_kind?: MeasurementKind | null
  measurement_mm?: number | null
  span_mm?: number | null
  severity?: Severity | null
  description?: string | null
}

export const damageProblems = (item: DamageInput) => {
  const problems: string[] = []
  const kind = item.measurement_kind ?? 'none'

  if (kind !== 'none' && (item.measurement_mm === null || item.measurement_mm === undefined)) problems.push('Give the measurement in mm.')
  if ((kind === 'beam_loaded' || kind === 'beam_residual') && !item.span_mm) problems.push('Give the beam span in mm to grade its deflection.')
  if (!effectiveSeverity(item.severity ?? null, kind, item.measurement_mm, item.span_mm)) problems.push('Grade the damage green, amber or red.')
  if (!item.description?.trim()) problems.push('Describe the damage.')

  return problems
}

/** forge_warehouse_aisle_needed. */
export const aisleNeeded = (traffic: Traffic, widestIn: number | null | undefined) => {
  if (!widestIn || widestIn <= 0 || traffic === 'none') return null

  return traffic === 'one_way' ? widestIn + 36 : widestIn * 2 + 36
}

const inches = (value: number) => String(Number(value.toFixed(2)))

export type ZoneLike = {
  zone_type: ZoneType
  traffic: Traffic
  aisle_width_in?: number | null
  widest_vehicle_in?: number | null
  pedestrian_separation: PedestrianSeparation
  speed_limit_mph?: number | null
  mirrors_at_intersections?: boolean
  max_stack_height_in?: number | null
  sprinkler_type: SprinklerType
  sprinkler_deflector_in?: number | null
  load_rating_posted?: boolean
}

export const clearanceNeeded = (type: SprinklerType, settings: WarehouseSettings = DEFAULT_WAREHOUSE_SETTINGS) => (type === 'esfr' ? settings.esfr_clearance_in : settings.sprinkler_clearance_in)

/** forge_warehouse_zone_problems, same order and words. */
export const zoneProblems = (zone: ZoneLike, settings: WarehouseSettings = DEFAULT_WAREHOUSE_SETTINGS) => {
  const problems: { code: string; message: string }[] = []
  const needed = aisleNeeded(zone.traffic, zone.widest_vehicle_in)

  if (needed !== null && zone.aisle_width_in && zone.aisle_width_in < needed) {
    problems.push({
      code: 'aisle_width',
      message: `Aisle is ${inches(zone.aisle_width_in)} in wide; ${zone.traffic.replace('_', '-')} traffic with a ${inches(zone.widest_vehicle_in as number)} in vehicle needs ${inches(needed)} in.`
    })
  }

  if (zone.traffic !== 'none' && zone.pedestrian_separation === 'none') problems.push({ code: 'pedestrian_separation', message: 'Vehicles share this zone with people but there are no marked walkways or barriers.' })
  if (zone.traffic !== 'none' && !zone.speed_limit_mph) problems.push({ code: 'speed_limit', message: 'No speed limit is set for vehicle traffic.' })
  if (zone.traffic === 'two_way' && !zone.mirrors_at_intersections) problems.push({ code: 'mirrors', message: 'Two-way traffic without mirrors at intersections.' })
  const clearance = clearanceNeeded(zone.sprinkler_type, settings)

  if (zone.sprinkler_type !== 'none' && zone.max_stack_height_in && zone.sprinkler_deflector_in && zone.sprinkler_deflector_in - zone.max_stack_height_in < clearance) {
    problems.push({
      code: 'sprinkler_clearance',
      message: `Storage up to ${inches(zone.max_stack_height_in)} in leaves ${inches(zone.sprinkler_deflector_in - zone.max_stack_height_in)} in below the sprinklers; at least ${clearance} in is needed.`
    })
  }

  if (zone.zone_type === 'mezzanine' && !zone.load_rating_posted) problems.push({ code: 'load_rating', message: 'The mezzanine has no posted load rating.' })

  return problems
}

export type RackLike = {
  rack_type: RackType
  beam_capacity_lb?: number | null
  bay_capacity_lb?: number | null
  top_of_storage_in?: number | null
  flue_space_in?: number | null
  load_plaque_posted?: boolean
  anchored?: boolean
}

/** Set-up problems a rack form can show before saving (the standing adds due dates and damage). */
export const rackSetupProblems = (rack: RackLike, zone?: Pick<ZoneLike, 'sprinkler_type' | 'sprinkler_deflector_in'> | null, settings: WarehouseSettings = DEFAULT_WAREHOUSE_SETTINGS) => {
  const problems: string[] = []

  if (!rack.load_plaque_posted) problems.push('No load capacity plaque posted.')
  if (!rack.anchored && rack.rack_type !== 'cantilever' && rack.rack_type !== 'carton_flow') problems.push('Uprights are not anchored to the floor.')
  if (!rack.beam_capacity_lb && rack.rack_type !== 'cantilever' && rack.rack_type !== 'mezzanine') problems.push('Beam capacity is not recorded.')

  if (rack.flue_space_in !== null && rack.flue_space_in !== undefined && rack.flue_space_in < 3 && ['selective', 'push_back', 'pallet_flow', 'drive_in'].includes(rack.rack_type)) {
    problems.push('Flue space is under 3 in.')
  }

  if (zone && zone.sprinkler_type !== 'none' && rack.top_of_storage_in && zone.sprinkler_deflector_in) {
    const clearance = clearanceNeeded(zone.sprinkler_type, settings)
    const gap = zone.sprinkler_deflector_in - rack.top_of_storage_in

    if (gap < clearance) problems.push(`Top of storage is ${inches(gap)} in below the sprinklers; at least ${clearance} in is needed.`)
  }

  if (rack.bay_capacity_lb && rack.beam_capacity_lb && rack.bay_capacity_lb < rack.beam_capacity_lb) problems.push("The bay capacity can't be less than one beam level's capacity.")

  return problems
}

/** A load against the posted capacities (for the rack page's "can this go here?" check). */
export const loadFits = (rack: Pick<RackLike, 'beam_capacity_lb' | 'bay_capacity_lb'>, levelLoadLb: number, bayLoadLb?: number) => {
  const problems: string[] = []

  if (rack.beam_capacity_lb && levelLoadLb > rack.beam_capacity_lb) problems.push(`${levelLoadLb} lb on one level is over the beam capacity of ${rack.beam_capacity_lb} lb.`)
  if (rack.bay_capacity_lb && bayLoadLb && bayLoadLb > rack.bay_capacity_lb) problems.push(`${bayLoadLb} lb in the bay is over its capacity of ${rack.bay_capacity_lb} lb.`)

  return problems
}

export type RackStatusInput = { status: RackStatus; damage: { severity: Severity; status: 'open' | 'repaired' | 'accepted' }[] }

/** forge_warehouse_rack_refresh. */
export const rackStatusFromDamage = ({ status, damage }: RackStatusInput): RackStatus => {
  if (status === 'removed') return status
  const open = damage.filter(item => item.status === 'open')

  if (open.some(item => item.severity === 'red')) return 'out_of_service'
  if (open.some(item => item.severity === 'amber')) return 'restricted'

  return 'in_service'
}

export type DockLike = { leveler_type: LevelerType; plate_capacity_lb?: number | null; restraint: Restraint; has_lights: boolean }

/** The checklist items a dock check asks. */
export const dockChecklistFor = (dock: DockLike, tractorAttached: boolean) =>
  WAREHOUSE_DOCK_CHECKLIST.filter(
    item => item.when === 'always' || (item.when === 'uncoupled' && !tractorAttached) || (item.when === 'leveler' && dock.leveler_type !== 'none') || (item.when === 'lights' && dock.has_lights)
  )

/** forge_warehouse_dock_check's result; `missing` lists unanswered items (the database refuses those). */
export const evaluateDockCheck = (dock: DockLike, input: { tractorAttached: boolean; heaviestLoadLb?: number | null; answers: Record<string, Answer | undefined> }) => {
  const asked = dockChecklistFor(dock, input.tractorAttached)
  const missing = asked.filter(item => !input.answers[item.key]).map(item => item.label)
  const a = input.answers
  const problems: string[] = []

  if (a.restraint !== 'yes') {
    problems.push(dock.restraint === 'vehicle_restraint' ? "The vehicle restraint isn't engaged." : dock.restraint === 'both' ? "The trailer isn't restrained and chocked." : "The trailer wheels aren't chocked.")
  }

  if (a.trailer_floor === 'no') problems.push('The trailer floor is damaged or weak.')
  if (!input.tractorAttached && a.trailer_jack !== 'yes') problems.push('An uncoupled trailer has no jack or stand under its nose.')
  if (dock.leveler_type !== 'none' && a.plate_secured === 'no') problems.push("The dock plate or leveler isn't secured.")
  if (dock.leveler_type !== 'none' && a.leveler_ok === 'no') problems.push('The leveler is damaged or not working.')
  if (a.area_clear === 'no') problems.push("The dock area isn't clear.")
  if (dock.has_lights && a.lights === 'no') problems.push("The trailer can't be lit inside.")

  if (input.heaviestLoadLb && dock.plate_capacity_lb && input.heaviestLoadLb > dock.plate_capacity_lb) {
    problems.push(`The truck and load (${Math.round(input.heaviestLoadLb)} lb) exceed the dock plate rating (${Math.round(dock.plate_capacity_lb)} lb).`)
  }

  return { missing, problems, result: problems.length === 0 ? ('safe' as const) : ('unsafe' as const) }
}

// ---------------------------------------------------------------------------
// Dates and standing
// ---------------------------------------------------------------------------

export const addDays = (iso: string, days: number) => new Date(Date.parse(iso + 'T12:00:00Z') + days * 86400_000).toISOString().slice(0, 10)

export const daysBetween = (fromIso: string, toIso: string) => Math.round((Date.parse(toIso + 'T12:00:00Z') - Date.parse(fromIso + 'T12:00:00Z')) / 86400_000)

export type DueState = 'ok' | 'due_soon' | 'overdue'

export const dueState = (dueOn: string | null | undefined, today: string, windowDays: number): DueState => {
  if (!dueOn) return 'ok'
  const days = daysBetween(today, dueOn)

  if (days < 0) return 'overdue'

  return days <= windowDays ? 'due_soon' : 'ok'
}

export const rackDueDates = (
  rack: { last_internal_on?: string | null; last_expert_on?: string | null; installed_on?: string | null; created_at: string },
  settings: WarehouseSettings = DEFAULT_WAREHOUSE_SETTINGS
) => {
  const fallback = rack.installed_on || rack.created_at.slice(0, 10)

  return {
    internalDueOn: addDays(rack.last_internal_on || fallback, settings.internal_rack_days),
    expertDueOn: addDays(rack.last_expert_on || fallback, settings.expert_rack_days)
  }
}

/** Overview trend: damage reported per month by grade. */
export const damageByMonth = (rows: { reported_on: string; severity: Severity }[], months: string[]) =>
  months.map(month => {
    const inMonth = rows.filter(row => row.reported_on.startsWith(month))

    return { month, green: inMonth.filter(row => row.severity === 'green').length, amber: inMonth.filter(row => row.severity === 'amber').length, red: inMonth.filter(row => row.severity === 'red').length }
  })

/** The last n months as YYYY-MM, oldest first. */
export const lastMonths = (today: string, count: number) => {
  const [year, month] = today.split('-').map(Number)

  return Array.from({ length: count }, (_, index) => {
    const date = new Date(Date.UTC(year, month - 1 - (count - 1 - index), 1))

    return date.toISOString().slice(0, 7)
  })
}

// ---------------------------------------------------------------------------
// Display and input helpers (port slice 24 app)
// ---------------------------------------------------------------------------

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export const isUuid = (value: unknown): value is string => typeof value === 'string' && UUID.test(value)

export const todayIn = (timeZone: string, now = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now)

export const formatDate = (iso: string | null | undefined) => {
  if (!iso) return ''
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number)

  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
}

export const SEVERITY_SHORT: Record<Severity, string> = { green: 'Green', amber: 'Amber', red: 'Red' }

export const DAMAGE_STATUS_LABELS: Record<string, string> = { open: 'Open', repaired: 'Repaired', accepted: 'Recorded (green)' }

export const REPORTED_VIA_LABELS: Record<string, string> = { inspection: 'Inspection', report: 'Reported', qr: 'QR scan' }

export const DUE_STATE_LABELS: Record<DueState, string> = { ok: 'Current', due_soon: 'Due soon', overdue: 'Overdue' }

export const DOCK_STATUS_LABELS: Record<string, string> = { in_service: 'In service', out_of_service: 'Out of service' }

/** Hours an unsafe trailer may stay at the dock before the inspectors are reminded to release or fix it. */
export const UNSAFE_DOCK_HOURS = 2

/** An unsafe check still at the dock after UNSAFE_DOCK_HOURS. */
export const unsafeDockOverdue = (check: { result: string; released_at?: string | null; checked_at: string }, now = new Date(), hours = UNSAFE_DOCK_HOURS) =>
  check.result === 'unsafe' && !check.released_at && now.getTime() - Date.parse(check.checked_at) >= hours * 3600_000

/** Open damage in overview order: red not offloaded, red offloaded, amber past its repair date, other amber. */
export const damageUrgency = (item: { severity: Severity; offloaded_at?: string | null; repair_due_on?: string | null }, today: string) =>
  item.severity === 'red' ? (item.offloaded_at ? 1 : 0) : item.severity === 'amber' ? (item.repair_due_on && item.repair_due_on < today ? 2 : 3) : 4

/** Whether a number field holds a value (the forms keep numbers as text). */
export const numberOrNull = (value: unknown) => {
  if (value === null || value === undefined || String(value).trim() === '') return null
  const number = Number(value)

  return Number.isFinite(number) ? number : null
}

// ---------------------------------------------------------------------------
// Collisions (port slice 24d)
// ---------------------------------------------------------------------------

/** What caused rack damage (forge_warehouse_rack_damage.cause). A forklift is named only for a forklift impact. */
export const DAMAGE_CAUSES = ['forklift_impact', 'other_vehicle', 'product_handling', 'unknown'] as const
export type DamageCause = (typeof DAMAGE_CAUSES)[number]
export const DAMAGE_CAUSE_LABELS: Record<DamageCause, string> = {
  forklift_impact: 'Forklift impact',
  other_vehicle: 'Another vehicle (pallet jack, tugger, order picker)',
  product_handling: 'Product handling (loads placed or pulled)',
  unknown: 'Unknown'
}

/** Rack damage counted as a repeat impact: this many records on one rack within the window. */
export const REPEAT_IMPACT_COUNT = 2
export const REPEAT_IMPACT_DAYS = 90

/**
 * Racks with repeat impacts: REPEAT_IMPACT_COUNT or more damage records reported within the last REPEAT_IMPACT_DAYS
 * days (today included), most first, then the latest first.
 */
export const repeatImpactRacks = (rows: { rack_id: string; reported_on: string }[], today: string, days = REPEAT_IMPACT_DAYS, minimum = REPEAT_IMPACT_COUNT) => {
  const from = addDays(today, -(days - 1))
  const byRack = new Map<string, { rack_id: string; count: number; last_on: string; first_on: string }>()

  for (const row of rows) {
    const on = row.reported_on.slice(0, 10)

    if (on < from || on > today) continue
    const entry = byRack.get(row.rack_id) || { rack_id: row.rack_id, count: 0, last_on: on, first_on: on }

    entry.count += 1
    if (on > entry.last_on) entry.last_on = on
    if (on < entry.first_on) entry.first_on = on
    byRack.set(row.rack_id, entry)
  }

  return [...byRack.values()].filter(entry => entry.count >= minimum).sort((a, b) => b.count - a.count || b.last_on.localeCompare(a.last_on) || a.rack_id.localeCompare(b.rack_id))
}

/** Counts by a key, most first (ties by key); a null key is counted under ''. */
export const countBy = <T>(rows: T[], key: (row: T) => string | null | undefined) => {
  const counts = new Map<string, number>()

  for (const row of rows) counts.set(key(row) ?? '', (counts.get(key(row) ?? '') || 0) + 1)

  return [...counts.entries()].map(([value, count]) => ({ key: value, count })).sort((a, b) => b.count - a.count || a.key.localeCompare(b.key))
}

/** The share of damage graded red or amber (the impacts that took a rack out of service or restricted it). */
export const severeShare = (rows: { severity: Severity }[]) => {
  const red = rows.filter(row => row.severity === 'red').length
  const amber = rows.filter(row => row.severity === 'amber').length

  return { total: rows.length, red, amber, percent: rows.length ? Math.round(((red + amber) / rows.length) * 100) : 0 }
}
