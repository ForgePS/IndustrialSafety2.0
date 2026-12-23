/**
 * Field slice F6 (docs/PORT_F6_FIELD_OPS.md): the rules of the Field app's operations, emergency, messages and
 * My records screens. Pure, so the tests can load them without a server. Each screen still uses its module's own
 * rules and permissions; these only decide what the Field screens show and in what order.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export const isFieldId = (value: unknown): value is string => typeof value === 'string' && UUID.test(value)

/** Where each F6 screen lives. */
export const FIELD_OPS_ROUTES = {
  fleet: '/field/fleet',
  forklifts: '/field/forklifts',
  supplies: '/field/supplies',
  sds: '/field/sds',
  emergency: '/field/emergency',
  sanitation: '/field/sanitation',
  messages: '/field/messages',
  records: '/field/me/records'
} as const

/** A return path the Field screens accept from a link: only somewhere inside the Field app. */
export const safeFieldReturn = (value: unknown, fallback: string) => {
  const text = typeof value === 'string' ? value : ''

  return /^\/field(\/[A-Za-z0-9/_?=&.-]*)?$/.test(text) && !text.includes('//') ? text : fallback
}

// ---------------------------------------------------------------------------------------------------------------------
// Emergency numbers
// ---------------------------------------------------------------------------------------------------------------------

/** Digits with the usual separators, an optional leading +, and an extension. The database checks the same. */
export const EMERGENCY_PHONE_PATTERN = /^\+?[0-9 ()./-]+((x|ext\.?) ?[0-9]{1,6})?$/i

export type EmergencyNumber = {
  id: string
  location_id: string | null
  label: string
  phone: string
  is_primary: boolean
  sort_order: number
}

export type EmergencyNumberInput = { locationId: string | null; label: string; phone: string; isPrimary: boolean; sortOrder: number }

export const cleanEmergencyNumber = (raw: Record<string, unknown>): EmergencyNumberInput | { error: string } => {
  const label = String(raw.label ?? '').trim()
  const phone = String(raw.phone ?? '').trim()
  const locationId = raw.locationId ? String(raw.locationId) : null
  const sortOrder = raw.sortOrder === undefined || raw.sortOrder === '' || raw.sortOrder === null ? 0 : Number(raw.sortOrder)
  const digits = phone.replace(/[^0-9]/g, '').length

  if (!label) return { error: 'Give the number a name, such as "Plant emergency line".' }
  if (label.length > 80) return { error: 'Keep the name to 80 characters.' }
  if (!phone) return { error: 'Enter the phone number.' }
  if (phone.length > 40 || !EMERGENCY_PHONE_PATTERN.test(phone) || digits < 3 || digits > 20) return { error: 'Enter a phone number: digits, spaces, ( ) - . / and an optional extension.' }
  if (locationId !== null && !isFieldId(locationId)) return { error: 'Choose a location.' }
  if (!Number.isInteger(sortOrder) || sortOrder < 0 || sortOrder > 1000) return { error: 'Order must be a whole number from 0 to 1000.' }

  return { locationId, label, phone, isPrimary: Boolean(raw.isPrimary), sortOrder }
}

/** A tel: link. An extension becomes a pause (",") so the phone dials it after the call connects. */
export const telHref = (phone: string) => {
  const [main, extension] = phone.split(/\s*(?:x|ext\.?)\s*/i)
  const dial = (main || '').replace(/(?!^\+)[^0-9]/g, '')

  return 'tel:' + dial + (extension ? ',' + extension.replace(/[^0-9]/g, '') : '')
}

const byNumberOrder = (a: EmergencyNumber, b: EmergencyNumber) =>
  Number(b.is_primary) - Number(a.is_primary) || a.sort_order - b.sort_order || a.label.localeCompare(b.label) || a.id.localeCompare(b.id)

/**
 * The numbers for a place: the location's own first, then the company-wide ones. The main number is the location's
 * main number, else the company-wide one, else the first listed. Without a location, only company-wide numbers.
 */
