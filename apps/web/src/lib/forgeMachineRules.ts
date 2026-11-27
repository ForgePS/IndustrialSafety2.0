/**
 * Port slice 21: rules for machine safety (machines, safeguards, inspections, defects, guarding risk assessments).
 * Pure functions, shared by pages, actions and tests. The database enforces the same rules in its workflow functions
 * (supabase/migrations/20261127100000_s21_machine_safety.sql); these give the page the same answer before it asks.
 *
 * Standards: OSHA 1910.212 (general guarding), .213 (woodworking), .215 (abrasive wheels), .217 (mechanical power
 * presses, incl. the safety distance Ds = 63 in/s x Ts), .219 (power transmission), 1910.147(c)(4) (LOTO procedures);
 * ANSI B11.0 / B11.19 (risk assessment and safeguarding).
 */

export const isUuid = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)

const num = (value: unknown): number | null => {
  if (value === null || value === undefined || value === '') return null
  const number = Number(value)

  return Number.isFinite(number) ? number : null
}

// ---------------------------------------------------------------------------
// Dates
// ---------------------------------------------------------------------------

const utcDay = (isoDate: string) => {
  const [y, m, d] = isoDate.slice(0, 10).split('-').map(Number)

  return Date.UTC(y, m - 1, d)
}

export const addDays = (isoDate: string, days: number) => new Date(utcDay(isoDate) + days * 86400000).toISOString().slice(0, 10)

/** Date-only month arithmetic, clamped to the month end like Postgres. */
export const addMonths = (isoDate: string, months: number) => {
  const [y, m, d] = isoDate.slice(0, 10).split('-').map(Number)
  const target = new Date(Date.UTC(y, m - 1 + months, 1))
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate()

  target.setUTCDate(Math.min(d, lastDay))

  return target.toISOString().slice(0, 10)
}

export const daysBetween = (fromIso: string, toIso: string) => Math.round((utcDay(toIso) - utcDay(fromIso)) / 86400000)

export const formatDate = (iso: string | null | undefined) => {
  if (!iso) return ''
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number)

  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
}

export const todayIn = (timeZone: string, now = new Date()) =>
  new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now)

// ---------------------------------------------------------------------------
// Machines
// ---------------------------------------------------------------------------

export const MACHINE_TYPES: Record<string, string> = {
  mechanical_power_press: 'Mechanical power press',
  hydraulic_press: 'Hydraulic press',
  press_brake: 'Press brake',
  shear: 'Shear',
  table_saw: 'Table saw',
  band_saw: 'Band saw',
  radial_arm_saw: 'Radial arm saw',
  miter_saw: 'Miter / chop saw',
  abrasive_grinder: 'Abrasive wheel grinder',
  lathe: 'Lathe',
  milling_machine: 'Milling machine',
  drill_press: 'Drill press',
  cnc_machining_center: 'CNC machining center',
  injection_molding: 'Injection molding machine',
  robot_cell: 'Industrial robot cell',
  conveyor: 'Conveyor',
  packaging: 'Packaging machine',
  mixer: 'Mixer / blender',
  woodworking_other: 'Other woodworking machine',
  other: 'Other machine'
}

export const isMachineType = (value: unknown): value is string => typeof value === 'string' && value in MACHINE_TYPES

export type MachineGroup = 'press' | 'saw' | 'grinder' | 'machining' | 'automated' | 'other'

/** Mirrors forge_machine_group. */
export const machineGroup = (type: string): MachineGroup => {
  if (['mechanical_power_press', 'hydraulic_press', 'press_brake', 'shear'].includes(type)) return 'press'
  if (['table_saw', 'band_saw', 'radial_arm_saw', 'miter_saw', 'woodworking_other'].includes(type)) return 'saw'
  if (type === 'abrasive_grinder') return 'grinder'
  if (['lathe', 'milling_machine', 'drill_press', 'cnc_machining_center'].includes(type)) return 'machining'
  if (['robot_cell', 'conveyor', 'packaging', 'injection_molding', 'mixer'].includes(type)) return 'automated'

  return 'other'
}

