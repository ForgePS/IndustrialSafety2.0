/**
 * Port slice 27: Analytics rules (1.0's Safety Intelligence Center and Performance Report). Pure functions only, so they
 * run under `node --experimental-strip-types` in unit tests. The server code in forgeAnalytics.ts loads the records and
 * calls these.
 *
 * Fixed from 1.0:
 * - Every count uses the record's own date (occurred, inspected, completed), not when it was entered.
 * - Trends are zero-filled for every month, for every series.
 * - Training rate is completions over assignments due (1.0 divided completions by themselves).
 * - KPIs 1.0 hard-coded (scan completions, inspection score, "0 open") are left out instead of showing 0.
 * - "Open" uses each module's real statuses instead of guessing from the status text.
 */

import { addDaysIso, computeSafetyIndex, lastMonths, safetyGrade } from './forgeDashboardRules.ts'
import { oshaRate } from './forgeOshaRules.ts'

export { computeSafetyIndex, safetyGrade }

const DAY_MS = 86_400_000

export const isoDay = (value: string | null | undefined) => (value ? String(value).slice(0, 10) : '')

const daysBetween = (from: string, to: string) => Math.round((Date.parse(to + 'T00:00:00Z') - Date.parse(from + 'T00:00:00Z')) / DAY_MS)

const round = (value: number, places = 1) => Math.round(value * 10 ** places) / 10 ** places

export const percent = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 100) : null)

// ---------------------------------------------------------------------------
// Safety Intelligence Center: periods, tabs, windows
// ---------------------------------------------------------------------------

export const ANALYTICS_PERIODS = {
  '3m': { label: 'Last 3 months', short: '3 months', months: 3 },
  '6m': { label: 'Last 6 months', short: '6 months', months: 6 },
  '1y': { label: 'Last 12 months', short: '12 months', months: 12 }
} as const

export type AnalyticsPeriod = keyof typeof ANALYTICS_PERIODS

export const ANALYTICS_PERIOD_KEYS = Object.keys(ANALYTICS_PERIODS) as AnalyticsPeriod[]

export const parsePeriod = (value: unknown): AnalyticsPeriod => (ANALYTICS_PERIOD_KEYS.includes(value as AnalyticsPeriod) ? (value as AnalyticsPeriod) : '6m')

export const ANALYTICS_TABS = [
  { key: 'overview', label: 'Overview' },
  { key: 'safety', label: 'Safety Performance' },
  { key: 'operations', label: 'Operations' },
  { key: 'dot', label: 'DOT Compliance' },
  { key: 'hotspots', label: 'Injury Hotspots' }
] as const

export type AnalyticsTab = (typeof ANALYTICS_TABS)[number]['key']

export const parseTab = (value: unknown): AnalyticsTab => (ANALYTICS_TABS.some(tab => tab.key === value) ? (value as AnalyticsTab) : 'overview')

/** The first day of a period: whole calendar months, ending with the current month (so trends line up with it). */
export const periodStart = (todayIso: string, period: AnalyticsPeriod) => lastMonths(todayIso, ANALYTICS_PERIODS[period].months)[0] + '-01'

export const inRange = (day: string, from: string, to: string) => Boolean(day) && day >= from && day <= to

/** Counts per month for the given months (YYYY-MM), zero-filled. */
export const monthlyCounts = (days: string[], months: string[]) => {
  const counts = new Map(months.map(month => [month, 0]))

  for (const day of days) {
    const month = day.slice(0, 7)

    if (counts.has(month)) counts.set(month, (counts.get(month) || 0) + 1)
  }

  return months.map(month => ({ month, count: counts.get(month) || 0 }))
}

/** Counts by label, largest first, at most `limit` (the rest summed into "Other"). */
export const countBy = (labels: string[], limit = 8) => {
  const counts = new Map<string, number>()

  for (const label of labels) counts.set(label, (counts.get(label) || 0) + 1)

  const sorted = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([label, count]) => ({ label, count }))

  if (sorted.length <= limit) return sorted
  const other = sorted.slice(limit - 1).reduce((sum, item) => sum + item.count, 0)

  return [...sorted.slice(0, limit - 1), { label: 'Other', count: other }]
}

