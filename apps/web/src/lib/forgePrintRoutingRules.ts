/**
 * Port slice 32d: where a label prints, how supplies run down, and the dates analytics cover (pure). From 1.0's
 * industrial-print-routing.ts, industrial-print-supplies.ts and industrial-print-analytics.ts.
 */

export type RouteContext = {
  locationId?: string | null
  divisionId?: string | null
  module?: string | null
  recordType?: string | null
}

export type RoutingRule = {
  id: string
  name: string
  priority: number
  enabled: boolean
  location_id: string | null
  division_id: string | null
  source_module: string | null
  record_type: string | null
  printer_id: string | null
  group_id: string | null
}

const matches = (wanted: string | null | undefined, has: string | null | undefined) => {
  const expected = String(wanted ?? '').trim()

  return !expected || expected === String(has ?? '').trim()
}

/** A rule applies when every condition it sets matches; one with no conditions matches every label. */
export const ruleMatches = (rule: RoutingRule, context: RouteContext) =>
  rule.enabled &&
  matches(rule.location_id, context.locationId) &&
  matches(rule.division_id, context.divisionId) &&
  matches(rule.source_module, context.module) &&
  matches(rule.record_type, context.recordType)

/** The rule for a label: the highest priority match, then by name. */
export const pickRule = (rules: RoutingRule[], context: RouteContext) =>
  rules.filter(rule => ruleMatches(rule, context)).sort((a, b) => b.priority - a.priority || a.name.localeCompare(b.name))[0] || null

type DefaultCandidate = { id: string; is_default: boolean; location_id: string | null }

/** Without a rule: the default printer where the record is, then the company's, then the only default there is. */
export const pickDefault = <T extends DefaultCandidate>(printers: T[], locationId?: string | null): T | null => {
  const defaults = printers.filter(printer => printer.is_default)

  return (
    (locationId ? defaults.find(printer => printer.location_id === locationId) : undefined) ||
    defaults.find(printer => !printer.location_id) ||
    (defaults.length === 1 && !locationId ? defaults[0] : null)
  )
}

/**
 * The printer a group's label goes to: the first in order that can print now, or, when none can, the first in order (its
 * bridge keeps the job until it is back). 1.0 only skipped disabled printers.
 */
export const pickMember = <T extends { id: string }>(members: T[], available: (member: T) => boolean): { printer: T; skipped: T[] } | null => {
  if (!members.length) return null
  const index = members.findIndex(available)

  return index < 0 ? { printer: members[0], skipped: [] } : { printer: members[index], skipped: members.slice(0, index) }
}

// ---------------------------------------------------------------------------
// Supplies
// ---------------------------------------------------------------------------

export const SUPPLY_TYPES: Record<string, string> = {
  LABELS: 'Labels',
  RIBBON: 'Ribbon',
  PAPER: 'Paper',
  CARDS: 'Cards',
  SPECIALTY_MEDIA: 'Specialty media',
  TONER: 'Toner',
  INK: 'Ink',
  OTHER: 'Other'
}

/** Types a printed label uses up; the others are counted by hand. The database trigger has the same list. */
export const COUNTED_TYPES = ['LABELS', 'PAPER', 'SPECIALTY_MEDIA', 'CARDS', 'RIBBON']

export const SUPPLY_LEVELS: Record<string, string> = { NONE: 'OK', LOW: 'Low', CRITICAL: 'Critically low', EMPTY: 'Empty' }

export const supplyPercent = (starting: number, remaining: number) =>
  starting > 0 ? Math.max(0, Math.min(100, Math.round((Math.max(0, remaining) / starting) * 100))) : null

const count = (value: unknown) => {
  if (value === '' || value == null) return null
  const n = Number(value)

  return Number.isInteger(n) && n >= 0 && n <= 10_000_000 ? n : null
}

export type SupplyValues = {
  name: string
  supply_type: string
  sku: string | null
  unit: string
  warning_threshold: number
  critical_threshold: number
  enabled: boolean
}

export const cleanSupply = (input: Record<string, unknown>): { values: SupplyValues; error: null } | { values: null; error: string } => {
  const text = (value: unknown, max: number) => (typeof value === 'string' ? value.trim().slice(0, max) : '')
  const name = text(input.name, 200)
  const type = String(input.supplyType || '')
  const warning = count(input.warningThreshold)
  const critical = count(input.criticalThreshold)

  if (!name) return { values: null, error: 'Name the supply.' }
  if (!Object.hasOwn(SUPPLY_TYPES, type)) return { values: null, error: 'Choose what kind of supply it is.' }
  if (warning === null || critical === null) return { values: null, error: 'Enter the low and critical levels as whole numbers.' }
  if (critical > warning) return { values: null, error: 'The critical level can’t be above the low level.' }

  return {
    values: {
      name,
      supply_type: type,
      sku: text(input.sku, 120) || null,
      unit: text(input.unit, 64) || 'labels',
      warning_threshold: warning,
      critical_threshold: critical,
      enabled: input.enabled !== false
    },
    error: null
  }
}

/** A whole quantity, or null. */
export const cleanQuantity = count

// ---------------------------------------------------------------------------
// Analytics
// ---------------------------------------------------------------------------

const DAY = 86_400_000
const isDate = (value: unknown): value is string => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value

/** The days a report covers: the ones asked for (swapped if backwards, at most a year), else the last 30. */
export const reportRange = (from: unknown, to: unknown, today: string) => {
  const end = isDate(to) ? to : today
  const start = isDate(from) ? from : new Date(Date.parse(end) - 29 * DAY).toISOString().slice(0, 10)
  const [first, last] = start <= end ? [start, end] : [end, start]
  const earliest = new Date(Date.parse(last) - 365 * DAY).toISOString().slice(0, 10)

  return { from: first < earliest ? earliest : first, to: last }
}

/** "4.2%" of a total, or a dash. */
export const share = (part: number, total: number) => (total > 0 ? (Math.round((part / total) * 1000) / 10).toString() + '%' : '—')

/** Seconds as people read them: "8 s", "2 min 5 s", "1 h 4 min". */
export const spell = (seconds: number | null) => {
  if (seconds == null || !Number.isFinite(Number(seconds))) return '—'
  const total = Math.max(0, Math.round(Number(seconds)))

  if (total < 60) return total + ' s'
  if (total < 3600) return Math.floor(total / 60) + ' min' + (total % 60 ? ` ${total % 60} s` : '')

  return Math.floor(total / 3600) + ' h' + (Math.floor((total % 3600) / 60) ? ` ${Math.floor((total % 3600) / 60)} min` : '')
}

// ---------------------------------------------------------------------------
// Bluetooth jobs
// ---------------------------------------------------------------------------

export type DirectRun = { jobIds: string[]; copies: number; printerId: string; printerName: string; savedId: string | null }

/** Statuses the browser may report for a Bluetooth job. */
export const DIRECT_STATUSES = ['PRINTING', 'COMPLETED', 'FAILED'] as const
