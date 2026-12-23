/**
 * Port slice 30a: pure rules for Sanitation. The database scores inspections and records findings
 * (forge_sanitation_score, forge_sanitation_inspection_complete); scoreInspection here is the same rule, used to show
 * the score while the inspection is filled in. Kept free of server imports so the tests can load it.
 */

export type Severity = 'critical' | 'major' | 'minor' | 'observation'
export type RiskLevel = 'critical' | 'major' | 'minor'
export type Answer = 'pass' | 'fail' | 'na' | ''
export type ComplianceStatus = 'pass' | 'fail' | 'critical_fail' | 'released' | 'production_hold'
export type FindingStatus = 'open' | 'in_progress' | 'closed'
export type AreaStatus = 'critical' | 'major' | 'attention' | 'good'

export type Question = {
  id: string
  label: string
  description?: string
  riskLevel: RiskLevel
  regulationRef?: string
  autoFail?: boolean
  photoRequired?: boolean
  measurementRequired?: boolean
}

export type Section = { id: string; title: string; questions: Question[] }

export type Response = { answer?: Answer | string; notes?: string; photos?: string[] }
export type Responses = Record<string, Response>

export const TEMPLATE_CATEGORIES = {
  general: 'General',
  dust: 'Dust housekeeping',
  preop: 'Pre-operational',
  gmp: 'GMP',
  pest: 'Pest control',
  storage: 'Storage',
  grounds: 'Grounds',
  equipment: 'Equipment',
  chemical: 'Chemicals',
  waste: 'Waste',
  sanitary: 'Employee facilities',
  verification: 'Verification',
  spill: 'Spill cleanup',
  audit: 'Audit',
  custom: 'Custom'
} as const

export type TemplateCategory = keyof typeof TEMPLATE_CATEGORIES

export const AREA_TYPES = {
  area: 'Area',
  room: 'Room',
  line: 'Production line',
  equipment: 'Equipment',
  bin_silo: 'Bin or silo',
  pit_tunnel: 'Pit or tunnel',
  gallery: 'Gallery or headhouse',
  dock: 'Dock or loadout',
  warehouse: 'Warehouse',
  exterior: 'Exterior or grounds',
  other: 'Other'
} as const

export type AreaType = keyof typeof AREA_TYPES

export const SEVERITY_LABELS: Record<Severity, string> = {
  critical: 'Critical',
  major: 'Major',
  minor: 'Minor',
  observation: 'Observation'
}

export const COMPLIANCE_LABELS: Record<ComplianceStatus, string> = {
  pass: 'Pass',
  fail: 'Fail',
  critical_fail: 'Critical fail',
  released: 'Released for production',
  production_hold: 'Production hold'
}

export const FINDING_STATUS_LABELS: Record<FindingStatus, string> = {
  open: 'Open',
  in_progress: 'In progress',
  closed: 'Closed'
}

export const AREA_STATUS_LABELS: Record<AreaStatus, string> = {
  critical: 'Critical',
  major: 'Major',
  attention: 'Needs attention',
  good: 'Good'
}

/** 1.0's facility types and compliance frameworks (sanitation-module.ts), offered on the facility profile. */
export const FACILITY_TYPES = [
  'Grain Elevator',
  'Rice Mill',
  'Flour Mill',
  'Feed Mill',
  'Dry Corn Mill',
  'Soybean Processing',
  'Grain Storage',
  'Grain Warehouse',
  'Packaging Facility',
  'Bulk Loadout Facility',
  'Receiving Facility',
  'Seed Facility',
  'Ingredient Facility',
  'Animal Food Facility',
  'Human Food Facility',
  'Other'
] as const

export const COMPLIANCE_FRAMEWORKS = [
  'OSHA 29 CFR 1910.272',
  'OSHA 29 CFR 1910.22',
  'FDA 21 CFR Part 117',
  'FDA 21 CFR Part 507',
  'NFPA 660',
  'Company GMP Program',
  'Company Sanitation Program',
  'Customer-specific requirements',
  'SQF requirements',
  'BRCGS requirements',
  'HACCP-related sanitation controls',
  'Internal corporate standards',
  'State requirements',
  'Custom regulatory framework'
] as const

