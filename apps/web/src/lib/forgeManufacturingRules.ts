/**
 * Manufacturing Safety rules (port slice 25), shared by the pages and mirrored by
 * supabase/migrations/20261204100000_s25_manufacturing_safety.sql. The database is the authority; these give the same
 * answers in the form as you type, and the trends for the overview.
 */

// ---------------------------------------------------------------------------
// Labels
// ---------------------------------------------------------------------------

export const LINE_TYPES = ['assembly', 'machining', 'fabrication', 'welding', 'packaging', 'processing', 'molding', 'painting', 'food_processing', 'other'] as const
export type LineType = (typeof LINE_TYPES)[number]
export const LINE_TYPE_LABELS: Record<LineType, string> = {
  assembly: 'Assembly',
  machining: 'Machining',
  fabrication: 'Fabrication',
  welding: 'Welding',
  packaging: 'Packaging',
  processing: 'Processing',
  molding: 'Molding / extrusion',
  painting: 'Painting / coating',
  food_processing: 'Food processing',
  other: 'Other'
}

export const LINE_STATUSES = ['active', 'safety_hold', 'idle', 'archived'] as const
export type LineStatus = (typeof LINE_STATUSES)[number]
export const LINE_STATUS_LABELS: Record<LineStatus, string> = { active: 'Running', safety_hold: 'Safety hold', idle: 'Idle', archived: 'Retired' }

export const HAZARD_CATEGORIES = [
  'caught_in',
  'struck_by',
  'cut_laceration',
  'ergonomic_lifting',
  'ergonomic_repetitive',
  'noise',
  'thermal',
  'chemical',
  'electrical',
  'slip_trip',
  'fall',
  'vehicle',
  'fire_explosion',
  'other'
] as const
export type HazardCategory = (typeof HAZARD_CATEGORIES)[number]
export const HAZARD_CATEGORY_LABELS: Record<HazardCategory, string> = {
  caught_in: 'Caught in / between',
  struck_by: 'Struck by',
  cut_laceration: 'Cut / laceration',
  ergonomic_lifting: 'Manual lifting',
  ergonomic_repetitive: 'Repetitive motion / posture',
  noise: 'Noise',
  thermal: 'Hot or cold surfaces',
  chemical: 'Chemical',
  electrical: 'Electrical',
  slip_trip: 'Slip / trip',
  fall: 'Fall from height',
  vehicle: 'Powered truck / vehicle',
  fire_explosion: 'Fire / explosion',
  other: 'Other'
}

export const CONTROL_LEVELS = ['elimination', 'substitution', 'engineering', 'administrative', 'ppe'] as const
export type ControlLevel = (typeof CONTROL_LEVELS)[number]
export const CONTROL_LEVEL_LABELS: Record<ControlLevel, string> = {
  elimination: 'Elimination',
  substitution: 'Substitution',
  engineering: 'Engineering control',
  administrative: 'Administrative control',
  ppe: 'PPE'
}

export const HAZARD_STATUS_LABELS = { open: 'Open', controlled: 'Controlled', closed: 'Closed' } as const

export const STOP_CATEGORIES = ['near_miss', 'unsafe_condition', 'unsafe_act', 'guard_bypass', 'machine_fault', 'injury', 'fire_smoke', 'spill_release', 'other'] as const
export type StopCategory = (typeof STOP_CATEGORIES)[number]
export const STOP_CATEGORY_LABELS: Record<StopCategory, string> = {
  near_miss: 'Near miss',
  unsafe_condition: 'Unsafe condition',
  unsafe_act: 'Unsafe act',
  guard_bypass: 'Guard bypassed or missing',
  machine_fault: 'Machine fault (safety)',
  injury: 'Injury',
  fire_smoke: 'Fire or smoke',
  spill_release: 'Spill or release',
  other: 'Other'
}

/** These always hold the line until a manager releases it. */
export const HOLDING_STOP_CATEGORIES: readonly StopCategory[] = ['injury', 'guard_bypass', 'fire_smoke']

export const STOP_STATUS_LABELS = { open: 'Line stopped', resumed: 'Resumed, review due', reviewed: 'Reviewed' } as const