export const numbersForPlace = (rows: EmergencyNumber[], locationId: string | null) => {
  const here = locationId ? rows.filter(row => row.location_id === locationId).sort(byNumberOrder) : []
  const company = rows.filter(row => row.location_id === null).sort(byNumberOrder)
  const all = [...here, ...company]
  const main = here.find(row => row.is_primary) || company.find(row => row.is_primary) || all[0] || null

  return { main, others: all.filter(row => row !== main) }
}

// ---------------------------------------------------------------------------------------------------------------------
// Emergency procedures
// ---------------------------------------------------------------------------------------------------------------------

export type ProcedureGroupKey =
  | 'plan'
  | 'evacuation'
  | 'fire'
  | 'severe_weather'
  | 'shelter_in_place'
  | 'chemical_release'
  | 'medical'
  | 'security'
  | 'utility_failure'
  | 'other'
  | 'team'
  | 'drill'

/** 1.0's field procedure tabs (EAP, evacuation, weather, fire, chemical, contacts, drills), over slice 14's kinds. */
export const PROCEDURE_GROUPS: Array<{ key: ProcedureGroupKey; label: string }> = [
  { key: 'plan', label: 'Emergency action plans' },
  { key: 'evacuation', label: 'Evacuation' },
  { key: 'fire', label: 'Fire' },
  { key: 'severe_weather', label: 'Severe weather' },
  { key: 'shelter_in_place', label: 'Shelter in place' },
  { key: 'chemical_release', label: 'Chemical release' },
  { key: 'medical', label: 'Medical' },
  { key: 'security', label: 'Security' },
  { key: 'utility_failure', label: 'Utility failure' },
  { key: 'other', label: 'Other procedures' },
  { key: 'team', label: 'Response teams and contacts' },
  { key: 'drill', label: 'Upcoming drills' }
]

export type ProcedureRow = {
  id: string
  kind: string
  title: string
  status: string
  scenario_type: string | null
  location_id: string | null
  summary: string | null
  event_date: string | null
  locations?: { name?: string | null } | null
}

export const procedureGroup = (row: Pick<ProcedureRow, 'kind' | 'scenario_type'>): ProcedureGroupKey | null => {
  if (row.kind === 'plan') return 'plan'
  if (row.kind === 'team') return 'team'
  if (row.kind === 'drill') return 'drill'
  if (row.kind === 'scenario') return (PROCEDURE_GROUPS.some(group => group.key === row.scenario_type) ? row.scenario_type : 'other') as ProcedureGroupKey

  return null
}

/**
 * What the floor sees: active plans, scenarios and teams, and drills still to come. Drafts and retired ones stay on
 * the full site. With a location chosen, that location's and the company-wide ones; the location's own come first.
 */
export const groupProcedures = (rows: ProcedureRow[], locationId: string | null, todayIso: string) => {
  const shown = rows.filter(row => {
    if (locationId && row.location_id && row.location_id !== locationId) return false
    if (row.kind === 'drill') return row.status === 'scheduled' && Boolean(row.event_date) && String(row.event_date) >= todayIso

    return row.status === 'active'
  })

  const order = (a: ProcedureRow, b: ProcedureRow) =>
    (a.kind === 'drill' ? String(a.event_date).localeCompare(String(b.event_date)) : 0) ||
    Number(Boolean(b.location_id)) - Number(Boolean(a.location_id)) ||
    a.title.localeCompare(b.title) ||
    a.id.localeCompare(b.id)

  return PROCEDURE_GROUPS.map(group => ({ ...group, items: shown.filter(row => procedureGroup(row) === group.key).sort(order) })).filter(group => group.items.length)
}

// ---------------------------------------------------------------------------------------------------------------------
// SDS
// ---------------------------------------------------------------------------------------------------------------------

/** Chemicals people on the floor may look up: approved, and restricted (with where they're allowed). */
export const FIELD_SDS_STATUSES = ['approved', 'restricted']