/** OSHA 29 CFR 1910.272(j)(2): dust in priority housekeeping areas may not exceed 1/8 inch. */
export const DEFAULT_DUST_THRESHOLD_IN = 0.125

/** Findings counted as recurring look back this far, in the same area. */
export const RECURRENCE_DAYS = 90

/** Days to close the corrective action opened for a finding. 1.0 set no due date. */
export const CAPA_DUE_DAYS: Record<'critical' | 'major', number> = { critical: 1, major: 7 }

/** Critical and major findings open a corrective action, as in 1.0. */
export const findingNeedsCapa = (severity: string) => severity === 'critical' || severity === 'major'

export const capaSeverity = (severity: string): 'critical' | 'high' | 'moderate' | 'low' =>
  severity === 'critical' ? 'critical' : severity === 'major' ? 'high' : severity === 'minor' ? 'moderate' : 'low'

const RANK: Record<string, number> = { critical: 3, major: 2, minor: 1 }

export type Score = {
  score: number
  complianceStatus: ComplianceStatus
  severityMax: RiskLevel | null
  failed: { questionKey: string; label: string; severity: RiskLevel }[]
  unanswered: string[]
  noNotes: string[]
  answered: number
  total: number
}

/** Same rule as forge_sanitation_score: only the checklist's questions count, severity comes from the question. */
export const scoreInspection = (sections: Section[], responses: Responses, preop: boolean): Score => {
  let score = 100
  let critical = false
  let major = false
  let severityMax: RiskLevel | null = null
  let total = 0
  const failed: Score['failed'] = []
  const unanswered: string[] = []
  const noNotes: string[] = []

  for (const section of sections || []) {
    for (const question of section.questions || []) {
      total += 1
      const response = responses?.[question.id] || {}
      const answer = String(response.answer || '').toLowerCase()

      if (!['pass', 'fail', 'na'].includes(answer)) {
        unanswered.push(question.id)
        continue
      }

      if (answer !== 'fail') continue
      if (!String(response.notes || '').trim()) noNotes.push(question.id)
      let severity: RiskLevel = question.autoFail ? 'critical' : question.riskLevel

      if (!RANK[severity]) severity = 'minor'
      if (severity === 'critical') critical = true
      else if (severity === 'major') {
        major = true
        score -= 10
      } else score -= 2
      if (!severityMax || RANK[severity] > RANK[severityMax]) severityMax = severity
      failed.push({ questionKey: question.id, label: question.label, severity })
    }
  }

  if (critical) score = 0
  score = Math.max(0, Math.min(100, score))

  const complianceStatus: ComplianceStatus = preop
    ? failed.length
      ? 'production_hold'
      : 'released'
    : critical
      ? 'critical_fail'
      : score >= 80 && !major
        ? 'pass'
        : 'fail'

  return { score, complianceStatus, severityMax, failed, unanswered, noNotes, answered: total - unanswered.length, total }
}

/** Whether the inspection can be completed, and if not, the first thing to fix. */
export const completionProblem = (result: Score, signed: boolean) => {
  if (result.unanswered.length)
    return `Answer every question before completing (${result.unanswered.length} left).`
  if (result.noNotes.length) return `Add notes to every failed question (${result.noNotes.length} without).`
  if (!signed) return 'The inspector must sign: draw a signature or type their name.'

  return null
}

/** Same rule as forge_sanitation_sections_problem, for the checklist editor. */
export const sectionsProblem = (sections: Section[]): string | null => {
  if (!Array.isArray(sections) || !sections.length) return 'Add at least one section.'
  if (sections.length > 40) return 'A checklist can have up to 40 sections.'
  const ids = new Set<string>()
  let total = 0

  for (const section of sections) {
    const title = String(section?.title || '').trim()

    if (!title || title.length > 200) return 'Every section needs a title (up to 200 characters).'
    if (!Array.isArray(section.questions) || !section.questions.length)
      return `Section "${section.title}" needs at least one question.`

    for (const question of section.questions) {
      total += 1
      if (!/^[a-z0-9][a-z0-9_-]{0,79}$/.test(String(question?.id || '')))
        return 'Every question needs an id of lowercase letters, numbers, dashes or underscores.'
      if (ids.has(question.id)) return `Question id "${question.id}" is used twice.`
      ids.add(question.id)
      const label = String(question.label || '').trim()

      if (!label || label.length > 300) return 'Every question needs a label (up to 300 characters).'
      if (!['critical', 'major', 'minor'].includes(question.riskLevel))
        return `Question "${question.label}" needs a risk level: critical, major or minor.`
      if (String(question.description || '').length > 2000 || String(question.regulationRef || '').length > 200)
        return `Question "${question.label}" has a description or reference that is too long.`
    }
  }

  if (total > 300) return 'A checklist can have up to 300 questions.'

  return null
}