export const ROOT_CAUSES = ['guarding', 'procedure', 'training', 'maintenance', 'design', 'housekeeping', 'behavior', 'material', 'other'] as const
export type RootCause = (typeof ROOT_CAUSES)[number]
export const ROOT_CAUSE_LABELS: Record<RootCause, string> = {
  guarding: 'Guarding',
  procedure: 'Procedure',
  training: 'Training',
  maintenance: 'Maintenance',
  design: 'Design / layout',
  housekeeping: 'Housekeeping',
  behavior: 'Behavior',
  material: 'Material / product',
  other: 'Other'
}

export const ENERGY_CONTROLS = ['loto', 'minor_servicing', 'not_needed'] as const
export type EnergyControl = (typeof ENERGY_CONTROLS)[number]
export const ENERGY_CONTROL_LABELS: Record<EnergyControl, string> = {
  loto: 'Lockout / tagout',
  minor_servicing: 'Minor servicing exception (alternative protection)',
  not_needed: 'No hazardous energy exposure'
}

export const LIFT_DURATIONS = ['short', 'moderate', 'long'] as const
export type LiftDuration = (typeof LIFT_DURATIONS)[number]
export const LIFT_DURATION_LABELS: Record<LiftDuration, string> = { short: 'Up to 1 hour', moderate: '1 to 2 hours', long: '2 to 8 hours' }
export const LIFT_COUPLINGS = ['good', 'fair', 'poor'] as const
export type LiftCoupling = (typeof LIFT_COUPLINGS)[number]
export const LIFT_COUPLING_LABELS: Record<LiftCoupling, string> = { good: 'Good (handles)', fair: 'Fair', poor: 'Poor (no handholds)' }

// ---------------------------------------------------------------------------
// Startup check
// ---------------------------------------------------------------------------

export type ChecklistItem = { key: string; label: string; guidance: string; critical: boolean; allowNa: boolean; problem: string }

export const MFG_STARTUP_CHECKLIST: ChecklistItem[] = [
  { key: 'guards', label: 'All guards are in place and secured', guidance: '1910.212(a)', critical: true, allowNa: false, problem: "Guards aren't in place." },
  { key: 'e_stops', label: 'Emergency stops tested and working', guidance: 'NFPA 79, ANSI B11.19', critical: true, allowNa: false, problem: 'An emergency stop failed its test.' },
  { key: 'interlocks', label: 'Guard interlocks and light curtains tested', guidance: 'ANSI B11.19', critical: true, allowNa: true, problem: 'A guard interlock failed its test.' },
  { key: 'loto_removed', label: 'Locks, tags and tools removed; everyone clear', guidance: '1910.147(e)', critical: true, allowNa: false, problem: 'Locks, tags or tools are still on the line.' },
  { key: 'area_clear', label: 'Line area clear of people and material', guidance: '', critical: false, allowNa: true, problem: "The line area isn't clear of people and material." },
  { key: 'housekeeping', label: 'No spills, scrap or trip hazards', guidance: '1910.22(a)', critical: false, allowNa: true, problem: "Housekeeping isn't acceptable (spills, scrap or trip hazards)." },
  { key: 'ppe', label: 'Required PPE available and worn', guidance: '1910.132', critical: false, allowNa: true, problem: "Required PPE isn't available." },
  { key: 'lighting', label: 'Lighting adequate at every station', guidance: '', critical: false, allowNa: true, problem: 'Lighting is inadequate.' },
  { key: 'leaks', label: 'No hydraulic, air or fluid leaks', guidance: '', critical: false, allowNa: true, problem: 'There are hydraulic, air or fluid leaks.' },
  { key: 'warning_devices', label: 'Horns, beacons and warning devices working', guidance: '', critical: false, allowNa: true, problem: "Horns, beacons or light curtains aren't working." }
]

export type Answer = 'yes' | 'no' | 'na'
export type StartupResult = 'pass' | 'conditional' | 'hold'
export const STARTUP_RESULT_LABELS: Record<StartupResult, string> = { pass: 'All clear', conditional: 'Started with problems', hold: 'Line held' }