// ---------------------------------------------------------------------------
// Module statuses (2.0's own values)
// ---------------------------------------------------------------------------

export const INCIDENT_OPEN = ['draft', 'submitted', 'returned', 'approved']
export const INSPECTION_DONE = ['approved', 'closed']
export const OBSERVATION_OPEN = ['submitted', 'review', 'action_required']
export const CAPA_OPEN = ['open', 'in_progress', 'pending_verification']
export const CAPA_DONE = ['closed', 'verified']

export const isPositiveObservation = (type: string | null | undefined) => type === 'SAFE' || type === 'IMPROVEMENT'
export const isUnsafeObservation = (type: string | null | undefined) => type === 'UNSAFE' || type === 'NEAR_MISS'

/** Is an observation high risk (high, critical or extreme band)? */
export const isHighRiskBand = (band: string | null | undefined) => ['high', 'critical', 'extreme', 'very_high'].includes(String(band || '').toLowerCase())

// ---------------------------------------------------------------------------
// Observation impact on a score (1.0 observations-helpers)
// ---------------------------------------------------------------------------

/** Points an unsafe observation takes off a score, by risk band (1.0: low 1, medium 3, high 6, critical 10). */
export const observationRiskPoints = (band: string | null | undefined) => {
  const key = String(band || '').toLowerCase()

  if (['critical', 'extreme', 'very_high'].includes(key)) return 10
  if (key === 'high') return 6
  if (['moderate', 'medium'].includes(key)) return 3

  return 1
}

export type ImpactObservation = { type: string | null; band: string | null; status: string | null; day: string }

/**
 * 1.0's observation impact. Each unsafe observation takes off its risk points, half of them while it is closed. The
 * total fades after 30, 60 and 90 days without an unsafe observation or incident (to 2/3, 1/3, then nothing). Each
 * positive observation adds 1, at most 5.
 */
export const observationImpact = ({ observations, lastIncidentDay, todayIso }: { observations: ImpactObservation[]; lastIncidentDay: string | null; todayIso: string }) => {
  let deduction = 0
  let lastUnsafe = ''

  for (const item of observations) {
    if (!isUnsafeObservation(item.type)) continue
    const points = observationRiskPoints(item.band)

    deduction += item.status === 'closed' || item.status === 'no_action' ? points / 2 : points
    if (item.day > lastUnsafe) lastUnsafe = item.day
  }

  const lastEvent = [lastUnsafe, lastIncidentDay || ''].sort().pop() || ''

  if (deduction > 0 && lastEvent) {
    const quiet = daysBetween(lastEvent, todayIso)

    if (quiet >= 90) deduction = 0
    else if (quiet >= 60) deduction /= 3
    else if (quiet >= 30) deduction = (deduction * 2) / 3
  }

  const credit = Math.min(observations.filter(item => isPositiveObservation(item.type)).length, 5)

  return { deduction: round(deduction), credit }
}

// ---------------------------------------------------------------------------
// Group (department or location) scores
// ---------------------------------------------------------------------------

export type ScoreInput = {
  openIncidents: number
  totalIncidents: number
  inspections: number
  training: number
  observations: ImpactObservation[]
  lastIncidentDay: string | null
}

/** The Safety Index for a group's records, less its observation deduction, plus its observation credit. */
export const groupScore = (input: ScoreInput, todayIso: string) => {
  const index = computeSafetyIndex({ openIncidents: input.openIncidents, totalIncidents: input.totalIncidents, inspectionCount: input.inspections, trainingCount: input.training })
  const impact = observationImpact({ observations: input.observations, lastIncidentDay: input.lastIncidentDay, todayIso })
  const score = Math.round(Math.min(Math.max(index - impact.deduction + impact.credit, 0), 100))

  return { index, score, grade: safetyGrade(score), ...impact }
}