export const MACHINE_GROUP_LABELS: Record<MachineGroup, string> = {
  press: 'Presses and shears',
  saw: 'Saws and woodworking',
  grinder: 'Abrasive wheels',
  machining: 'Machining',
  automated: 'Automated and process machines',
  other: 'Other'
}

export const ENERGY_SOURCES: Record<string, string> = {
  electrical: 'Electrical',
  pneumatic: 'Pneumatic',
  hydraulic: 'Hydraulic',
  mechanical: 'Mechanical (flywheel, moving parts)',
  gravity: 'Gravity (raised parts)',
  thermal: 'Thermal',
  chemical: 'Chemical',
  stored_spring: 'Stored spring energy'
}

/** Mechanical hazards (1910.212(a)(1)). */
export const MACHINE_HAZARDS: Record<string, string> = {
  point_of_operation: 'Point of operation',
  nip_points: 'In-running nip points',
  rotating_parts: 'Rotating parts',
  reciprocating_parts: 'Reciprocating parts',
  shearing: 'Shearing',
  cutting: 'Cutting',
  crushing: 'Crushing',
  entanglement: 'Entanglement',
  flying_debris: 'Flying chips and sparks',
  ejection: 'Ejected parts',
  hot_surfaces: 'Hot surfaces',
  noise: 'Noise'
}

/** Assessment hazards: the machine hazards plus electrical and other. */
export const ASSESSMENT_HAZARDS: Record<string, string> = { ...MACHINE_HAZARDS, electrical: 'Electrical', other: 'Other' }

export type MachineInput = {
  name?: string | null
  location_id?: string | null
  asset_id?: string | null
  machine_type?: string | null
  energy_sources?: string[] | null
  hazards?: string[] | null
  inspection_interval_days?: number | string | null
}

export const machineProblems = (input: MachineInput, { newAsset = true } = {}): string[] => {
  const problems: string[] = []

  if (newAsset) {
    if (!String(input.name || '').trim()) problems.push('Give the machine a name or number.')
    if (!input.location_id) problems.push("Choose the machine's location.")
  } else if (!input.asset_id) problems.push('Choose the equipment record.')
  if (!isMachineType(input.machine_type)) problems.push('Choose the type of machine.')
  if ((input.energy_sources || []).some(source => !(source in ENERGY_SOURCES))) problems.push('Choose energy sources from the list.')
  if ((input.hazards || []).some(hazard => !(hazard in MACHINE_HAZARDS))) problems.push('Choose hazards from the list.')
  const interval = num(input.inspection_interval_days)

  if (input.inspection_interval_days !== null && input.inspection_interval_days !== undefined && input.inspection_interval_days !== '' && (interval === null || !Number.isInteger(interval) || interval < 1 || interval > 365))
    problems.push('The inspection interval must be 1 to 365 days.')

  return problems
}

/** Mirrors forge_machine_interval_days: the machine's own interval or the company's, never over 7 days for a power press. */
export const intervalDays = (machineType: string, own: number | null | undefined, companyDays: number) => {
  const days = own || companyDays

  return machineType === 'mechanical_power_press' ? Math.min(days, 7) : days
}

// ---------------------------------------------------------------------------
// Safeguards
// ---------------------------------------------------------------------------

export const SAFEGUARD_TYPES: Record<string, string> = {
  fixed_guard: 'Fixed guard',
  interlocked_guard: 'Interlocked guard',
  adjustable_guard: 'Adjustable guard',
  self_adjusting_guard: 'Self-adjusting guard',
  light_curtain: 'Light curtain',
  laser_scanner: 'Laser area scanner',
  safety_mat: 'Pressure-sensitive mat',
  two_hand_control: 'Two-hand control',
  emergency_stop: 'Emergency stop',
  pullback: 'Pullback device',
  restraint: 'Restraint (holdback)',
  safety_gate: 'Safety gate',
  awareness_barrier: 'Awareness barrier',
  enabling_device: 'Enabling device',
  other: 'Other'
}

/** Devices whose distance from the hazard depends on the machine's stopping time. */
export const DISTANCE_DEVICES = ['light_curtain', 'laser_scanner', 'safety_mat', 'two_hand_control']