/** Same as forge_mfg_startup_check: a failed critical item holds the line; other problems start it conditionally. */
export const evaluateStartup = (answers: Record<string, string | undefined>, trainingGaps: string[] = []) => {
  const missing = MFG_STARTUP_CHECKLIST.filter(item => !['yes', 'no', 'na'].includes(answers[item.key] || '') || (answers[item.key] === 'na' && !item.allowNa))
  const failed = MFG_STARTUP_CHECKLIST.filter(item => answers[item.key] === 'no')
  const problems = [...failed.map(item => item.problem), ...trainingGaps]
  const result: StartupResult = failed.some(item => item.critical) ? 'hold' : problems.length ? 'conditional' : 'pass'

  return { complete: missing.length === 0, missing: missing.map(item => item.key), problems, result }
}

// ---------------------------------------------------------------------------
// Risk, noise and lifting
// ---------------------------------------------------------------------------

export type RiskBand = 'low' | 'medium' | 'high' | 'critical'
export const RISK_BAND_LABELS: Record<RiskBand, string> = { low: 'Low', medium: 'Medium', high: 'High', critical: 'Critical' }

export const riskBand = (severity?: number | null, likelihood?: number | null): RiskBand | null => {
  if (!severity || !likelihood) return null
  const score = severity * likelihood

  if (score <= 4) return 'low'
  if (score <= 9) return 'medium'
  if (score <= 16) return 'high'

  return 'critical'
}

/** OSHA 1910.95 table G-16: permitted hours at a level, 8 / 2^((L-90)/5). */
export const noisePermittedHours = (dba: number) => 8 / Math.pow(2, (dba - 90) / 5)

export type NoiseBand = 'below_action' | 'hearing_conservation' | 'over_pel'
export const NOISE_BAND_LABELS: Record<NoiseBand, string> = {
  below_action: 'Below the 85 dBA action level',
  hearing_conservation: 'Hearing conservation program required (85 dBA or more)',
  over_pel: 'Over the 90 dBA limit: engineering or administrative controls required'
}

export const noiseBand = (twaDba?: number | null): NoiseBand | null => {
  if (twaDba == null || !Number.isFinite(twaDba)) return null
  if (twaDba >= 90) return 'over_pel'

  return twaDba >= 85 ? 'hearing_conservation' : 'below_action'
}

/** Dose in percent from exposures [{ dba, hours }] (1910.95 appendix A); 100% equals a 90 dBA TWA. Levels under 80 dBA don't count. */
export const noiseDose = (exposures: { dba: number; hours: number }[]) =>
  Math.round(exposures.filter(item => item.dba >= 80).reduce((total, item) => total + item.hours / noisePermittedHours(item.dba), 0) * 1000) / 10

/** TWA dBA from a dose percent: 16.61 log10(D/100) + 90. */
export const twaFromDose = (dosePercent: number) => (dosePercent > 0 ? Math.round((16.61 * Math.log10(dosePercent / 100) + 90) * 10) / 10 : null)

// NIOSH frequency multiplier table (Waters 1994, table 5): [lifts/min, short V<30, short V>=30, moderate V<30, moderate V>=30, long V<30, long V>=30].
const FM_TABLE: number[][] = [
  [0.2, 1.0, 1.0, 0.95, 0.95, 0.85, 0.85],
  [0.5, 0.97, 0.97, 0.92, 0.92, 0.81, 0.81],
  [1, 0.94, 0.94, 0.88, 0.88, 0.75, 0.75],
  [2, 0.91, 0.91, 0.84, 0.84, 0.65, 0.65],
  [3, 0.88, 0.88, 0.79, 0.79, 0.55, 0.55],
  [4, 0.84, 0.84, 0.72, 0.72, 0.45, 0.45],
  [5, 0.8, 0.8, 0.6, 0.6, 0.35, 0.35],
  [6, 0.75, 0.75, 0.5, 0.5, 0.27, 0.27],
  [7, 0.7, 0.7, 0.42, 0.42, 0.22, 0.22],
  [8, 0.6, 0.6, 0.35, 0.35, 0.18, 0.18],
  [9, 0.52, 0.52, 0.3, 0.3, 0.0, 0.15],
  [10, 0.45, 0.45, 0.26, 0.26, 0.0, 0.13],
  [11, 0.41, 0.41, 0.0, 0.23, 0.0, 0.0],
  [12, 0.37, 0.37, 0.0, 0.21, 0.0, 0.0],
  [13, 0.0, 0.34, 0.0, 0.0, 0.0, 0.0],
  [14, 0.0, 0.31, 0.0, 0.0, 0.0, 0.0],
  [15, 0.0, 0.28, 0.0, 0.0, 0.0, 0.0]
]