// ---------------------------------------------------------------------------
// Insights (rules, as in 1.0; not AI)
// ---------------------------------------------------------------------------

export type InsightInput = {
  openIncidents: number | null
  injuries: number | null
  inspections: number | null
  inspectionsDone: number | null
  unsafeObservations: number | null
  highRiskObservations: number | null
  positiveObservations: number | null
  observations: number | null
  overdueActions: number | null
  overdueTraining: number | null
  dotCompliance: number | null
  previousIncidents: number | null
  incidents: number | null
}

export type Insight = { tone: 'danger' | 'warning' | 'success' | 'info'; text: string; href?: string }

const plural = (count: number, one: string, many = one + 's') => `${count} ${count === 1 ? one : many}`

export const insightsFor = (input: InsightInput): Insight[] => {
  const list: Insight[] = []

  if (input.openIncidents) list.push({ tone: 'warning', text: `${plural(input.openIncidents, 'incident')} from this period ${input.openIncidents === 1 ? 'is' : 'are'} still open.`, href: '/incidents' })
  if (input.injuries) list.push({ tone: 'danger', text: `${plural(input.injuries, 'incident')} involved an injury.`, href: '/incidents' })

  if (input.incidents !== null && input.previousIncidents !== null && input.previousIncidents > 0) {
    const change = Math.round(((input.incidents - input.previousIncidents) / input.previousIncidents) * 100)

    if (change >= 20) list.push({ tone: 'warning', text: `Incidents are up ${change}% on the previous period.`, href: '/incidents' })
    else if (change <= -20) list.push({ tone: 'success', text: `Incidents are down ${Math.abs(change)}% on the previous period.` })
  }

  if (input.overdueActions) list.push({ tone: 'danger', text: `${plural(input.overdueActions, 'corrective action')} ${input.overdueActions === 1 ? 'is' : 'are'} overdue.`, href: '/corrective-actions' })
  if (input.overdueTraining) list.push({ tone: 'warning', text: `${plural(input.overdueTraining, 'training assignment')} ${input.overdueTraining === 1 ? 'is' : 'are'} overdue.`, href: '/training?status=overdue' })
  if (input.highRiskObservations) list.push({ tone: 'danger', text: `${plural(input.highRiskObservations, 'high-risk unsafe observation')} reported.`, href: '/observations' })

  if (input.inspections && input.inspectionsDone !== null) {
    const done = percent(input.inspectionsDone, input.inspections) as number

    if (done < 80) list.push({ tone: 'warning', text: `Only ${done}% of inspections in this period are complete.`, href: '/inspections' })
  }

  if (input.observations && input.positiveObservations !== null) {
    const share = percent(input.positiveObservations, input.observations) as number

    if (share >= 50) list.push({ tone: 'success', text: `${share}% of observations are positive (safe work or improvements).` })
    else if (input.unsafeObservations && share < 20) list.push({ tone: 'info', text: `Few positive observations (${share}%): recognising safe work helps.`, href: '/observations' })
  }

  if (input.dotCompliance !== null && input.dotCompliance < 100) list.push({ tone: input.dotCompliance < 80 ? 'danger' : 'warning', text: `Driver files are ${input.dotCompliance}% compliant.`, href: '/dot' })

  if (!list.length) list.push({ tone: 'success', text: 'Nothing needs attention in this period.' })

  return list
}

// ---------------------------------------------------------------------------
// Performance Report: periods
// ---------------------------------------------------------------------------

export const PERF_PRESETS = {
  this_month: 'This month',
  last_month: 'Last month',
  this_quarter: 'This quarter',
  last_quarter: 'Last quarter',
  ytd: 'Year to date',
  last_year: 'Last year',
  last_12_months: 'Last 12 months',
  custom: 'Custom'
} as const

export type PerfPreset = keyof typeof PERF_PRESETS