/** A question id made from its label, unique among the ids already taken. */
export const questionId = (label: string, taken: Iterable<string>) => {
  const used = new Set(taken)

  const base =
    String(label || '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'question'

  let id = /^[a-z0-9]/.test(base) ? base : 'q-' + base
  let n = 2

  while (used.has(id)) id = `${base.slice(0, 55)}-${n++}`

  return id
}

/** Normalises checklist sections from the editor or the database (drops unknown keys, trims text). */
export const cleanSections = (input: unknown): Section[] =>
  (Array.isArray(input) ? input : []).map((section: any) => ({
    id: String(section?.id || '').trim(),
    title: String(section?.title || '').trim(),
    questions: (Array.isArray(section?.questions) ? section.questions : []).map((question: any) => {
      const out: Question = {
        id: String(question?.id || '').trim(),
        label: String(question?.label || '').trim(),
        riskLevel: (['critical', 'major', 'minor'].includes(question?.riskLevel) ? question.riskLevel : 'minor') as RiskLevel
      }

      const description = String(question?.description || '').trim()
      const regulationRef = String(question?.regulationRef || '').trim()

      if (description) out.description = description
      if (regulationRef) out.regulationRef = regulationRef
      if (question?.autoFail) out.autoFail = true
      if (question?.photoRequired) out.photoRequired = true
      if (question?.measurementRequired) out.measurementRequired = true

      return out
    })
  }))

export const questionCount = (sections: Section[]) =>
  (sections || []).reduce((sum, section) => sum + (section.questions?.length || 0), 0)

// ---------------------------------------------------------------------------
// Dust
// ---------------------------------------------------------------------------

export const MM_PER_INCH = 25.4

/** Depth in inches, rounded to 4 places as the database stores it. */
export const toInches = (depth: number, unit: 'in' | 'mm') =>
  Math.round((unit === 'mm' ? depth / MM_PER_INCH : depth) * 10000) / 10000

/** Same rule as the database: over the action level, in a priority housekeeping area. */
export const dustExceeds = (depthIn: number, thresholdIn: number, priority: boolean) =>
  priority && depthIn > thresholdIn

export const formatInches = (inches: number | string | null | undefined) => {
  const value = Number(inches)

  if (!Number.isFinite(value)) return ''

  return `${Number(value.toFixed(4))} in`
}

/** 0.125 in is "1/8 in"; other values are shown as decimals. */
export const thresholdLabel = (inches: number) =>
  Math.abs(inches - 0.125) < 1e-9 ? '1/8 in' : `${Number(inches.toFixed(4))} in`

// ---------------------------------------------------------------------------
// Findings and areas
// ---------------------------------------------------------------------------

/** Moves a finding can make: start work, close (with a note) and reopen (with a note). */
export const findingMoves = (status: string): FindingStatus[] =>
  status === 'open' ? ['in_progress', 'closed'] : status === 'in_progress' ? ['closed'] : status === 'closed' ? ['open'] : []

export const moveNeedsNote = (to: string) => to === 'closed' || to === 'open'

/** 1.0's heat map rule: critical with an open critical finding, major with an open major one or a recent dust alert. */
export const areaStatus = ({
  openCritical,
  openMajor,
  openAny,
  dustAlert
}: {
  openCritical: number
  openMajor: number
  openAny: number
  dustAlert: boolean
}): AreaStatus =>
  openCritical > 0 ? 'critical' : openMajor > 0 || dustAlert ? 'major' : openAny > 0 ? 'attention' : 'good'

/** Average score of completed inspections (one decimal), or null with none. */
export const averageScore = (scores: (number | string | null | undefined)[]) => {
  const values = scores
    .filter(value => value !== null && value !== undefined && String(value).trim() !== '')
    .map(Number)
    .filter(value => Number.isFinite(value))

  if (!values.length) return null

  return Math.round((values.reduce((sum, value) => sum + value, 0) / values.length) * 10) / 10
}

/** A compliance status that counts as a failure for the overview. */
export const isFailedStatus = (status: string | null | undefined) =>
  status === 'fail' || status === 'critical_fail' || status === 'production_hold'

// ---------------------------------------------------------------------------
// Input helpers
// ---------------------------------------------------------------------------

export const isUuid = (value: unknown) =>
  typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)