/** The frequency multiplier; between rows the next row up (the lower multiplier), as forge_mfg_niosh_fm. */
export const nioshFm = (liftsPerMin: number, duration: LiftDuration, verticalIn: number) => {
  const row = FM_TABLE.find(item => item[0] >= Math.max(liftsPerMin || 0.2, 0))

  if (!row) return 0
  const column = (duration === 'short' ? 1 : duration === 'moderate' ? 3 : 5) + (verticalIn < 30 ? 0 : 1)

  return row[column]
}

export type Lift = { h: number; v: number; d: number; a?: number | null; perMin: number; duration?: LiftDuration; coupling?: LiftCoupling }

/** The multipliers and RWL in lb (US units), as forge_mfg_niosh_rwl, rounded to 0.1 lb. */
export const nioshRwl = ({ h, v, d, a, perMin, duration = 'long', coupling = 'fair' }: Lift) => {
  const hm = h <= 10 ? 1 : h > 25 ? 0 : 10 / h
  const vm = v > 70 || v < 0 ? 0 : 1 - 0.0075 * Math.abs(v - 30)
  const dm = d <= 10 ? 1 : d > 70 ? 0 : 0.82 + 1.8 / d
  const am = a == null ? 1 : a > 135 || a < 0 ? 0 : 1 - 0.0032 * a
  const fm = nioshFm(perMin, duration, v)
  const cm = coupling === 'good' ? 1 : coupling === 'poor' ? 0.9 : v < 30 ? 0.95 : 1
  const rwl = Math.round(51 * hm * vm * dm * am * fm * cm * 10) / 10

  return { hm, vm, dm, am, fm, cm, rwl }
}

export type LiftBand = 'acceptable' | 'increased' | 'high'
export const LIFT_BAND_LABELS: Record<LiftBand, string> = {
  acceptable: 'Acceptable for most workers (LI 1.0 or less)',
  increased: 'Increased risk (LI over 1.0)',
  high: 'High risk: redesign the lift (LI over 3.0)'
}

/** Lifting index load / RWL (99 when the lift isn't acceptable as set up), as forge_mfg_hazard_save. */
export const liftingIndex = (loadLb: number, rwl: number) => (rwl > 0 ? Math.round((loadLb / rwl) * 100) / 100 : 99)

export const liftBand = (index?: number | null): LiftBand | null => (index == null ? null : index > 3 ? 'high' : index > 1 ? 'increased' : 'acceptable')

/** Problems with a hazard as entered, the same as forge_mfg_hazard_save refuses. */
export const hazardProblems = (input: {
  category?: string
  description?: string
  severity?: number | null
  likelihood?: number | null
  residual_severity?: number | null
  residual_likelihood?: number | null
  controls?: { level?: string; text?: string }[]
  noise_twa_dba?: number | null
  lift_load_lb?: number | null
  lift_h_in?: number | null
  lift_v_in?: number | null
  lift_d_in?: number | null
  lift_per_min?: number | null
}) => {
  const problems: string[] = []
  const controls = input.controls || []

  if (!(HAZARD_CATEGORIES as readonly string[]).includes(input.category || '')) problems.push('Choose the kind of hazard.')
  if ((input.description || '').trim().length < 3) problems.push('Describe the hazard.')
  if (!input.severity || !input.likelihood || input.severity > 5 || input.likelihood > 5) problems.push('Rate severity and likelihood from 1 to 5.')
  if ((input.residual_severity == null) !== (input.residual_likelihood == null)) problems.push('Rate both residual severity and likelihood, or neither.')
  if (input.residual_severity && input.residual_likelihood && input.severity && input.likelihood && input.residual_severity * input.residual_likelihood > input.severity * input.likelihood)
    problems.push("The residual risk can't be higher than the risk before controls.")
  if (controls.some(item => !(CONTROL_LEVELS as readonly string[]).includes(item.level || '') || (item.text || '').trim().length < 2))
    problems.push('Each control needs its level (elimination to PPE) and what it is.')
  if (input.residual_severity && !controls.length) problems.push('List the controls that bring the risk down to the residual rating.')
  if (input.category === 'noise' && input.noise_twa_dba == null) problems.push('Give the 8-hour TWA noise level (dBA).')
  if (input.category === 'ergonomic_lifting' && input.lift_load_lb != null && [input.lift_h_in, input.lift_v_in, input.lift_d_in, input.lift_per_min].some(value => value == null))
    problems.push('For the lifting equation give the horizontal and vertical distances, the travel distance and the lifts per minute.')

  return problems
}