export const PERF_MAX_DAYS = 3 * 366

const monthStart = (year: number, month: number) => new Date(Date.UTC(year, month, 1)).toISOString().slice(0, 10)
const monthEnd = (year: number, month: number) => new Date(Date.UTC(year, month + 1, 0)).toISOString().slice(0, 10)

/** The date range for a preset. Custom ranges are checked: both dates, in order, at most three years. */
export const perfRange = (preset: string, from: string | null | undefined, to: string | null | undefined, todayIso: string): { from: string; to: string; preset: PerfPreset } | { error: string } => {
  const year = Number(todayIso.slice(0, 4))
  const month = Number(todayIso.slice(5, 7)) - 1
  const quarter = Math.floor(month / 3)

  switch (preset) {
    case 'this_month':
      return { preset, from: monthStart(year, month), to: todayIso }
    case 'last_month':
      return { preset, from: monthStart(year, month - 1), to: monthEnd(year, month - 1) }
    case 'this_quarter':
      return { preset, from: monthStart(year, quarter * 3), to: todayIso }
    case 'last_quarter':
      return { preset, from: monthStart(year, quarter * 3 - 3), to: monthEnd(year, quarter * 3 - 1) }
    case 'last_year':
      return { preset, from: `${year - 1}-01-01`, to: `${year - 1}-12-31` }
    case 'last_12_months':
      return { preset, from: addDaysIso(todayIso, -364), to: todayIso }

    case 'custom': {
      const start = isoDay(from)
      const end = isoDay(to)

      if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(end) || Number.isNaN(Date.parse(start)) || Number.isNaN(Date.parse(end))) return { error: 'Enter both dates.' }
      if (end < start) return { error: 'The end date is before the start date.' }
      if (daysBetween(start, end) > PERF_MAX_DAYS) return { error: 'Choose a period of three years or less.' }

      return { preset, from: start, to: end }
    }

    default:
      return { preset: 'ytd', from: `${year}-01-01`, to: todayIso }
  }
}

// ---------------------------------------------------------------------------
// Performance Report: groups, sections, metrics
// ---------------------------------------------------------------------------

export const PERF_GROUP_BY = { location: 'Location', division: 'Division', department: 'Department' } as const
export type PerfGroupBy = keyof typeof PERF_GROUP_BY

export const parseGroupBy = (value: unknown): PerfGroupBy => (value === 'division' || value === 'department' ? value : 'location')

export const NO_GROUP_LABEL: Record<PerfGroupBy, string> = { location: 'No location', division: 'No division', department: 'No department' }

export type MetricFormat = 'count' | 'percent' | 'rate' | 'hours' | 'days' | 'score'

export type MetricDefinition = { key: string; label: string; format: MetricFormat; better: 'higher' | 'lower' | null }

export type SectionDefinition = { key: string; label: string; permission: string | null; metrics: MetricDefinition[] }

const m = (key: string, label: string, format: MetricFormat = 'count', better: 'higher' | 'lower' | null = null): MetricDefinition => ({ key, label, format, better })