export type SdsSearchRow = {
  chemical_number?: string | null
  product_name: string
  manufacturer?: string | null
  product_code?: string | null
  synonyms?: string | null
  status: string
  allowed_location_ids?: string[] | null
}

/** Every word of the search must appear in the number, name, manufacturer, product code or synonyms. */
export const sdsMatches = (row: SdsSearchRow, query: string) => {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  const text = [row.chemical_number, row.product_name, row.manufacturer, row.product_code, row.synonyms].filter(Boolean).join(' ').toLowerCase()

  return words.every(word => text.includes(word))
}

/** Whether a restricted chemical may be used at the chosen location (no list = everywhere; no location = unknown). */
export const sdsAllowedHere = (row: SdsSearchRow, locationId: string | null): boolean | null => {
  if (row.status !== 'restricted') return true
  const allowed = row.allowed_location_ids || []

  if (!allowed.length) return true
  if (!locationId) return null

  return allowed.includes(locationId)
}

/** First aid as separate lines (the SDS section 4 text is kept as one block). */
export const firstAidLines = (text: string | null | undefined) =>
  String(text || '')
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean)

// ---------------------------------------------------------------------------------------------------------------------
// Sanitation
// ---------------------------------------------------------------------------------------------------------------------

/** Whether something is due today or overdue (date part of the due time against the person's today). */
export const dueByToday = (dueAt: string | null | undefined, todayIso: string) => {
  const day = dueAt ? String(dueAt).slice(0, 10) : ''

  return /^\d{4}-\d{2}-\d{2}$/.test(day) && day <= todayIso
}

/** With a location chosen, that location's items; without one, all of them. */
export const atFieldLocation = (row: { location_id?: string | null }, locationId: string | null) => !locationId || row.location_id === locationId

// ---------------------------------------------------------------------------------------------------------------------
// Messages
// ---------------------------------------------------------------------------------------------------------------------

/** Messaging pieces (thread panel, new conversation) are shared with the full site; these are their Field paths. */
export const FIELD_MESSAGE_PATHS = { list: '/field/messages', thread: '/field/messages/' } as const

// ---------------------------------------------------------------------------------------------------------------------
// My records
// ---------------------------------------------------------------------------------------------------------------------

export type RecordKind = 'inspection' | 'incident' | 'observation' | 'form' | 'jsa' | 'document' | 'dvir' | 'forklift_check' | 'spill' | 'concern' | 'crane_check' | 'machine_check' | 'warehouse_check' | 'line_check'

export const RECORD_KIND_LABELS: Record<RecordKind, string> = {
  inspection: 'Inspection',
  incident: 'Incident report',
  observation: 'Observation',
  form: 'Form submission',
  jsa: 'JSA acknowledgment',
  document: 'Document read',
  dvir: 'DVIR',
  forklift_check: 'Forklift check',
  spill: 'Spill report',
  concern: 'Sanitation concern',
  crane_check: 'Crane inspection',
  machine_check: 'Machine inspection',
  warehouse_check: 'Warehouse check',
  line_check: 'Production line'
}

export type MyRecord = {
  kind: RecordKind
  id: string
  title: string
  number: string | null
  status: string | null

  /** When the person did it (ISO timestamp or date). */
  at: string
  href: string | null
}

/** Newest first. */
export const sortRecords = (records: MyRecord[]) => [...records].sort((a, b) => String(b.at).localeCompare(String(a.at)) || a.kind.localeCompare(b.kind) || a.id.localeCompare(b.id))

/** Statuses read for people: snake_case to words. */
export const statusWords = (status: string | null | undefined) => (status ? String(status).replace(/_/g, ' ').replace(/^\w/, c => c.toUpperCase()) : null)

/**
 * The place a Field screen is about: the location chosen in the picker, or the person's only location (F1's picker has
 * nothing to choose then, so it leaves the choice empty). Null means all of the person's locations.
 */
export const fieldPlace = (locationId: string | null | undefined, locations: ReadonlyArray<{ id: string }>) =>
  locationId || (locations.length === 1 ? locations[0].id : null)