/** Controls sorted by the hierarchy, strongest first. */
export const sortControls = <T extends { level: string }>(controls: T[]) =>
  [...controls].sort((a, b) => CONTROL_LEVELS.indexOf(a.level as ControlLevel) - CONTROL_LEVELS.indexOf(b.level as ControlLevel))

/** The strongest level used, or null. Only PPE and administrative controls on a high risk is worth flagging. */
export const weakControlsOnly = (controls: { level: string }[], band: RiskBand | null) =>
  Boolean(band && ['high', 'critical'].includes(band) && controls.length && controls.every(item => item.level === 'administrative' || item.level === 'ppe'))

// ---------------------------------------------------------------------------
// Stops and changeovers
// ---------------------------------------------------------------------------

export const stopHoldsLine = (category: StopCategory, injury: boolean, asked: boolean) => injury || HOLDING_STOP_CATEGORIES.includes(category) || asked

/** Same as forge_mfg_changeover. */
export const changeoverProblems = (input: {
  to_product?: string
  energy_control?: string
  loto_procedure_id?: string | null
  alternative_protection?: string
  guards_restored?: boolean
  tools_removed?: boolean
  lineHasLoto: boolean
  lineOnHold?: boolean
}) => {
  const problems: string[] = []

  if (input.lineOnHold) problems.push('The line is on safety hold.')
  if (!(input.to_product || '').trim()) problems.push('Say what the line changes over to.')
  if (!(ENERGY_CONTROLS as readonly string[]).includes(input.energy_control || '')) problems.push('Say how hazardous energy was controlled.')
  if (input.energy_control === 'not_needed' && input.lineHasLoto) problems.push('Machines on this line have LOTO procedures: record lockout or the minor servicing exception.')
  if (input.energy_control === 'loto' && input.lineHasLoto && !input.loto_procedure_id) problems.push('Choose the LOTO procedure used.')
  if (input.energy_control === 'minor_servicing' && (input.alternative_protection || '').trim().length < 5)
    problems.push('Describe the alternative protection used for minor servicing (1910.147(a)(2)(ii)).')
  if (!input.guards_restored || !input.tools_removed) problems.push('Guards must be back in place and tools removed before the line restarts.')

  return problems
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

export type MfgSettings = { require_startup_check: boolean; block_untrained_crew: boolean; hazard_review_months: number; stop_review_days: number; reminder_days: number }
export const DEFAULT_MFG_SETTINGS: MfgSettings = { require_startup_check: true, block_untrained_crew: true, hazard_review_months: 12, stop_review_days: 3, reminder_days: 14 }

export const mfgSettingsProblems = (settings: Partial<MfgSettings>) => {
  const problems: string[] = []
  const between = (value: unknown, min: number, max: number) => Number.isInteger(Number(value)) && Number(value) >= min && Number(value) <= max

  if (!between(settings.hazard_review_months, 1, 36)) problems.push('Hazard reviews must be every 1 to 36 months.')
  if (!between(settings.stop_review_days, 1, 30)) problems.push('Stops must be reviewed within 1 to 30 days.')
  if (!between(settings.reminder_days, 1, 60)) problems.push('Reminders must start 1 to 60 days ahead.')

  return problems
}

// ---------------------------------------------------------------------------
// Dates and trends
// ---------------------------------------------------------------------------

const DAY = 86_400_000

export const daysBetween = (from: string, to: string) => Math.round((Date.parse(to.slice(0, 10) + 'T00:00:00Z') - Date.parse(from.slice(0, 10) + 'T00:00:00Z')) / DAY)

export type DueState = 'ok' | 'due_soon' | 'overdue'

export const dueState = (dueOn: string | null | undefined, today: string, windowDays: number): DueState => {
  if (!dueOn) return 'ok'
  const days = daysBetween(today, dueOn)

  if (days < 0) return 'overdue'

  return days <= windowDays ? 'due_soon' : 'ok'
}

/** A resumed stop must be reviewed within the setting's days. */
export const stopReviewDue = (stop: { status: string; resumed_at?: string | null; occurred_at: string }, settings: MfgSettings = DEFAULT_MFG_SETTINGS) => {
  if (stop.status === 'reviewed') return null
  const from = (stop.resumed_at || stop.occurred_at).slice(0, 10)

  return new Date(Date.parse(from + 'T00:00:00Z') + settings.stop_review_days * DAY).toISOString().slice(0, 10)
}

/** The last n months as YYYY-MM, oldest first. */
export const lastMonths = (today: string, count: number) => {
  const [year, month] = today.split('-').map(Number)

  return Array.from({ length: count }, (_, index) => new Date(Date.UTC(year, month - 1 - (count - 1 - index), 1)).toISOString().slice(0, 7))
}

/** Stops per month, split into injuries, holds and others. */
export const stopsByMonth = (stops: { occurred_at: string; injury: boolean; holds_line: boolean }[], months: string[]) =>
  months.map(month => {
    const inMonth = stops.filter(stop => stop.occurred_at.slice(0, 7) === month)

    return {
      month,
      total: inMonth.length,
      injuries: inMonth.filter(stop => stop.injury).length,
      holds: inMonth.filter(stop => stop.holds_line && !stop.injury).length,
      other: inMonth.filter(stop => !stop.holds_line && !stop.injury).length
    }
  })

/** Share of startup checks that passed, by month (null when none were done). */
export const startupPassRate = (checks: { check_date: string; result: StartupResult }[], months: string[]) =>
  months.map(month => {
    const inMonth = checks.filter(check => check.check_date.slice(0, 7) === month)

    return { month, checks: inMonth.length, passRate: inMonth.length ? Math.round((inMonth.filter(check => check.result === 'pass').length / inMonth.length) * 100) : null }
  })

/** Counts by key, largest first. */
export const countBy = <T>(rows: T[], key: (row: T) => string) => {
  const counts = new Map<string, number>()

  for (const row of rows) counts.set(key(row), (counts.get(key(row)) || 0) + 1)

  return [...counts.entries()].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
}

/** Days since the line's last injury stop (null when there has been none). */
export const daysSinceInjury = (stops: { occurred_at: string; injury: boolean }[], today: string) => {
  const last = stops.filter(stop => stop.injury).map(stop => stop.occurred_at.slice(0, 10)).sort().pop()

  return last ? Math.max(0, daysBetween(last, today)) : null
}

/** Whether a line needs a startup check for this shift today and hasn't had one. */
export const startupMissing = (line: { status: string; last_startup_on?: string | null }, today: string, settings: MfgSettings = DEFAULT_MFG_SETTINGS) =>
  settings.require_startup_check && line.status === 'active' && (!line.last_startup_on || line.last_startup_on < today)

// ---------------------------------------------------------------------------
// Display and input helpers (port slice 25b)
// ---------------------------------------------------------------------------

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export const isUuid = (value: unknown): value is string => typeof value === 'string' && UUID.test(value)

/** The calendar day (YYYY-MM-DD) in a time zone. */
export const todayIn = (timeZone: string, now = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now)

/** The hour (0-23) in a time zone. */
export const hourIn = (timeZone: string, now = new Date()) => Number(new Intl.DateTimeFormat('en-US', { timeZone, hour: '2-digit', hourCycle: 'h23' }).format(now)) % 24

export const formatDate = (iso: string | null | undefined) => {
  if (!iso) return ''
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number)

  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
}