/** The report's sections, each read with its module's view permission (null: computed from the others). */
export const PERF_SECTIONS: SectionDefinition[] = [
  {
    key: 'incidents',
    label: 'Incidents',
    permission: 'incidents.view',
    metrics: [
      m('total', 'Incidents', 'count', 'lower'),
      m('injuries', 'Injuries', 'count', 'lower'),
      m('near_misses', 'Near misses'),
      m('vehicle', 'Vehicle'),
      m('property_damage', 'Property damage', 'count', 'lower'),
      m('open', 'Open', 'count', 'lower'),
      m('closed_pct', 'Closed', 'percent', 'higher')
    ]
  },
  {
    key: 'osha',
    label: 'OSHA recordables',
    permission: 'osha.view',
    metrics: [
      m('recordable', 'Recordable cases', 'count', 'lower'),
      m('days_away', 'Days-away cases', 'count', 'lower'),
      m('restricted', 'Restricted or transfer cases', 'count', 'lower'),
      m('other', 'Other recordable', 'count', 'lower'),
      m('lost_days', 'Days away', 'days', 'lower'),
      m('restricted_days', 'Restricted days', 'days', 'lower'),
      m('hours', 'Hours worked', 'hours'),
      m('trir', 'TRIR', 'rate', 'lower'),
      m('dart', 'DART', 'rate', 'lower')
    ]
  },
  {
    key: 'workers_comp',
    label: "Workers' comp",
    permission: 'workers_comp.view',
    metrics: [m('claims', 'New claims', 'count', 'lower'), m('active', 'Active claims', 'count', 'lower')]
  },
  {
    key: 'observations',
    label: 'Observations',
    permission: 'observations.view',
    metrics: [
      m('total', 'Observations', 'count', 'higher'),
      m('positive_pct', 'Positive', 'percent', 'higher'),
      m('unsafe', 'Unsafe or near miss', 'count', 'lower'),
      m('high_risk', 'High risk', 'count', 'lower'),
      m('open', 'Open', 'count', 'lower')
    ]
  },
  {
    key: 'inspections',
    label: 'Inspections',
    permission: 'inspections.view',
    metrics: [m('total', 'Inspections', 'count', 'higher'), m('done', 'Completed', 'count', 'higher'), m('done_pct', 'Completed', 'percent', 'higher')]
  },
  {
    key: 'training',
    label: 'Training',
    permission: 'training.view',
    metrics: [
      m('completions', 'Completions', 'count', 'higher'),
      m('due', 'Assignments due', 'count'),
      m('on_time_pct', 'Due assignments completed', 'percent', 'higher'),
      m('overdue', 'Overdue now', 'count', 'lower'),
      m('expired', 'Expired certifications', 'count', 'lower'),
      m('expiring', 'Expiring in 30 days', 'count', 'lower')
    ]
  },
  {
    key: 'corrective_actions',
    label: 'Corrective actions',
    permission: 'corrective_actions.view',
    metrics: [
      m('opened', 'Opened', 'count'),
      m('closed', 'Closed', 'count', 'higher'),
      m('due', 'Due', 'count'),
      m('on_time_pct', 'Closed on time', 'percent', 'higher'),
      m('overdue', 'Overdue now', 'count', 'lower')
    ]
  },
  {
    // Port slice 29 (1.0's report section): actions issued in the period by type; people and points counting today.
    key: 'discipline',
    label: 'Disciplinary actions',
    permission: 'personnel.discipline.view',
    metrics: [
      m('actions', 'Actions issued', 'count', 'lower'),
      m('coaching', 'Coaching', 'count'),
      m('verbal_warning', 'Verbal', 'count'),
      m('written_warning', 'Written', 'count'),
      m('final_warning', 'Final', 'count'),
      m('suspension', 'Suspensions', 'count'),
      m('termination', 'Terminations', 'count'),
      m('employees_active', 'Employees with active points', 'count', 'lower'),
      m('active_points', 'Active points', 'count', 'lower')
    ]
  },
  {
    key: 'jsas',
    label: 'JSAs',
    permission: 'jsa_jha.view',
    metrics: [m('executions', 'JSAs used', 'count', 'higher'), m('stopped', 'Work stopped', 'count')]
  },
  {
    key: 'loto',
    label: 'Lockout / Tagout',
    permission: 'loto.view',
    metrics: [m('procedures', 'Approved procedures', 'count', 'higher'), m('review_overdue', 'Past review', 'count', 'lower')]
  },
  {
    key: 'safety_score',
    label: 'Safety score',
    permission: null,
    metrics: [m('score', 'Safety score', 'score', 'higher'), m('employee_avg', 'Average employee score', 'score', 'higher'), m('below_70', 'Employees below 70', 'count', 'lower')]
  },
  { key: 'employees', label: 'Employees to support', permission: 'personnel.view', metrics: [] }
]