export const PERFORMANCE_LEVELS: Record<string, string> = { a: 'PL a', b: 'PL b', c: 'PL c', d: 'PL d', e: 'PL e' }

/** OSHA 1910.217(c)(3)(iii)(e): Ds = 63 in/s x Ts (mirrors forge_machine_min_safety_distance). Null when it doesn't apply. */
export const minSafetyDistance = (safeguardType: string, stoppingTimeMs: number | string | null | undefined) => {
  const ms = num(stoppingTimeMs)

  if (!DISTANCE_DEVICES.includes(safeguardType) || ms === null) return null

  return Math.round(((63 * ms) / 1000) * 10) / 10
}

export type SafeguardInput = {
  safeguard_type?: string | null
  description?: string | null
  hazard?: string | null
  performance_level?: string | null
  stopping_time_ms?: number | string | null
  safety_distance_in?: number | string | null
  verified_on?: string | null
}

export const safeguardProblems = (input: SafeguardInput, today = new Date().toISOString().slice(0, 10)): string[] => {
  const problems: string[] = []
  const type = String(input.safeguard_type || '')

  if (!(type in SAFEGUARD_TYPES)) problems.push('Choose the type of safeguard.')
  const description = String(input.description || '').trim()

  if (!description) problems.push('Say what the safeguard protects and where (for example "Point of operation, front of die").')
  else if (description.length > 300) problems.push('Keep the description under 300 characters.')
  if (input.hazard && !(input.hazard in MACHINE_HAZARDS)) problems.push('Choose the hazard from the list.')
  if (input.performance_level && !(input.performance_level in PERFORMANCE_LEVELS)) problems.push('Choose a performance level a to e.')
  const ms = num(input.stopping_time_ms)
  const distance = num(input.safety_distance_in)

  if (input.stopping_time_ms !== null && input.stopping_time_ms !== undefined && input.stopping_time_ms !== '' && (ms === null || ms <= 0 || ms > 10000))
    problems.push('The stopping time must be above 0 and at most 10,000 ms.')
  if (input.safety_distance_in !== null && input.safety_distance_in !== undefined && input.safety_distance_in !== '' && (distance === null || distance < 0 || distance > 500))
    problems.push('The safety distance must be 0 to 500 in.')
  if (input.verified_on && input.verified_on.slice(0, 10) > today) problems.push("The verification date can't be in the future.")

  return problems
}