/** "Mar 2026" for a YYYY-MM month. */
export const monthLabel = (month: string) => new Date(month + '-15T12:00:00Z').toLocaleDateString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' })

export const numberOrNull = (value: unknown) => {
  if (value === null || value === undefined || String(value).trim() === '') return null
  const number = Number(value)

  return Number.isFinite(number) ? number : null
}

export const DUE_STATE_LABELS: Record<DueState, string> = { ok: 'Current', due_soon: 'Due soon', overdue: 'Overdue' }

export const ANSWER_LABELS: Record<Answer, string> = { yes: 'Yes', no: 'No', na: 'N/A' }

export const REPORTED_VIA_LABELS: Record<string, string> = { app: 'Reported in the app', qr: 'Reported from the line QR' }

/** Startup reminders go out once the first shift should have started (company time). */
export const STARTUP_REMINDER_HOUR = 10

/**
 * What the hazard form shows while typing: the risk band before and after controls, the noise band and the permitted
 * hours at that level, and for a lift the NIOSH multipliers, RWL, lifting index and band (as forge_mfg_hazard_save
 * stores them). Values are form text; empty fields count as not given.
 */
export const hazardLiveResult = (input: {
  category?: string
  severity?: unknown
  likelihood?: unknown
  residual_severity?: unknown
  residual_likelihood?: unknown
  controls?: { level: string }[]
  noise_twa_dba?: unknown
  lift_load_lb?: unknown
  lift_h_in?: unknown
  lift_v_in?: unknown
  lift_d_in?: unknown
  lift_a_deg?: unknown
  lift_per_min?: unknown
  lift_duration?: string
  lift_coupling?: string
}) => {
  const band = riskBand(numberOrNull(input.severity), numberOrNull(input.likelihood))
  const residual = riskBand(numberOrNull(input.residual_severity), numberOrNull(input.residual_likelihood))
  const dba = input.category === 'noise' ? numberOrNull(input.noise_twa_dba) : null
  const noise = dba === null ? null : { band: noiseBand(dba) as NoiseBand, permittedHours: Math.round(noisePermittedHours(dba) * 100) / 100 }
  const load = numberOrNull(input.lift_load_lb)
  const h = numberOrNull(input.lift_h_in)
  const v = numberOrNull(input.lift_v_in)
  const d = numberOrNull(input.lift_d_in)
  const perMin = numberOrNull(input.lift_per_min)
  let lift: (ReturnType<typeof nioshRwl> & { index: number; band: LiftBand }) | null = null

  if (input.category === 'ergonomic_lifting' && load !== null && h !== null && v !== null && d !== null && perMin !== null) {
    const result = nioshRwl({
      h,
      v,
      d,
      a: numberOrNull(input.lift_a_deg),
      perMin,
      duration: (LIFT_DURATIONS as readonly string[]).includes(input.lift_duration || '') ? (input.lift_duration as LiftDuration) : 'long',
      coupling: (LIFT_COUPLINGS as readonly string[]).includes(input.lift_coupling || '') ? (input.lift_coupling as LiftCoupling) : 'fair'
    })

    const index = liftingIndex(load, result.rwl)

    lift = { ...result, index, band: liftBand(index) as LiftBand }
  }

  return { band, residual, weak: weakControlsOnly(input.controls || [], band), noise, lift }
}