export const PERF_SECTION_KEYS = PERF_SECTIONS.map(section => section.key)

export const parseSections = (values: unknown): string[] => {
  const list = (Array.isArray(values) ? values : values ? [values] : []).map(String).filter(key => PERF_SECTION_KEYS.includes(key))

  return list.length ? PERF_SECTION_KEYS.filter(key => list.includes(key)) : [...PERF_SECTION_KEYS]
}

export const parseEmployeeLimit = (value: unknown) => {
  const number = Math.floor(Number(value))

  return Number.isFinite(number) && number >= 1 ? Math.min(number, 25) : 5
}

/** Hours typed in by hand: a positive number up to 10 billion, or null. */
export const parseHours = (value: unknown) => {
  const number = Number(String(value ?? '').replace(/[, ]/g, ''))

  return String(value ?? '').trim() && Number.isFinite(number) && number > 0 && number <= 1e10 ? Math.round(number) : null
}

export const rates = (recordable: number, daysAway: number, restricted: number, hours: number | null) => ({
  trir: oshaRate(recordable, hours),
  dart: oshaRate(daysAway + restricted, hours)
})

// ---------------------------------------------------------------------------
// Hours worked (1.0 order: typed in, then each establishment's Form 300A, then 2,000 per employee per year)
// ---------------------------------------------------------------------------

export const ESTIMATED_HOURS_PER_YEAR = 2000

export type HoursPerson = { id: string; groupKey: string; locationId: string | null }

export type HoursSource = 'manual' | 'osha_300a' | 'estimate' | 'mixed' | 'none'

/** Days of [from, to] that fall in each calendar year, and that year's length. */
export const yearShares = (from: string, to: string) => {
  const shares: { year: number; share: number }[] = []

  for (let year = Number(from.slice(0, 4)); year <= Number(to.slice(0, 4)); year += 1) {
    const start = from > `${year}-01-01` ? from : `${year}-01-01`
    const end = to < `${year}-12-31` ? to : `${year}-12-31`
    const length = daysBetween(`${year}-01-01`, `${year}-12-31`) + 1

    shares.push({ year, share: (daysBetween(start, end) + 1) / length })
  }

  return shares
}

/**
 * Hours per group. A typed-in total is shared out by headcount. Otherwise each location's 300A hours for each year
 * are shared among its people (prorated to the days of that year in the period), and anyone whose location has no
 * 300A hours that year counts 2,000 a year.
 */
export const allocateHours = ({
  people,
  manualHours,
  establishments,
  from,
  to
}: {
  people: HoursPerson[]
  manualHours: number | null
  establishments: { locationId: string; year: number; hours: number }[]
  from: string
  to: string
}): { byGroup: Map<string, number>; total: number | null; source: HoursSource } => {
  const byGroup = new Map<string, number>()
  const add = (key: string, hours: number) => byGroup.set(key, (byGroup.get(key) || 0) + hours)

  if (manualHours) {
    if (people.length) for (const person of people) add(person.groupKey, manualHours / people.length)

    return { byGroup, total: manualHours, source: 'manual' }
  }

  if (!people.length) return { byGroup, total: null, source: 'none' }

  const headcount = new Map<string, number>()

  for (const person of people) if (person.locationId) headcount.set(person.locationId, (headcount.get(person.locationId) || 0) + 1)

  const reported = new Map(establishments.filter(item => item.hours > 0).map(item => [`${item.locationId}:${item.year}`, item.hours]))
  let used300a = false
  let usedEstimate = false

  for (const { year, share } of yearShares(from, to)) {
    for (const person of people) {
      const hours = person.locationId ? reported.get(`${person.locationId}:${year}`) : undefined

      if (hours && person.locationId) {
        add(person.groupKey, (hours / (headcount.get(person.locationId) as number)) * share)
        used300a = true
      } else {
        add(person.groupKey, ESTIMATED_HOURS_PER_YEAR * share)
        usedEstimate = true
      }
    }
  }

  for (const [key, hours] of byGroup) byGroup.set(key, Math.round(hours))
  const total = [...byGroup.values()].reduce((sum, hours) => sum + hours, 0)

  return { byGroup, total, source: used300a && usedEstimate ? 'mixed' : used300a ? 'osha_300a' : 'estimate' }
}