export const text = (value: unknown, max: number) => {
  const out = String(value ?? '').trim()

  return out ? out.slice(0, max) : null
}

export const uuidOrNull = (value: unknown) => (isUuid(value) ? (value as string) : null)

export const pick = <T extends string>(value: unknown, allowed: readonly T[], fallback: T): T =>
  allowed.includes(value as T) ? (value as T) : fallback

/** Database errors are written for people; anything else becomes the fallback. */
export const friendly = (error: { message?: string; code?: string } | null | undefined, fallback: string) => {
  const message = String(error?.message || '')

  if (!message) return fallback
  if (/violates|duplicate key|syntax|function|column|relation|permission denied for/i.test(message)) return fallback

  return message
}

// ---------------------------------------------------------------------------
// Port slice 30b: schedule, cleaning tasks, verifications, chemicals, compressed air
// ---------------------------------------------------------------------------

export const FREQUENCIES = {
  hourly: 'Hourly',
  shift: 'Every shift (8 hours)',
  daily: 'Daily',
  weekly: 'Weekly',
  biweekly: 'Every 2 weeks',
  monthly: 'Monthly',
  quarterly: 'Quarterly',
  semiannual: 'Every 6 months',
  annual: 'Yearly'
} as const

export type Frequency = keyof typeof FREQUENCIES

/** The next due time after `from` (same steps as forge_sanitation_advance; months keep the day of the month). */
export const advance = (from: Date, frequency: string) => {
  const next = new Date(from.getTime())
  const hours: Record<string, number> = { hourly: 1, shift: 8, daily: 24, weekly: 168, biweekly: 336 }
  const months: Record<string, number> = { monthly: 1, quarterly: 3, semiannual: 6, annual: 12 }

  if (hours[frequency]) next.setTime(next.getTime() + hours[frequency] * 3600000)
  else if (months[frequency]) {
    const day = next.getUTCDate()

    next.setUTCDate(1)
    next.setUTCMonth(next.getUTCMonth() + months[frequency])
    next.setUTCDate(Math.min(day, new Date(Date.UTC(next.getUTCFullYear(), next.getUTCMonth() + 1, 0)).getUTCDate()))
  } else next.setTime(next.getTime() + 86400000)

  return next
}

/** The first due time after `now`, stepping on from `due` (missed periods are skipped, not piled up). */
export const nextAfter = (due: Date, frequency: string, now: Date) => {
  let next = due
  let steps = 0

  while (next.getTime() <= now.getTime() && steps < 100000) {
    next = advance(next, frequency)
    steps += 1
  }

  return next
}

export const VERIFICATION_METHODS = {
  visual: 'Visual',
  atp: 'ATP swab (RLU)',
  swab: 'Micro swab',
  flashlight: 'Flashlight',
  white_glove: 'White glove',
  other: 'Other'
} as const

export type VerificationMethod = keyof typeof VERIFICATION_METHODS

export const CHEMICAL_PURPOSES = {
  cleaner: 'Cleaner',
  sanitizer: 'Sanitizer',
  disinfectant: 'Disinfectant',
  degreaser: 'Degreaser',
  other: 'Other'
} as const

export type TaskStatus = 'scheduled' | 'in_progress' | 'awaiting_verification' | 'reclean_required' | 'verified' | 'closed' | 'cancelled'