// ---------------------------------------------------------------------------
// Scheduled reminders (port slice 25b): what is due a notice now. forgeManufacturingNotify sends them.
// ---------------------------------------------------------------------------


export type MfgSubjectKind = 'hazard_review' | 'stop_review' | 'startup_missing' | 'line_hold' | 'training_gap'

export type MfgNoticeStage = 'due_soon' | 'overdue' | 'open'

export type MfgDue = {
  subjectKind: MfgSubjectKind
  stage: MfgNoticeStage
  subjectId: string
  dueOn: string | null
  to: 'operate' | 'manage'
  locationId: string
  lineId: string
  title: string
  body: string
  link: string
}

export type DueLine = { id: string; line_number: string; name: string; location_id: string; status: string; hold_reason: string | null; held_at: string | null; last_startup_on: string | null }
export type DueHazard = { id: string; line_id: string; hazard_number: string; category: string; review_due_on: string | null; status: string }
export type DueStop = { id: string; line_id: string; stop_number: string; status: string; occurred_at: string; resumed_at: string | null }
export type DueGap = { line_id: string; check_id: string; check_number: string; check_date: string; names: string[] }

const noticeInWords = (left: number) => (left === 0 ? 'today' : left === 1 ? 'tomorrow' : `in ${left} days`)