/** A distance-dependent safeguard mounted too close (the warning forge_machine_standing gives); null when fine or unknown. */
export const safetyDistanceProblem = (guard: { safeguard_type: string; description: string; stopping_time_ms?: number | string | null; safety_distance_in?: number | string | null }) => {
  const needed = minSafetyDistance(guard.safeguard_type, guard.stopping_time_ms)
  const mounted = num(guard.safety_distance_in)

  if (needed === null || mounted === null || mounted >= needed) return null

  return `${guard.description}: mounted ${mounted} in from the hazard; it must be at least ${needed} in (63 in/s x stopping time).`
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

export type MachineSettings = {
  periodic_inspection_days: number
  assessment_review_months: number
  require_loto_procedure: boolean
  critical_defect_out_of_service: boolean
  medium_residual_needs_action: boolean
  expiry_notice_days: number
}

export const DEFAULT_MACHINE_SETTINGS: MachineSettings = {
  periodic_inspection_days: 30,
  assessment_review_months: 36,
  require_loto_procedure: true,
  critical_defect_out_of_service: true,
  medium_residual_needs_action: true,
  expiry_notice_days: 14
}

export const normalizeMachineSettings = (row: Record<string, any> | null | undefined): MachineSettings => {
  const base = { ...DEFAULT_MACHINE_SETTINGS }

  if (!row) return base

  for (const key of Object.keys(base) as (keyof MachineSettings)[]) {
    if (row[key] === null || row[key] === undefined) continue
    ;(base as any)[key] = typeof base[key] === 'boolean' ? Boolean(row[key]) : Number(row[key])
  }

  return base
}

const between = (value: unknown, min: number, max: number) => Number.isInteger(Number(value)) && Number(value) >= min && Number(value) <= max

export const machineSettingsProblems = (input: Partial<MachineSettings>): string[] => {
  const problems: string[] = []

  if (!between(input.periodic_inspection_days, 1, 365)) problems.push('The periodic inspection interval must be 1 to 365 days.')
  if (!between(input.assessment_review_months, 6, 60)) problems.push('Assessments must be reviewed every 6 to 60 months.')
  if (!between(input.expiry_notice_days, 1, 90)) problems.push('The reminder window must be 1 to 90 days.')

  return problems
}

// ---------------------------------------------------------------------------
// Inspections
// ---------------------------------------------------------------------------

export type InspectionKind = 'pre_use' | 'periodic'

export const INSPECTION_KIND_LABELS: Record<InspectionKind, string> = { pre_use: 'Pre-use inspection', periodic: 'Periodic inspection' }

export type InspectionItem = {
  id: string
  organization_id?: string | null
  kind: InspectionKind
  label: string
  machine_groups: string[] | null
  critical: boolean
  allow_na: boolean
  sort_order: number
  archived_at?: string | null
}

export type SafeguardForCheck = { id: string; description: string; archived_at?: string | null }

export type AnswerValue = 'ok' | 'defect' | 'na'
export type InspectionAnswer = { item_id: string; answer: AnswerValue | null | ''; note?: string | null }
export type SafeguardAnswer = { safeguard_id: string; answer: 'ok' | 'defect' | null | ''; note?: string | null }

/** The checklist items that apply to a machine type, in order (mirrors forge_machine_record_inspection). */
export const applicableItems = (items: InspectionItem[], kind: InspectionKind, machineType: string) => {
  const group = machineGroup(machineType)

  return items
    .filter(item => !item.archived_at && item.kind === kind && (!item.machine_groups || item.machine_groups.length === 0 || item.machine_groups.includes(group)))
    .sort((a, b) => a.sort_order - b.sort_order || a.label.localeCompare(b.label))
}

/** The first problem with a set of answers, as the database would report it (null when it can be submitted). */
export const answersProblem = (items: InspectionItem[], answers: InspectionAnswer[], safeguards: SafeguardForCheck[] = [], safeguardAnswers: SafeguardAnswer[] = []): string | null => {
  for (const item of items) {
    const matches = answers.filter(answer => answer.item_id === item.id)

    if (matches.length === 0 || !matches[0].answer) return `Answer every item: "${item.label}" is missing.`
    if (matches.length > 1) return `"${item.label}" is answered more than once.`
    const { answer, note } = matches[0]

    if (!['ok', 'defect', 'na'].includes(answer as string)) return `Answer "${item.label}" OK, defect or N/A.`
    if (answer === 'na' && !item.allow_na) return `"${item.label}" can't be marked N/A.`
    if (answer === 'defect' && !String(note || '').trim()) return `Describe the defect for "${item.label}".`
    if (note && note.trim().length > 1000) return `The note for "${item.label}" is too long.`
  }

  if (answers.some(answer => !items.some(item => item.id === answer.item_id))) return 'The checklist changed. Reload the page and answer it again.'

  const current = safeguards.filter(guard => !guard.archived_at)

  for (const guard of current) {
    const matches = safeguardAnswers.filter(answer => answer.safeguard_id === guard.id)

    if (matches.length === 0 || !matches[0].answer) return `Check every safeguard: "${guard.description}" is missing.`
    if (matches.length > 1) return `"${guard.description}" is checked more than once.`
    const { answer, note } = matches[0]

    if (!['ok', 'defect'].includes(answer as string)) return `Mark the safeguard "${guard.description}" OK or defect.`
    if (answer === 'defect' && !String(note || '').trim()) return `Describe what is wrong with the safeguard "${guard.description}".`
    if (note && note.trim().length > 1000) return `The note for "${guard.description}" is too long.`
  }

  if (safeguardAnswers.some(answer => !current.some(guard => guard.id === answer.safeguard_id))) return 'The safeguards changed. Reload the page and answer it again.'

  return null
}

/** What submitting would do: pass or fail, and whether the machine goes out of service (any critical item or any safeguard). */
export const inspectionOutcome = (items: InspectionItem[], answers: InspectionAnswer[], safeguardAnswers: SafeguardAnswer[] = [], criticalOutOfService = true) => {
  const defects = answers.filter(answer => answer.answer === 'defect')
  const criticalItems = defects.filter(answer => items.find(item => item.id === answer.item_id)?.critical)
  const failedGuards = safeguardAnswers.filter(answer => answer.answer === 'defect')
  const critical = criticalItems.length + failedGuards.length

  return {
    result: defects.length + failedGuards.length ? ('fail' as const) : ('pass' as const),
    defects: defects.length + failedGuards.length,
    critical,
    outOfService: criticalOutOfService && critical > 0
  }
}

export type DueStanding = 'current' | 'due_soon' | 'overdue' | 'none'

export const DUE_LABELS: Record<DueStanding, string> = { current: 'Current', due_soon: 'Due soon', overdue: 'Overdue', none: 'None on record' }

export const dueTone = (standing: DueStanding): 'default' | 'secondary' | 'destructive' | 'outline' =>
  standing === 'current' ? 'default' : standing === 'due_soon' ? 'secondary' : standing === 'overdue' ? 'destructive' : 'outline'

/** When the next periodic inspection is due and how that stands today. */
export const periodicDue = (lastOn: string | null | undefined, days: number, today: string, noticeDays = 14) => {
  if (!lastOn) return { dueOn: null as string | null, standing: 'none' as DueStanding, daysLeft: null as number | null }
  const dueOn = addDays(lastOn, days)
  const daysLeft = daysBetween(today, dueOn)

  return { dueOn, daysLeft, standing: (daysLeft < 0 ? 'overdue' : daysLeft <= noticeDays ? 'due_soon' : 'current') as DueStanding }
}

/** How a review date stands today (assessments). */
export const reviewDue = (dueOn: string | null | undefined, today: string, noticeDays = 14) => {
  if (!dueOn) return { dueOn: null as string | null, standing: 'none' as DueStanding, daysLeft: null as number | null }
  const daysLeft = daysBetween(today, dueOn)

  return { dueOn, daysLeft, standing: (daysLeft < 0 ? 'overdue' : daysLeft <= noticeDays ? 'due_soon' : 'current') as DueStanding }
}

export const DEFECT_STATUS_LABELS: Record<string, string> = { open: 'Open', repaired: 'Repaired', not_a_defect: 'Not a defect' }

/** Mirrors forge_machine_standing, given what the page already loaded. */
export const machineStanding = (input: {
  machine: { machine_type: string; inspection_interval_days?: number | null; last_periodic_on?: string | null; assessment_due_on?: string | null; energy_sources: string[]; hazards: string[] }
  assetStatus: string
  openCriticalDefects: number
  approvedLoto: number
  safeguards: { safeguard_type: string; description: string; stopping_time_ms?: number | string | null; safety_distance_in?: number | string | null; archived_at?: string | null }[]
  settings: MachineSettings
  today: string
}) => {
  const { machine, settings, today } = input
  const problems: string[] = []
  const interval = intervalDays(machine.machine_type, machine.inspection_interval_days, settings.periodic_inspection_days)
  const periodic = periodicDue(machine.last_periodic_on, interval, today, settings.expiry_notice_days)
  const current = input.safeguards.filter(guard => !guard.archived_at)

  if (input.assetStatus === 'out_of_service') problems.push('Out of service.')
  if (input.openCriticalDefects > 0) problems.push(`${input.openCriticalDefects} open critical defect${input.openCriticalDefects === 1 ? '' : 's'}.`)
  if (!machine.last_periodic_on) problems.push('No periodic inspection on record.')
  else if (periodic.standing === 'overdue') problems.push(`Periodic inspection overdue (due ${formatDate(periodic.dueOn)}).`)
  if (!machine.assessment_due_on) problems.push('No guarding risk assessment.')
  else if (machine.assessment_due_on < today) problems.push(`Guarding risk assessment due for review (since ${formatDate(machine.assessment_due_on)}).`)
  if (settings.require_loto_procedure && machine.energy_sources.length > 0 && input.approvedLoto === 0) problems.push('No approved LOTO procedure for its hazardous energy.')
  if (current.length === 0 && machine.hazards.length > 0) problems.push('No safeguards listed for its hazards.')

  for (const guard of current) {
    const problem = safetyDistanceProblem(guard)

    if (problem) problems.push(problem)
  }

  return { problems, interval, periodic }
}

// ---------------------------------------------------------------------------
// Guarding risk assessments (ANSI B11.0)
// ---------------------------------------------------------------------------

export type RiskLevel = 'high' | 'medium' | 'low' | 'negligible'

export const SEVERITY_LABELS: Record<number, string> = {
  4: 'Catastrophic: death or permanent disability',
  3: 'Serious: lost-time injury, hospital',
  2: 'Moderate: medical treatment',
  1: 'Minor: first aid'
}

export const PROBABILITY_LABELS: Record<number, string> = {
  4: 'Very likely',
  3: 'Likely',
  2: 'Unlikely',
  1: 'Remote'
}

export const RISK_LABELS: Record<RiskLevel, string> = { high: 'High', medium: 'Medium', low: 'Low', negligible: 'Negligible' }

export const riskTone = (level: RiskLevel | null | undefined): 'default' | 'secondary' | 'destructive' | 'outline' =>
  level === 'high' ? 'destructive' : level === 'medium' ? 'secondary' : level ? 'default' : 'outline'

/** Mirrors forge_machine_risk_level. Rows by probability (4 very likely .. 1 remote), columns by severity (4 .. 1). */
export const riskLevel = (severity: number | string | null | undefined, probability: number | string | null | undefined): RiskLevel | null => {
  const s = num(severity)
  const p = num(probability)

  if (s === null || p === null) return null
  if (p >= 4) return s >= 2 ? 'high' : 'medium'
  if (p === 3) return s >= 3 ? 'high' : s === 2 ? 'medium' : 'low'
  if (p === 2) return s >= 3 ? 'medium' : s === 2 ? 'low' : 'negligible'

  return s >= 3 ? 'low' : 'negligible'
}

export const ASSESSMENT_STATUS_LABELS: Record<string, string> = { draft: 'Draft', completed: 'Completed', superseded: 'Superseded', canceled: 'Canceled' }

export type HazardRow = {
  id?: string | null
  task?: string | null
  hazard?: string | null
  description?: string | null
  severity?: number | string | null
  probability?: number | string | null
  safeguard_ids?: string[] | null
  controls?: string | null
  residual_severity?: number | string | null
  residual_probability?: number | string | null
  recommended_action?: string | null
  capa_id?: string | null
  pl_severity?: string | null
  pl_frequency?: string | null
  pl_avoidance?: string | null
}

// ---------------------------------------------------------------------------
// Required performance level (ISO 13849-1 Annex A risk graph)
// ---------------------------------------------------------------------------

export const PL_SEVERITY: Record<string, string> = { S1: 'S1: slight (normally reversible) injury', S2: 'S2: serious (normally irreversible) injury or death' }
export const PL_FREQUENCY: Record<string, string> = { F1: 'F1: seldom to less often and/or short exposure', F2: 'F2: frequent to continuous and/or long exposure' }
export const PL_AVOIDANCE: Record<string, string> = { P1: 'P1: possible to avoid or limit harm', P2: 'P2: scarcely possible to avoid' }

/** Mirrors forge_machine_required_pl: S1F1P1=a, S1F1P2=b, S1F2P1=b, S1F2P2=c, S2F1P1=c, S2F1P2=d, S2F2P1=d, S2F2P2=e. */
export const requiredPl = (severity: string | null | undefined, frequency: string | null | undefined, avoidance: string | null | undefined): string | null => {
  if (!(severity && severity in PL_SEVERITY) || !(frequency && frequency in PL_FREQUENCY) || !(avoidance && avoidance in PL_AVOIDANCE)) return null
  const score = (severity === 'S2' ? 2 : 0) + (frequency === 'F2' ? 1 : 0) + (avoidance === 'P2' ? 1 : 0)

  return 'abcde'[score]
}

/** a = 1 .. e = 5; null when not recorded (mirrors forge_machine_pl_rank). */
export const plRank = (level: string | null | undefined) => (level && 'abcde'.includes(level) && level.length === 1 ? 'abcde'.indexOf(level) + 1 : null)

/** Mechanical safeguards with no control function, and so no performance level (mirrors forge_machine_safeguard_has_pl). */
export const MECHANICAL_SAFEGUARDS = ['fixed_guard', 'adjustable_guard', 'self_adjusting_guard', 'awareness_barrier', 'pullback', 'restraint']

export const safeguardHasPl = (safeguardType: string) => !MECHANICAL_SAFEGUARDS.includes(safeguardType)

export type SafeguardForPl = { id: string; description: string; safeguard_type: string; performance_level?: string | null }

/** Each named safety function that misses the row's PLr (mirrors the PL part of forge_machine_assessment_problems). */
export const plProblems = (row: HazardRow, safeguards: SafeguardForPl[]): string[] => {
  const task = String(row.task || '').trim()
  const problems: string[] = []
  const parts = [row.pl_severity, row.pl_frequency, row.pl_avoidance].filter(Boolean).length

  if (parts > 0 && parts < 3) problems.push(`${task}: choose S, F and P to work out the required performance level, or clear them.`)
  const needed = requiredPl(row.pl_severity, row.pl_frequency, row.pl_avoidance)

  if (!needed) return problems

  for (const guard of safeguards.filter(item => (row.safeguard_ids || []).includes(item.id) && safeguardHasPl(item.safeguard_type))) {
    const rank = plRank(guard.performance_level)

    if (rank === null) problems.push(`${task}: ${guard.description} has no performance level recorded; this hazard needs PL ${needed} or higher.`)
    else if (rank < plRank(needed)!) problems.push(`${task}: ${guard.description} is PL ${guard.performance_level}, below the required PL ${needed}.`)
  }

  return problems
}

/** Problems with the rows as typed (save checks; mirrors forge_machine_assessment_save). */
export const hazardRowProblems = (rows: HazardRow[]): string[] => {
  const problems: string[] = []

  rows.forEach((row, index) => {
    const n = index + 1

    if (!String(row.task || '').trim()) problems.push(`Hazard ${n}: say which task or mode (normal operation, setup, cleaning, maintenance).`)
    if (num(row.severity) === null || num(row.probability) === null) problems.push(`Hazard ${n}: rate its severity and probability.`)
  })

  return problems
}

/** What stops a draft being completed (mirrors forge_machine_assessment_problems). */
export const assessmentProblems = (
  assessment: { assessed_on?: string | null; assessor_personnel_id?: string | null },
  rows: HazardRow[],
  machineHazards: string[],
  settings: Pick<MachineSettings, 'medium_residual_needs_action'>,
  safeguards: SafeguardForPl[] = []
): string[] => {
  const problems: string[] = []

  if (!assessment.assessed_on) problems.push('Enter the date of the assessment.')
  if (!assessment.assessor_personnel_id) problems.push('Name who led the assessment.')
  if (!rows.length) problems.push('List at least one task and hazard.')

  for (const hazard of machineHazards) {
    if (!rows.some(row => row.hazard === hazard)) problems.push(`The machine is marked with ${hazard.replace(/_/g, ' ')} hazards; assess them.`)
  }

  for (const row of rows) {
    const task = String(row.task || '').trim()
    const initial = riskLevel(row.severity, row.probability)
    const residual = riskLevel(row.residual_severity, row.residual_probability)

    if (!residual) problems.push(`${task}: rate the risk that remains with the safeguards in place.`)
    else if (residual === 'high') problems.push(`${task}: the risk that remains is high. Add safeguards until it is medium or lower.`)
    else if (residual === 'medium' && settings.medium_residual_needs_action && !row.capa_id) problems.push(`${task}: the risk that remains is medium. Open a corrective action for it.`)
    if (residual && (initial === 'high' || initial === 'medium') && !(row.safeguard_ids || []).length && !String(row.controls || '').trim())
      problems.push(`${task}: name the safeguards or other controls that bring the risk down.`)
    problems.push(...plProblems(row, safeguards))
  }

  return problems
}

/** The review date a completed assessment sets. */
export const assessmentReviewOn = (assessedOn: string, months: number) => addMonths(assessedOn, months)