export const TASK_STATUS_LABELS: Record<TaskStatus, string> = {
  scheduled: 'Scheduled',
  in_progress: 'In progress',
  awaiting_verification: 'Awaiting verification',
  reclean_required: 'Reclean required',
  verified: 'Verified',
  closed: 'Closed',
  cancelled: 'Cancelled'
}

export const OPEN_TASK_STATUSES: TaskStatus[] = ['scheduled', 'in_progress', 'awaiting_verification', 'reclean_required']

/** Overdue: past due and the cleaning itself isn't done (awaiting verification is done cleaning). */
export const taskOverdue = (task: { status: string; due_at: string | Date }, now = new Date()) =>
  ['scheduled', 'in_progress', 'reclean_required'].includes(task.status) && new Date(task.due_at).getTime() < now.getTime()

export const canStartTask = (status: string) => status === 'scheduled' || status === 'reclean_required'

export const canCancelTask = (status: string) => status === 'scheduled' || status === 'in_progress' || status === 'reclean_required'

/** Whether a verifier may verify: independent verification keeps the cleaner from verifying their own work. */
export const verifierAllowed = ({ independent, completedBy, verifier }: { independent: boolean; completedBy: string | null; verifier: string }) =>
  !(independent && completedBy && completedBy === verifier)

export type AirStatus = 'requested' | 'approved' | 'denied' | 'completed' | 'verified' | 'cancelled'

export const AIR_STATUS_LABELS: Record<AirStatus, string> = {
  requested: 'Waiting for approval',
  approved: 'Approved',
  denied: 'Denied',
  completed: 'Done, to check',
  verified: 'Checked',
  cancelled: 'Cancelled'
}

/** The six checks; the first three are required to approve (OSHA 1910.272(j)(3)). */
export const AIR_CHECKS = [
  { key: 'equipment_status_confirmed', label: 'Equipment in the area is shut down or its status confirmed', required: true },
  { key: 'ignition_sources_addressed', label: 'Ignition sources in the area are shut down or controlled', required: true },
  { key: 'other_ignition_controlled', label: 'Other ignition sources (hot work, open flames, electrical) are controlled', required: true },
  { key: 'ppe_confirmed', label: 'PPE confirmed (eye, hearing, respiratory)', required: false },
  { key: 'area_barricaded', label: 'Area barricaded and people kept out', required: false },
  { key: 'dust_collection_reviewed', label: 'Dust collection reviewed; vacuuming or sweeping considered first', required: false }
] as const

export type AirCheckKey = (typeof AIR_CHECKS)[number]['key']

/** Required checks not yet confirmed (empty when the request can be approved). */
export const airMissing = (checks: Partial<Record<AirCheckKey, boolean>>) =>
  AIR_CHECKS.filter(check => check.required && !checks[check.key]).map(check => check.label)

export const airMoves = (status: string): ('approve' | 'deny' | 'complete' | 'verify' | 'cancel')[] =>
  status === 'requested' ? ['approve', 'deny', 'cancel'] : status === 'approved' ? ['complete', 'cancel'] : status === 'completed' ? ['verify'] : []

// ---------------------------------------------------------------------------
// Port slice 30c: spills, concern reports, pest devices and checks, environmental samples
// ---------------------------------------------------------------------------

export type SpillStatus = 'reported' | 'cleanup_in_progress' | 'cleaned' | 'verified' | 'closed'

export const SPILL_STATUS_LABELS: Record<SpillStatus, string> = {
  reported: 'Reported',
  cleanup_in_progress: 'Clean-up in progress',
  cleaned: 'Cleaned',
  verified: 'Verified',
  closed: 'Closed'
}

export type SpillMove = 'start' | 'cleaned' | 'verify' | 'close'

/** Forward-only moves (same as forge_sanitation_spill_move); clean-up moves need clean, verify and close need verify. */
export const spillMoves = (status: string): SpillMove[] =>
  status === 'reported' ? ['start', 'cleaned'] : status === 'cleanup_in_progress' ? ['cleaned'] : status === 'cleaned' ? ['verify'] : status === 'verified' ? ['close'] : []

export const spillMoveRight = (move: SpillMove): 'clean' | 'verify' => (move === 'verify' || move === 'close' ? 'verify' : 'clean')