export const HOURS_SOURCE_NOTES: Record<HoursSource, string> = {
  manual: 'Hours worked were entered for this report and shared out by headcount.',
  osha_300a: "Hours worked come from each location's OSHA Form 300A, prorated to the period.",
  estimate: 'Hours worked are estimated at 2,000 a year per active employee (no Form 300A hours were found).',
  mixed: "Hours worked come from each location's OSHA Form 300A where entered, and 2,000 a year per employee elsewhere.",
  none: 'Hours worked are unknown: enter them, or allow access to Personnel, to see TRIR and DART.'
}

// ---------------------------------------------------------------------------
// Employee score (1.0 personnel profile weights)
// ---------------------------------------------------------------------------

export type EmployeeFacts = {
  openIncidents: number
  recordables: number
  overdueTraining: number
  expiredCerts: number
  expiringCerts: number
  openClaims: number
  completedTraining: number

  /** Points of disciplinary actions counting today (slice 29); only when the viewer may see discipline. */
  disciplinePoints?: number
}

export const employeeScore = (facts: EmployeeFacts) =>
  Math.round(
    Math.min(
      Math.max(
        100 -
          12 * facts.openIncidents -
          8 * facts.recordables -
          6 * facts.overdueTraining -
          5 * facts.expiredCerts -
          2 * facts.expiringCerts -
          4 * facts.openClaims -
          (facts.disciplinePoints || 0) +
          Math.min(2 * facts.completedTraining, 10),
        0
      ),
      100
    )
  )

/** Why an employee's score is what it is, for the report. */
export const employeeReasons = (facts: EmployeeFacts) =>
  [
    facts.openIncidents ? plural(facts.openIncidents, 'open incident') : '',
    facts.recordables ? plural(facts.recordables, 'recordable case') : '',
    facts.overdueTraining ? plural(facts.overdueTraining, 'overdue training', 'overdue trainings') : '',
    facts.expiredCerts ? plural(facts.expiredCerts, 'expired certification') : '',
    facts.expiringCerts ? plural(facts.expiringCerts, 'certification') + ' expiring' : '',
    facts.openClaims ? plural(facts.openClaims, "open workers' comp claim") : '',
    facts.disciplinePoints ? `${facts.disciplinePoints} discipline points` : ''
  ].filter(Boolean)

// ---------------------------------------------------------------------------
// Formatting and exports
// ---------------------------------------------------------------------------

export const formatMetric = (value: number | null | undefined, format: MetricFormat) => {
  if (value === null || value === undefined || Number.isNaN(value)) return '—'
  if (format === 'percent') return `${value}%`
  if (format === 'rate') return value.toFixed(2)
  if (format === 'hours') return Math.round(value).toLocaleString('en-US')

  return String(value)
}

/** CSV text with a BOM, quoting every cell that needs it; cells starting with = + - @ are prefixed so Excel won't run them. */
export const toCsv = (rows: (string | number | null | undefined)[][]) => {
  const cell = (value: string | number | null | undefined) => {
    if (value === null || value === undefined) return ''
    let text = String(value)

    if (typeof value === 'string' && /^[=+\-@\t\r]/.test(text)) text = "'" + text

    return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
  }

  return '﻿' + rows.map(row => row.map(cell).join(',')).join('\r\n') + '\r\n'
}

export const exportFileName = (base: string, from: string, to: string, extension: 'csv' | 'xlsx') => `${base}-${from}-to-${to}.${extension}`

// ---------------------------------------------------------------------------
// Monthly safety statistics (Reporting's schedulable report; 1.0's safety.monthly_stats, extended)
// ---------------------------------------------------------------------------