/** What is due a notice now. `heldOn` gives the company date a line went on hold. */
export const mfgNoticesDue = (
  lines: DueLine[],
  hazards: DueHazard[],
  stops: DueStop[],
  gaps: DueGap[],
  { today, hour, settings, heldOn }: { today: string; hour: number; settings: MfgSettings; heldOn: (line: DueLine) => string | null }
): MfgDue[] => {
  const due: MfgDue[] = []
  const lineById = new Map(lines.filter(line => line.status !== 'archived').map(line => [line.id, line]))
  const name = (line: DueLine) => `${line.line_number} ${line.name}`

  for (const hazard of hazards) {
    const line = lineById.get(hazard.line_id)

    if (!line || hazard.status === 'closed' || !hazard.review_due_on) continue
    const left = daysBetween(today, hazard.review_due_on)

    if (left > settings.reminder_days) continue
    const what = HAZARD_CATEGORY_LABELS[hazard.category as HazardCategory] || hazard.category

    due.push({
      subjectKind: 'hazard_review',
      stage: left < 0 ? 'overdue' : 'due_soon',
      subjectId: hazard.id,
      dueOn: hazard.review_due_on,
      to: 'manage',
      locationId: line.location_id,
      lineId: line.id,
      title: left < 0 ? `Hazard review overdue: ${hazard.hazard_number} on ${line.line_number}` : `Hazard review due: ${hazard.hazard_number} on ${line.line_number}`,
      body:
        left < 0
          ? `The review of hazard ${hazard.hazard_number} (${what}) on ${name(line)} was due on ${formatDate(hazard.review_due_on)}.`
          : `The review of hazard ${hazard.hazard_number} (${what}) on ${name(line)} is due on ${formatDate(hazard.review_due_on)} (${noticeInWords(left)}).`,
      link: `/manufacturing/hazards/${hazard.id}/edit`
    })
  }

  for (const stop of stops) {
    const line = lineById.get(stop.line_id)

    if (!line || stop.status !== 'resumed') continue
    const reviewBy = stopReviewDue(stop, settings)

    if (!reviewBy || reviewBy >= today) continue
    due.push({
      subjectKind: 'stop_review',
      stage: 'overdue',
      subjectId: stop.id,
      dueOn: reviewBy,
      to: 'manage',
      locationId: line.location_id,
      lineId: line.id,
      title: `Safety stop not reviewed: ${stop.stop_number} on ${line.line_number}`,
      body: `Safety stop ${stop.stop_number} on ${name(line)} should have been reviewed by ${formatDate(reviewBy)}. Record the root cause and what was found.`,
      link: `/manufacturing/stops/${stop.id}`
    })
  }

  for (const line of lineById.values()) {
    if (hour >= STARTUP_REMINDER_HOUR && startupMissing(line, today, settings)) {
      due.push({
        subjectKind: 'startup_missing',
        stage: 'open',
        subjectId: line.id,
        dueOn: today,
        to: 'operate',
        locationId: line.location_id,
        lineId: line.id,
        title: `No startup check today: ${line.line_number}`,
        body: `${name(line)} is running but has no startup check for ${formatDate(today)}. Do the startup check before the line runs.`,
        link: `/manufacturing/lines/${line.id}/startup`
      })
    }

    if (line.status === 'safety_hold') {
      due.push({
        subjectKind: 'line_hold',
        stage: 'open',
        subjectId: line.id,
        dueOn: heldOn(line),
        to: 'manage',
        locationId: line.location_id,
        lineId: line.id,
        title: `Line on safety hold: ${line.line_number}`,
        body: `${name(line)} is on safety hold${line.hold_reason ? `: ${line.hold_reason}` : ''}. It stays stopped until the problem is fixed and released.`,
        link: `/manufacturing/lines/${line.id}`
      })
    }
  }

  for (const gap of gaps) {
    const line = lineById.get(gap.line_id)

    if (!line || !gap.names.length) continue
    due.push({
      subjectKind: 'training_gap',
      stage: 'open',
      subjectId: line.id,
      dueOn: gap.check_date,
      to: 'manage',
      locationId: line.location_id,
      lineId: line.id,
      title: `Crew without required training: ${line.line_number}`,
      body: `Startup check ${gap.check_number} on ${name(line)} (${formatDate(gap.check_date)}) had crew without current required training: ${gap.names.slice(0, 10).join('; ')}.`,
      link: `/manufacturing/lines/${line.id}#check-${gap.check_id}`
    })
  }

  return due
}