export const SPILL_HAZARDS = [
  { key: 'slip_fall_hazard', label: 'Slip or fall hazard' },
  { key: 'dust_hazard', label: 'Combustible dust hazard' },
  { key: 'contamination_concern', label: 'Possible product contamination' },
  { key: 'pest_concern', label: 'Could attract pests' }
] as const

export const CONCERN_TYPES = {
  dust: 'Dust',
  grain_spill: 'Grain spill',
  pest: 'Pests',
  chemical: 'Chemical',
  trash: 'Trash',
  equipment: 'Equipment',
  water: 'Water or leaks',
  drain: 'Drains',
  food_contamination: 'Food contamination',
  foreign_material: 'Foreign material',
  employee_gmp: 'Employee practices (GMP)',
  grounds: 'Grounds',
  other: 'Other'
} as const

export type ConcernStatus = 'open' | 'in_review' | 'resolved' | 'dismissed' | 'converted'

export const CONCERN_STATUS_LABELS: Record<ConcernStatus, string> = {
  open: 'Open',
  in_review: 'In review',
  resolved: 'Resolved',
  dismissed: 'Dismissed',
  converted: 'Made a finding'
}

export const concernMoves = (status: string): ('review' | 'resolve' | 'dismiss' | 'convert')[] =>
  status === 'open' ? ['review', 'resolve', 'dismiss', 'convert'] : status === 'in_review' ? ['resolve', 'dismiss', 'convert'] : []

export const DEVICE_TYPES = {
  trap: 'Trap',
  bait_station: 'Bait station',
  light_trap: 'Insect light trap',
  glue_board: 'Glue board',
  monitor: 'Monitor',
  other: 'Other'
} as const

export const TARGET_PESTS = { rodent: 'Rodents', insect: 'Insects', bird: 'Birds', other: 'Other' } as const

export const PEST_FREQUENCIES = { daily: 'Daily', weekly: 'Weekly', biweekly: 'Every 2 weeks', monthly: 'Monthly', quarterly: 'Quarterly' } as const

export const ACTIVITY_LEVELS = { none: 'None', low: 'Low', moderate: 'Moderate', high: 'High' } as const

export type ActivityLevel = keyof typeof ACTIVITY_LEVELS

/** The finding a pest check opens (same as forge_sanitation_pest_severity), or null. */
export const pestSeverity = ({ activity, nesting, productExposure }: { activity: string; nesting?: boolean; productExposure?: boolean }): Severity | null =>
  productExposure ? 'critical' : activity === 'high' || nesting ? 'major' : activity === 'moderate' ? 'minor' : null

/** A device's check is due (active, not archived, next check passed). */
export const deviceDue = (device: { status: string; next_check_at: string | null }, now = new Date()) =>
  device.status === 'active' && Boolean(device.next_check_at) && new Date(device.next_check_at as string).getTime() <= now.getTime()

export const SAMPLE_TYPES = { atp: 'ATP', swab: 'Micro swab', air: 'Air', water: 'Water', product: 'Product', other: 'Other' } as const

export type SampleStatus = 'pending' | 'passed' | 'failed' | 'cancelled'

export const SAMPLE_STATUS_LABELS: Record<SampleStatus, string> = { pending: 'Awaiting result', passed: 'Passed', failed: 'Failed', cancelled: 'Cancelled' }

/** The default finding severity for a failed sample: critical in a food-contact zone, major otherwise. */
export const sampleFailSeverity = (foodContactZone: boolean): Severity => (foodContactZone ? 'critical' : 'major')

// ---------------------------------------------------------------------------
// Notices
// ---------------------------------------------------------------------------

/**
 * forge_notification_events.event_type for each Sanitation notice (source_module says "sanitation"). The database
 * takes only small letters and underscores there and refuses the notice otherwise (tests/notification-event-names.test.cjs).
 */
export const SANITATION_NOTICES = [
  'dust_alert',
  'critical_finding',
  'sample_failed',
  'spill_reported',
  'concern_reported',
  'concern_closed',
  'task_assigned',
  'reclean_required',
  'air_requested',
  'air_approved',
  'air_denied'
] as const

export type SanitationNotice = (typeof SANITATION_NOTICES)[number]