export const MONTHLY_STAT_COLUMNS = [
  { key: 'incidents', label: 'Incidents' },
  { key: 'injuries', label: 'Injuries' },
  { key: 'recordables', label: 'OSHA recordables' },
  { key: 'observations', label: 'Observations' },
  { key: 'unsafe_observations', label: 'Unsafe observations' },
  { key: 'inspections', label: 'Inspections' },
  { key: 'inspections_completed', label: 'Inspections completed' },
  { key: 'actions_opened', label: 'Corrective actions opened' },
  { key: 'actions_closed', label: 'Corrective actions closed' },
  { key: 'training_completions', label: 'Training completions' },
  { key: 'jsas', label: 'JSAs used' }
] as const

type Placed = { locationId: string | null }

/** The records the monthly statistics count; null for a module the person can't see. */
export type MonthlyStatSources = {
  incidents: (Placed & { day: string; injury: boolean })[] | null
  osha: (Placed & { day: string; recordable: boolean })[] | null
  observations: (Placed & { day: string; type: string | null })[] | null
  inspections: (Placed & { day: string; status: string })[] | null
  actions: (Placed & { created: string; closed: string })[] | null
  training: { completions: { personnelId: string; day: string }[]; people: Map<string, { locationId: string | null }> } | null
  jsas: (Placed & { day: string })[] | null
}

export type MonthlyStatRow = { month: string; locationId: string | null; counts: Record<string, number | null> }

/** Counts per month and location. A module the person can't see is null in every row, not 0. */
export const monthlyStatRows = (sources: MonthlyStatSources): MonthlyStatRow[] => {
  const people = sources.training?.people

  const visible: Record<string, boolean> = {
    incidents: Boolean(sources.incidents),
    injuries: Boolean(sources.incidents),
    recordables: Boolean(sources.osha),
    observations: Boolean(sources.observations),
    unsafe_observations: Boolean(sources.observations),
    inspections: Boolean(sources.inspections),
    inspections_completed: Boolean(sources.inspections),
    actions_opened: Boolean(sources.actions),
    actions_closed: Boolean(sources.actions),
    training_completions: Boolean(sources.training),
    jsas: Boolean(sources.jsas)
  }

  const rows = new Map<string, MonthlyStatRow>()

  const bump = (column: string, day: string, locationId: string | null) => {
    if (!day) return
    const key = `${day.slice(0, 7)}|${locationId || ''}`

    if (!rows.has(key)) {
      rows.set(key, {
        month: day.slice(0, 7),
        locationId,
        counts: Object.fromEntries(MONTHLY_STAT_COLUMNS.map(item => [item.key, visible[item.key] ? 0 : null]))
      })
    }

    const counts = (rows.get(key) as MonthlyStatRow).counts

    counts[column] = (counts[column] || 0) + 1
  }

  for (const row of sources.incidents || []) {
    bump('incidents', row.day, row.locationId)
    if (row.injury) bump('injuries', row.day, row.locationId)
  }

  for (const row of sources.osha || []) if (row.recordable) bump('recordables', row.day, row.locationId)

  for (const row of sources.observations || []) {
    bump('observations', row.day, row.locationId)
    if (isUnsafeObservation(row.type)) bump('unsafe_observations', row.day, row.locationId)
  }

  for (const row of sources.inspections || []) {
    bump('inspections', row.day, row.locationId)
    if (INSPECTION_DONE.includes(row.status)) bump('inspections_completed', row.day, row.locationId)
  }

  for (const row of sources.actions || []) {
    bump('actions_opened', row.created, row.locationId)
    if (row.closed) bump('actions_closed', row.closed, row.locationId)
  }

  for (const row of sources.training?.completions || []) bump('training_completions', row.day, people?.get(row.personnelId)?.locationId || null)
  for (const row of sources.jsas || []) bump('jsas', row.day, row.locationId)

  return [...rows.values()].sort((a, b) => b.month.localeCompare(a.month))
}
