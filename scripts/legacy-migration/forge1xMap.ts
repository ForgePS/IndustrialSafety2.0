/**
 * Consolidation phase 4: how a 1.0 (Forge Platform) record becomes a 2.0 record. Pure functions only (no database),
 * so the unit tests can load this file directly.
 *
 * 1.0 keeps most incident and OSHA fields in a jsonb `source_payload`, sometimes JSON-encoded more than once, with
 * camelCase names for records made in the app and PascalCase names for spreadsheet imports. The readers below accept
 * the same names, in the same order, as 1.0's own readers, so a record means here what it meant on 1.0's screens:
 * - incidents: legacy/forge-platform/apps/industrial-web/src/lib/incidents-module.ts (toIncidentRecord)
 * - OSHA cases and 300A: legacy/forge-platform/apps/platform-api/src/modules/industrial/osha-helpers.ts
 */

import { createHash } from 'node:crypto'

import { DOT_CREDENTIAL_LABELS, DOT_DEFAULT_HIDDEN_DOCUMENTS, DOT_DOCUMENTS, type DotCredentialSlot } from '../../apps/web/src/lib/forgeDotRules.ts'
import { DVIR_ITEMS } from '../../apps/web/src/lib/forgeFleetRules.ts'
import {
  MEDICAL_REFUSAL_INCIDENT_TYPE,
  isMedicalRefusalSignature,
  medicalRefusalHasContent,
  medicalRefusalValidationMessage,
  parseMedicalRefusal,
  type MedicalRefusal
} from '../../apps/web/src/lib/forgeMedicalRefusalRules.ts'
import {
  drugAlcoholConsentValidationMessage,
  isDrugAlcoholSignature,
  parseDrugAlcoholConsents,
  type DrugAlcoholConsent
} from '../../apps/web/src/lib/forgeDrugAlcoholConsentRules.ts'
import {
  DRUG_ALCOHOL_INCIDENT_TYPE,
  parseReasonableSuspicion,
  reasonableSuspicionHasContent,
  reasonableSuspicionValidationMessage,
  type ReasonableSuspicion
} from '../../apps/web/src/lib/forgeReasonableSuspicionRules.ts'
import { normalizeLotoArrows, normalizePrecautions, normalizeRestorationChecks, normalizeSequence, lotoEnergyLetter } from '../../apps/web/src/lib/forgeLotoRules.ts'
import {
  WC_LIFTING_OPTIONS,
  WC_LOWER_EXTREMITY_LABELS,
  WC_SIT_OPTIONS,
  WC_STAND_WALK_OPTIONS,
  WC_UPPER_EXTREMITY_LABELS,
  addDaysIso,
  thursdayWeekOf
} from '../../apps/web/src/lib/forgeWorkersCompRules.ts'
import { addDays as calendarAddDays, dayOf as calendarDayOf, nextReminder as calendarNextReminder, startOfDay as calendarStartOfDay } from '../../apps/web/src/lib/forgeCalendarRules.ts'
import {
  COMPLIANCE_FRAMEWORKS,
  FACILITY_TYPES,
  TEMPLATE_CATEGORIES,
  cleanSections,
  questionId,
  scoreInspection,
  toInches,
  type Responses,
  type Section
} from '../../apps/web/src/lib/forgeSanitationRules.ts'

import { normalizeFields, normalizeLayout } from '../../apps/web/src/lib/forgeLabelRender.ts'

export type Row = Record<string, unknown>

// ---------------------------------------------------------------------------
// Values
// ---------------------------------------------------------------------------

export const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : value == null ? '' : String(value).trim())

export const record = (value: unknown): Row | null => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Row) : null)

/** First non-empty string among `keys` (1.0's firstText). */
export const firstText = (source: Row, keys: readonly string[]) => {
  for (const key of keys) {
    const value = source[key]

    if (typeof value === 'string' && value.trim() !== '') return value.trim()
  }

  return ''
}

export const asBool = (value: unknown): boolean | null => {
  if (value === true || value === 1) return true
  if (value === false || value === 0) return false
  const word = text(value).toLowerCase()

  if (['true', '1', 'yes', 'y'].includes(word)) return true
  if (['false', '0', 'no', 'n'].includes(word)) return false

  return null
}

export const asInt = (value: unknown): number | null => {
  if (value == null || value === '') return null
  const number = typeof value === 'number' ? value : Number(text(value).replace(/,/g, ''))

  return Number.isFinite(number) ? Math.trunc(number) : null
}

/** Unwraps a payload stored as a JSON string, up to four times (1.0's unwrapOshaSourcePayload). */
export const unwrapPayload = (raw: unknown): Row => {
  let current: unknown = raw

  for (let depth = 0; depth < 5; depth += 1) {
    if (typeof current !== 'string') return record(current) || {}
    const trimmed = current.trim()

    if (!trimmed) return {}
    try {
      current = JSON.parse(trimmed)
    } catch {
      return {}
    }
  }

  return record(current) || {}
}

/** Collapses spaces; the key two names are compared by. */
export const nameKey = (value: unknown) => text(value).replace(/\s+/g, ' ').toLowerCase()

export const cleanName = (value: unknown) => text(value).replace(/\s+/g, ' ')

// ---------------------------------------------------------------------------
// Dates and times
// ---------------------------------------------------------------------------

const ZONE_OFFSETS: Record<string, number> = { UTC: 0, GMT: 0, Z: 0, EST: -300, EDT: -240, CST: -360, CDT: -300, MST: -420, MDT: -360, PST: -480, PDT: -420, AKST: -540, AKDT: -480, HST: -600 }

export type LocalDateTime = { date: string | null; time: string | null; offsetMinutes: number | null }

const validDate = (date: string) => {
  const parsed = new Date(date + 'T00:00:00Z')

  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date
}

/**
 * Splits a 1.0 date or date-time into a local date, a 24-hour time and, when the text carries one, its UTC offset.
 * Accepts the forms 1.0 stored: `2025-07-21`, `2025-07-21T16:04` (a datetime-local value, no zone), full ISO with Z or
 * an offset, and the spreadsheet imports' `07/21/2025 04:16 PM CDT`.
 */
export const parseDateTime = (raw: unknown): LocalDateTime => {
  const value = text(raw)
  const none = { date: null, time: null, offsetMinutes: null }

  if (!value) return none

  const iso = /^(\d{4}-\d{2}-\d{2})(?:[T\s](\d{1,2}):(\d{2})(?::\d{2})?(?:\.\d+)?)?\s*(Z|[+-]\d{2}:?\d{2})?$/i.exec(value)

  if (iso) {
    if (!validDate(iso[1])) return none
    const hour = Number(iso[2])
    const time = iso[2] !== undefined && hour <= 23 && Number(iso[3]) <= 59 ? `${String(hour).padStart(2, '0')}:${iso[3]}` : null
    let offsetMinutes: number | null = null

    if (iso[4]) {
      if (iso[4].toUpperCase() === 'Z') offsetMinutes = 0
      else {
        const sign = iso[4].startsWith('-') ? -1 : 1
        const digits = iso[4].slice(1).replace(':', '')

        offsetMinutes = sign * (Number(digits.slice(0, 2)) * 60 + Number(digits.slice(2, 4)))
      }
    }

    return { date: iso[1], time, offsetMinutes }
  }

  const us = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:[,\s]+(\d{1,2}):(\d{2})(?::\d{2})?\s*(AM|PM)?)?\s*([A-Z]{1,4})?$/i.exec(value)

  if (us) {
    const date = `${us[3]}-${us[1].padStart(2, '0')}-${us[2].padStart(2, '0')}`

    if (!validDate(date)) return none
    let time: string | null = null

    if (us[4] !== undefined) {
      let hour = Number(us[4])
      const minute = Number(us[5])
      const half = us[6]?.toUpperCase()

      if (half) {
        if (hour < 1 || hour > 12) hour = -1
        else hour = (hour % 12) + (half === 'PM' ? 12 : 0)
      }

      if (hour >= 0 && hour <= 23 && minute <= 59) time = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`
    }

    const zone = us[7]?.toUpperCase()

    return { date, time, offsetMinutes: zone && zone in ZONE_OFFSETS ? ZONE_OFFSETS[zone] : null }
  }

  return none
}

export const asDate = (raw: unknown) => {
  if (raw instanceof Date) return Number.isNaN(raw.getTime()) ? null : raw.toISOString().slice(0, 10)

  return parseDateTime(raw).date
}

/** Minutes east of UTC that `timeZone` is at the given UTC instant. */
const zoneOffset = (instant: number, timeZone: string) => {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
      .formatToParts(new Date(instant))
      .map(part => [part.type, part.value])
  )
  const asUtc = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute), Number(parts.second))

  return Math.round((asUtc - instant) / 60000)
}

/**
 * The UTC instant (ISO) of a 1.0 local date-time. A value without its own offset is read in the company's time zone,
 * as 1.0 showed it; a date without a time is taken as noon, so it stays on the same day in any US zone.
 */
export const toInstant = (value: LocalDateTime, timeZone: string): string | null => {
  if (!value.date) return null
  const [year, month, day] = value.date.split('-').map(Number)
  const [hour, minute] = (value.time || '12:00').split(':').map(Number)
  const wall = Date.UTC(year, month - 1, day, hour, minute)

  if (value.offsetMinutes !== null) return new Date(wall - value.offsetMinutes * 60000).toISOString()

  let guess = wall - zoneOffset(wall, timeZone) * 60000

  guess = wall - zoneOffset(guess, timeZone) * 60000

  return new Date(guess).toISOString()
}

/** A 1.0 clock value ("7:30", "07:30 AM") as a 24-hour `HH:MM`, or null. */
export const clockTime = (raw: unknown, half?: unknown): string | null => {
  const match = /^(\d{1,2}):(\d{2})(?::\d{2})?\s*(AM|PM)?$/i.exec(text(raw))

  if (!match) return null
  let hour = Number(match[1])
  const minute = Number(match[2])
  const marker = (match[3] || text(half)).toUpperCase()

  if (marker === 'AM' || marker === 'PM' || marker === 'A' || marker === 'P') {
    if (hour < 1 || hour > 12) return null
    hour = (hour % 12) + (marker.startsWith('P') ? 12 : 0)
  }

  return hour <= 23 && minute <= 59 ? `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}` : null
}

// ---------------------------------------------------------------------------
// Structure: sites, divisions, departments, positions
// ---------------------------------------------------------------------------

export const isActiveStatus = (status: unknown, archivedAt: unknown) => !archivedAt && ['', 'ACTIVE'].includes(text(status).toUpperCase())

export const mapSite = (site: Row) => ({
  name: cleanName(site.name) || 'Location',
  code: cleanName(site.site_key) || null,
  address_line_1: text(site.address_line_1) || null,
  address_line_2: text(site.address_line_2) || null,
  city: text(site.city) || null,
  state_region: text(site.state_province) || null,
  postal_code: text(site.postal_code) || null,
  country_code: /^[A-Za-z]{2}$/.test(text(site.country_code)) ? text(site.country_code).toUpperCase() : 'US',
  is_active: isActiveStatus(site.status, site.archived_at)
})

/** Division names from 1.0's tenant setting `personnel.divisions` (strings, or objects with a name). */
export const divisionsFromSetting = (value: unknown): string[] => {
  const list = Array.isArray(value) ? value : Array.isArray(record(value)?.divisions) ? (record(value)?.divisions as unknown[]) : []

  return list.map(item => cleanName(typeof item === 'string' ? item : (record(item)?.name ?? record(item)?.label))).filter(Boolean)
}

/** Distinct division names, first spelling kept, compared without case or extra spaces. */
export const distinctNames = (names: unknown[]) => {
  const seen = new Map<string, string>()

  for (const name of names) {
    const clean = cleanName(name)

    if (clean && !seen.has(nameKey(clean))) seen.set(nameKey(clean), clean)
  }

  return [...seen.values()]
}

/** 1.0's division on an incident, case or employee payload (divisionFromPayload). */
export const divisionFromPayload = (payload: Row | null | undefined) =>
  payload ? cleanName(text(payload.division) || text(payload.divisionName) || text(payload.Division) || text(payload.DivisionName)) : ''

// ---------------------------------------------------------------------------
// People
// ---------------------------------------------------------------------------

/** Splits a display name ("Pat Lee", "Lee, Pat") when first and last names weren't stored separately. */
export const splitName = (display: unknown) => {
  const name = cleanName(display)

  if (!name) return { first: '', last: '' }

  if (name.includes(',')) {
    const [last, ...rest] = name.split(',')

    return { first: cleanName(rest.join(' ')) || cleanName(last), last: cleanName(last) }
  }

  const parts = name.split(' ')

  return parts.length === 1 ? { first: parts[0], last: parts[0] } : { first: parts.slice(0, -1).join(' '), last: parts[parts.length - 1] }
}

/** 2.0's employee number key (forge_employee_number_key): two numbers with the same key can't both be active. */
export const employeeNumberKey = (raw: unknown) => {
  const value = text(raw)
    .replace(/^emp[-_\s]*/i, '')
    .toLowerCase()

  if (!value) return null

  return /^[0-9]+$/.test(value) ? value.replace(/^0+/, '') || '0' : value
}

const EMPLOYMENT_STATUS: Record<string, string> = { ACTIVE: 'active', INACTIVE: 'inactive', LEAVE: 'leave', ON_LEAVE: 'leave', TERMINATED: 'terminated', ARCHIVED: 'inactive' }

export const employmentStatus = (status: unknown) => EMPLOYMENT_STATUS[text(status).toUpperCase().replace(/[\s-]+/g, '_')] || 'active'

const EMPLOYMENT_TYPES: Record<string, string> = {
  full_time: 'full_time',
  fulltime: 'full_time',
  ft: 'full_time',
  part_time: 'part_time',
  parttime: 'part_time',
  pt: 'part_time',
  seasonal: 'seasonal',
  temporary: 'temporary',
  temp: 'temporary',
  contractor: 'contractor',
  contract: 'contractor'
}

export const employmentType = (name: unknown) => EMPLOYMENT_TYPES[text(name).toLowerCase().replace(/[\s-]+/g, '_')] || null

const sexOf = (value: unknown) => {
  const word = text(value).toUpperCase()

  return word === 'M' || word === 'MALE' ? 'male' : word === 'F' || word === 'FEMALE' ? 'female' : null
}

export type PersonnelRefs = {
  locationId: string | null
  divisionId: string | null
  departmentId: string | null
  positionId: string | null
  authUserId: string | null
  /** The company's shared addresses (sharedCompanyEmails): never a person's own email. */
  sharedEmails?: Set<string>
}

/** 1.0's company emails that two or more people have, such as info@<company>: the company's address, not theirs. */
export const sharedCompanyEmails = (people: Row[]) => {
  const seen = new Map<string, number>()

  for (const person of people) {
    const email = text(person.company_email).toLowerCase()

    if (email) seen.set(email, (seen.get(email) || 0) + 1)
  }

  return new Set([...seen].filter(([, count]) => count > 1).map(([email]) => email))
}

/** One 1.0 employee as 2.0 personnel, with the sensitive details and emergency contacts kept apart as in 2.0. */
export const mapPersonnel = (person: Row, refs: PersonnelRefs) => {
  const split = splitName(person.display_name)
  const first = cleanName(person.first_name) || split.first || 'Unknown'
  const last = cleanName(person.last_name) || split.last || 'Unknown'
  const archived = text(person.status).toUpperCase() === 'ARCHIVED'

  /** The address, unless it is the company's shared one. */
  const ownAddress = (value: unknown) => {
    const email = text(value)

    return email && !refs.sharedEmails?.has(email.toLowerCase()) ? email : null
  }

  const contacts = [1, 2]
    .map(index => ({
      priority: index,
      name: cleanName(person[`emergency_contact_${index}_name`]),
      phone: text(person[`emergency_contact_${index}_phone`]) || null,
      relationship: text(person[`emergency_contact_${index}_relationship`]) || null
    }))
    .filter(contact => contact.name)

  // Where a column is blank 1.0 shows the payload's value (industrial-domain.service.ts preferFilled, with the older
  // names normalizePersonnelPayload reads).
  const payload = unwrapPayload(person.source_payload)
  const detail = (column: string, keys: string[]) => text(person[column]) || firstText(payload, keys) || null
  const birth = asDate(firstText(payload, ['dateOfBirth', 'date_of_birth', 'dob', 'birthDate']))

  const sensitive = {
    // 2.0 refuses a birth date before 1900 or in the future; free text in a payload may hold one.
    date_of_birth: asDate(person.date_of_birth) || (birth && birth >= '1900-01-01' && birth <= new Date().toISOString().slice(0, 10) ? birth : null),
    sex: sexOf(person.gender) || sexOf(firstText(payload, ['gender', 'sex'])),
    address_line1: detail('street', ['street', 'address', 'streetAddress']),
    city: detail('city', ['city']),
    state_region: detail('state', ['state']),
    postal_code: detail('zip', ['zip', 'zipCode', 'postalCode'])
  }

  return {
    personnel: {
      first_name: first,
      last_name: last,
      middle_name: cleanName(person.middle_name) || null,
      preferred_name: cleanName(person.preferred_name) || null,
      suffix: cleanName(person.suffix) || null,
      employee_number: text(person.employee_number) || null,
      employment_status: employmentStatus(person.status),
      job_title: cleanName(person.job_title) || null,
      email: ownAddress(person.email),
      work_email: ownAddress(person.company_email),
      phone: text(person.phone) || text(person.company_phone) || null,
      hire_date: asDate(person.hire_date),
      location_id: refs.locationId,
      division_id: refs.divisionId,
      department_id: refs.departmentId,
      position_id: refs.positionId,
      auth_user_id: refs.authUserId,
      is_company_driver: person.is_company_driver === true,
      is_dot_driver: person.is_dot_driver === true,
      archived_at: archived ? text(person.archived_at) || null : null
    },
    sensitive: Object.values(sensitive).some(value => value !== null) ? sensitive : null,
    contacts
  }
}

// ---------------------------------------------------------------------------
// Incidents
// ---------------------------------------------------------------------------

const INCIDENT_TYPES: Record<string, string> = {
  injuries: 'injury',
  injury: 'injury',
  'near-misses': 'near_miss',
  'near-miss': 'near_miss',
  near_miss: 'near_miss',
  'property-damage': 'property_damage',
  property_damage: 'property_damage',
  automotive: 'vehicle',
  vehicle: 'vehicle',
  environmental: 'environmental',
  security: 'security',
  'medical-refusals': MEDICAL_REFUSAL_INCIDENT_TYPE,
  'drug-alcohol': DRUG_ALCOHOL_INCIDENT_TYPE
}

const SEVERITIES: Record<string, string> = { low: 'minor', minor: 'minor', moderate: 'moderate', medium: 'moderate', serious: 'serious', high: 'serious', critical: 'critical', severe: 'critical' }

/** 1.0 open / in-review → submitted; in-workflow → approved (accepted and being worked); closed → closed. */
export const incidentStatus = (status: unknown) => {
  const word = text(status).toLowerCase().replace(/[\s_]+/g, '-')

  if (word === 'closed') return 'closed'
  if (word === 'in-workflow') return 'approved'

  return 'submitted'
}

export type IncidentContext = {
  timeZone: string
  locationId: string | null
  divisionId: string | null
  personnelId: string | null

  /** The 2.0 employee a 1.0 personnel id was copied to (for the drug & alcohol consent forms). */
  personnelIdOf?: (sourceId: string) => string | null
}

/** The 1.0 incident as 1.0's screens read it: the payload's fields, with the row's own columns as fallbacks. */
export const readIncident = (row: Row) => {
  const r = unwrapPayload(row.source_payload)
  const t = (key: string) => text(r[key])
  const personAffected = t('personAffected') || firstText(r, ['PersonAffected', 'Person'])
  const dateOccurred = t('dateOccurred') || firstText(r, ['IncidentDateTime', 'DTStamp', 'reportDateTime'])
  const category = (t('category') || t('incidentCategory')).toLowerCase()
  const division = cleanName(t('division') || firstText(r, ['Division']))
  const location = t('location') || t('site') || firstText(r, ['IncidentLocationName', 'LocationDetail'])
  const locationDetail = t('locationDetail') || firstText(r, ['LocationDetail'])

  return {
    payload: r,
    title: text(row.title) || t('title') || t('displayName') || t('IncidentName'),
    status: t('status') || text(row.status),
    category,
    severity: (t('severity') || text(row.severity)).toLowerCase(),
    dateOccurred,
    occurredColumn: row.occurred_at,
    submittedAt: t('submittedAt') || firstText(r, ['IncidentSubmitted', 'reportDateTime', 'DTStamp']),
    description: t('description') || firstText(r, ['IncidentDescription', 'WorkDayDetails', 'InjuryTypeDesc']),
    personAffected,
    personnelId: t('personnelId'),
    reportedBy: t('reportedBy') || firstText(r, ['SubmittedBy', 'Person']),
    reportedByTitle: t('reportedByTitle') || firstText(r, ['ReportedByTitle']),
    witnessNames: t('witnessNames') || firstText(r, ['WitnessNames', 'witnessName']),
    division,
    location,
    locationDetail,
    departmentName: t('departmentName') || firstText(r, ['DepartmentName', 'department']),
    siteId: t('siteId'),
    incidentTypeName: t('incidentTypeName') || firstText(r, ['IncidentTypeName']),
    workersComp: r.workersCompRelevant === true || t('workersCompRelevant').toLowerCase() === 'true' || Boolean(t('workersCompCaseId')),
    oshaCaseId: t('oshaCaseId'),
    attachments: Array.isArray(r.attachments) ? r.attachments.length : 0
  }
}

/**
 * The Medical Evaluation / Treatment Refusal Acknowledgment on a 1.0 medical refusal (payload.medicalRefusalAcknowledgment,
 * industrial-web medical-refusal-acknowledgment.ts), as 2.0 stores it in forge_incidents.medical_refusal. 2.0 reads it
 * with its own parser, so the answers and both signatures mean the same; 1.0 had no patient statement, so it stays empty.
 * A signature 1.0 kept as a link instead of a drawn image isn't copied (2.0 shows only drawn signatures).
 */
export const incidentMedicalRefusal = (row: Row): { value: MedicalRefusal | null; problems: string[] } => {
  const raw = record(unwrapPayload(row.source_payload).medicalRefusalAcknowledgment)
  const value = parseMedicalRefusal(raw)
  const problems: string[] = []

  value.patientStatement = ''

  for (const [key, label] of [
    ['employeeSignature', 'employee'],
    ['witnessSignature', 'witness'],
  ] as const) {
    if (value[key] && !isMedicalRefusalSignature(value[key])) {
      problems.push(`The ${label} signature on the medical refusal isn't a drawn image 2.0 can show; not copied.`)
      value[key] = ''
    }
  }

  if (!medicalRefusalHasContent(value)) {
    return { value: null, problems: ['Medical refusal with no signed acknowledgment in 1.0; copied as a Medical Refusal without the form.'] }
  }

  const incomplete = medicalRefusalValidationMessage(value)

  if (incomplete) problems.push(`Medical refusal acknowledgment is incomplete (${incomplete}); copied as 1.0 had it. Review it.`)

  return { value, problems }
}

/**
 * The supervisor's reasonable suspicion observation on a 1.0 Drug/Alcohol incident (payload.reasonableSuspicion,
 * industrial-web reasonable-suspicion.ts), as 2.0 stores it in forge_incidents.reasonable_suspicion, read with 2.0's
 * own parser. A signature 1.0 kept as a link instead of a drawn image isn't copied.
 */
export const incidentReasonableSuspicion = (row: Row): { value: ReasonableSuspicion | null; problems: string[] } => {
  const value = parseReasonableSuspicion(unwrapPayload(row.source_payload).reasonableSuspicion)
  const problems: string[] = []

  for (const [key, who] of [
    ['observerSignature', 'supervisor'],
    ['secondObserverSignature', 'second observer']
  ] as const) {
    if (value[key] && !isDrugAlcoholSignature(value[key])) {
      problems.push(`The ${who} signature on the reasonable suspicion observation isn't a drawn image 2.0 can show; not copied.`)
      value[key] = ''
    }
  }

  if (!reasonableSuspicionHasContent(value)) {
    return { value: null, problems: ['Drug/Alcohol incident with no reasonable suspicion observation in 1.0; copied as Drug & Alcohol without it.'] }
  }

  const incomplete = reasonableSuspicionValidationMessage(value)

  if (incomplete) problems.push(`Reasonable suspicion observation is incomplete (${incomplete}); copied as 1.0 had it. Review it.`)

  return { value, problems }
}

/**
 * The Drug & Alcohol Consent and Test forms on a 1.0 incident (payload.drugAlcoholConsents, industrial-web
 * drug-alcohol-incident.ts), as 2.0 stores them in forge_incidents.drug_alcohol_consents. Older 1.0 incidents kept one
 * form as payload.drugAlcohol, for the person affected. Employee links follow the copied people; a signature 1.0 kept
 * as a link instead of a drawn image isn't copied.
 */
export const incidentDrugAlcoholConsents = (
  row: Row,
  context: { personnelId?: string | null; personnelIdOf?: (sourceId: string) => string | null } = {}
): { value: DrugAlcoholConsent[]; problems: string[] } => {
  const payload = unwrapPayload(row.source_payload)
  const legacy = !Array.isArray(payload.drugAlcoholConsents)
  const incident = readIncident(row)
  const problems: string[] = []

  const value = parseDrugAlcoholConsents(legacy ? [payload.drugAlcohol] : payload.drugAlcoholConsents).map((consent, index) => {
    const sourcePersonnelId = consent.personnelId || (legacy ? incident.personnelId : '')
    const personnelId = (sourcePersonnelId && context.personnelIdOf?.(sourcePersonnelId)) || (legacy ? context.personnelId || '' : '')
    const employeeName = consent.employeeName || (legacy ? incident.personAffected : '')
    const label = employeeName || `Consent form ${index + 1}`

    for (const [key, who] of [
      ['employeeSignature', 'employee'],
      ['witnessSignature', 'witness']
    ] as const) {
      if (consent[key] && !isDrugAlcoholSignature(consent[key])) {
        problems.push(`${label}: the ${who} signature on the drug & alcohol consent isn't a drawn image 2.0 can show; not copied.`)
        consent[key] = ''
      }
    }

    if (sourcePersonnelId && !personnelId) problems.push(`${label}: the drug & alcohol consent's employee wasn't copied; kept by name.`)

    const copied = { ...consent, employeeName, personnelId }
    const incomplete = employeeName ? drugAlcoholConsentValidationMessage(copied) : 'no employee'

    if (incomplete) problems.push(`${label}: drug & alcohol consent is incomplete (${incomplete}); copied as 1.0 had it. Review it.`)

    return copied
  })

  return { value, problems }
}

/** Witness names typed as one line ("Pat Lee, Sam Ortiz; Kim"), one per person. */
export const splitWitnesses = (value: unknown) =>
  text(value)
    .split(/\s*(?:[,;\n]|\band\b|&)\s*/i)
    .map(cleanName)
    .filter(name => name && !/^(none|n\/a|na|no witnesses?)$/i.test(name))

export type IncidentPerson = { role: 'injured' | 'involved' | 'witness' | 'reporter'; personnelId: string | null; notes: string | null }

export const mapIncident = (row: Row, context: IncidentContext) => {
  const incident = readIncident(row)
  const problems: string[] = []
  const occurredLocal = parseDateTime(incident.dateOccurred)
  let occurredAt = toInstant(occurredLocal, context.timeZone)

  if (!occurredAt && row.occurred_at) occurredAt = new Date(String(row.occurred_at)).toISOString()

  if (!occurredAt) {
    occurredAt = new Date(String(row.created_at)).toISOString()
    problems.push('No date it happened; used the date it was entered in 1.0.')
  }

  const reportedAt = toInstant(parseDateTime(incident.submittedAt), context.timeZone) || new Date(String(row.created_at)).toISOString()
  const status = incidentStatus(incident.status)
  const updatedAt = new Date(String(row.updated_at || row.created_at)).toISOString()
  const type = INCIDENT_TYPES[incident.category] || 'other'
  let severity = SEVERITIES[incident.severity] || (type === 'near_miss' ? 'near_miss' : null)

  if (!incident.category) problems.push('No incident type in 1.0; set to Other.')

  const refusal = type === MEDICAL_REFUSAL_INCIDENT_TYPE ? incidentMedicalRefusal(row) : { value: null, problems: [] }

  problems.push(...refusal.problems)

  const suspicion = type === DRUG_ALCOHOL_INCIDENT_TYPE ? incidentReasonableSuspicion(row) : { value: null, problems: [] }

  problems.push(...suspicion.problems)

  const consents = incidentDrugAlcoholConsents(row, context)

  problems.push(...consents.problems)

  if (!severity) {
    severity = 'minor'
    problems.push(`${incident.severity ? `Severity "${incident.severity}" isn't a 2.0 severity` : 'No severity in 1.0'}; set to Minor. Review it.`)
  }

  const summary = cleanName(incident.title) || [incident.personAffected, incident.location, occurredLocal.date].filter(Boolean).join(' - ') || 'Incident'

  const details = [
    incident.incidentTypeName ? `Injury type: ${incident.incidentTypeName}` : '',
    incident.location || incident.locationDetail ? `Where: ${[incident.location, incident.locationDetail].filter(Boolean).join(', ')}` : '',
    incident.departmentName ? `Department: ${incident.departmentName}` : ''
  ].filter(Boolean)

  const people: IncidentPerson[] = []

  if (context.personnelId || incident.personAffected) {
    people.push({
      role: type === 'injury' ? 'injured' : 'involved',
      personnelId: context.personnelId,
      notes: context.personnelId ? null : incident.personAffected
    })
  }

  for (const witness of splitWitnesses(incident.witnessNames)) people.push({ role: 'witness', personnelId: null, notes: witness })
  if (incident.reportedBy) people.push({ role: 'reporter', personnelId: null, notes: [incident.reportedBy, incident.reportedByTitle].filter(Boolean).join(', ') })

  return {
    incident: {
      status,
      incident_type: type,
      severity,
      occurred_at: occurredAt,
      reported_at: reportedAt,
      location_id: context.locationId,
      division_id: context.divisionId,
      summary: summary.slice(0, 500),
      description: [incident.description, details.length ? details.join('\n') : ''].filter(Boolean).join('\n\n') || null,
      involves_injury: type === 'injury',
      involves_vehicle: type === 'vehicle',
      property_damage: type === 'property_damage',
      osha_review_flag: type === 'injury' || Boolean(incident.oshaCaseId),
      workers_comp_review_flag: incident.workersComp,
      medical_refusal: refusal.value,
      reasonable_suspicion: suspicion.value,
      drug_alcohol_consents: consents.value,
      submitted_at: reportedAt,
      approved_at: status === 'approved' || status === 'closed' ? updatedAt : null,
      closed_at: status === 'closed' ? updatedAt : null,
      created_at: new Date(String(row.created_at)).toISOString()
    },
    people,
    occurredYear: Number((occurredAt as string).slice(0, 4)),
    attachments: incident.attachments,
    problems,
    read: incident
  }
}

// ---------------------------------------------------------------------------
// Incident files
// ---------------------------------------------------------------------------

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** 1.0 accepted incident files up to 25 MB; so does 2.0 for files copied from 1.0. */
export const MAX_FILE_BYTES = 25 * 1024 * 1024

export type IncidentFile = { documentId: string; fileName: string; contentType: string; uploadedAt: string | null }

/**
 * The files 1.0 shows on an incident: entries of payload.attachments naming a stored document (forge_documents), read
 * as 1.0's own readIncidentAttachments reads them. Entries without one (older imports kept only a name or a link)
 * have no file in 1.0 to copy; they are counted as `unstored`.
 */
export const incidentFiles = (row: Row): { files: IncidentFile[]; unstored: number } => {
  const entries = unwrapPayload(row.source_payload).attachments
  const files: IncidentFile[] = []
  const seen = new Set<string>()
  let unstored = 0

  for (const entry of Array.isArray(entries) ? entries : []) {
    const item = record(entry)
    const documentId = item ? text(item.documentId).toLowerCase() : ''

    if (!item || !UUID_PATTERN.test(documentId)) {
      unstored += 1
      continue
    }

    if (seen.has(documentId)) continue
    seen.add(documentId)
    files.push({
      documentId,
      fileName: text(item.fileName) || text(item.originalFilename) || text(item.name),
      contentType: text(item.contentType) || text(item.mimeType),
      uploadedAt: text(item.uploadedAt) || null
    })
  }

  return { files, unstored }
}

/** A file name 2.0 can keep (1 to 255 characters, no folders), keeping the extension when it has to be shortened. */
export const evidenceFileName = (value: unknown) => {
  const name = text(value).replace(/\\/g, '/').split('/').pop()!.replace(/[\u0000-\u001f]/g, '').trim() || 'Attachment'

  if (name.length <= 255) return name

  const dot = name.lastIndexOf('.')
  const extension = dot > 0 && name.length - dot <= 16 ? name.slice(dot) : ''

  return name.slice(0, 255 - extension.length) + extension
}

export const evidenceType = (contentType: unknown) => (text(contentType).toLowerCase().startsWith('image/') ? 'photo' : 'document')

// ---------------------------------------------------------------------------
// OSHA cases and Form 300A
// ---------------------------------------------------------------------------

const RECORDABILITY: Record<string, string> = {
  RECORDABLE: 'RECORDABLE',
  YES: 'RECORDABLE',
  NOT_RECORDABLE: 'NOT_RECORDABLE',
  NON_RECORDABLE: 'NOT_RECORDABLE',
  NONRECORDABLE: 'NOT_RECORDABLE',
  NO: 'NOT_RECORDABLE',
  PRIVACY_CASE: 'PRIVACY_CASE',
  PRIVACY: 'PRIVACY_CASE'
}

/** 1.0's recordabilityFromFlags: privacy first, then an explicit status, then the recordable flags. */
export const recordability = (payload: Row, linkedRecordable?: unknown) => {
  if (asBool(payload.privacyCase ?? payload.isPrivacyCase) === true) return 'PRIVACY_CASE'
  const explicit = text(payload.recordabilityStatus) || text(payload.recordability) || text(payload.classification)

  if (explicit) return RECORDABILITY[explicit.toUpperCase().replace(/[\s-]+/g, '_')] || 'PENDING'
  const flag = asBool(payload.oshaRecordable ?? payload.recordable ?? linkedRecordable)

  return flag === true ? 'RECORDABLE' : flag === false ? 'NOT_RECORDABLE' : 'PENDING'
}

export const caseOutcome = (raw: unknown) => {
  const word = text(raw).toUpperCase().replace(/[\s-]+/g, '_')

  if (!word) return null
  if (['G', 'DEATH', 'FATALITY'].includes(word)) return 'death'
  if (['H', 'DAYS_AWAY', 'DAYS_AWAY_FROM_WORK'].includes(word)) return 'days_away'
  if (['I', 'JOB_TRANSFER_RESTRICTION', 'JOB_TRANSFER', 'RESTRICTION', 'TRANSFER_OR_RESTRICTION'].includes(word)) return 'job_transfer_restriction'
  if (['J', 'OTHER_RECORDABLE', 'OTHER'].includes(word)) return 'other_recordable'

  return null
}

const CASE_TYPES = ['injury', 'skin_disorder', 'respiratory_condition', 'poisoning', 'hearing_loss', 'other_illness']

export const caseType = (raw: unknown) => {
  const value = text(raw)

  if (!value) return null
  const digit = value.replace(/[^\d]/g, '')

  if (/^[1-6]$/.test(digit)) return CASE_TYPES[Number(digit) - 1]
  const word = value.toUpperCase().replace(/[\s-]+/g, '_')
  const words: Record<string, number> = { INJURY: 1, INJURIES: 1, SKIN: 2, SKIN_DISORDER: 2, SKIN_DISORDERS: 2, RESPIRATORY: 3, RESPIRATORY_CONDITION: 3, POISONING: 4, POISONINGS: 4, HEARING: 5, HEARING_LOSS: 5, OTHER: 6, ALL_OTHER: 6, ALL_OTHER_ILLNESSES: 6 }

  return words[word] ? CASE_TYPES[words[word] - 1] : null
}

/** 1.0's case number ("7", "0007" or "2025-007") as 2.0's `YYYY-NNN`, or null when it has no number in it. */
export const caseNumber = (raw: unknown, year: number) => {
  const digits = /(\d+)\s*$/.exec(text(raw))?.[1]

  if (!digits) return null
  const number = Number(digits.length > 4 && digits.startsWith(String(year)) ? digits.slice(4) : digits)

  return number > 0 ? `${year}-${String(number).padStart(3, '0')}` : null
}

export type OshaContext = {
  locationId: string | null
  divisionId: string | null
  personnelId: string | null
  incidentId: string | null
  linkedIncident?: Row | null
  personnelName?: string | null
  today: string
}

/** The fields 2.0 keeps for a case, read with 1.0's hydrateOshaFromSource names. */
export const mapOshaCase = (row: Row, context: OshaContext) => {
  const payload = unwrapPayload(row.source_payload)
  const employee = record(payload.employee) || {}
  const incident = record(payload.incident) || {}
  const linked = context.linkedIncident || {}
  const problems: string[] = []

  const injuryDate =
    asDate(payload.injuryDate) || asDate(payload.dateOfInjury) || asDate(payload.dateOccurred) || asDate(incident.dateOccurred) || asDate(linked.dateOccurred) || asDate(row.record_date)

  const employeeName = cleanName(
    text(payload.employeeName) || text(payload.workerName) || text(employee.employeeName) || text(employee.name) || text(linked.personAffected) || text(context.personnelName)
  )

  let status = recordability(payload, linked.oshaRecordable)
  const outcome = caseOutcome(payload.caseOutcome ?? payload.outcome)
  const type = caseType(payload.illnessCategory ?? payload.injuryIllnessType ?? payload.columnM)
  let daysAway = Math.max(asInt(payload.daysAway) ?? 0, 0)
  let restrictedDays = Math.max(asInt(payload.restrictedDays) ?? asInt(payload.daysRestricted) ?? asInt(payload.daysJobTransfer) ?? 0, 0)

  // 2.0 counts at most 180 days in all (OSHA's cap), away days first.
  if (daysAway > 180) daysAway = 180
  if (daysAway + restrictedDays > 180) restrictedDays = 180 - daysAway

  // 2.0 flags privacy only on a recordable case. A 1.0 privacy case copied as pending can't carry the flag, so its
  // name is withheld instead (the 300 log's "Privacy Case"); the real one stays in the server-only snapshot.
  let withheldName = false

  if ((status === 'RECORDABLE' || status === 'PRIVACY_CASE') && (!outcome || !type)) {
    problems.push(`Marked recordable in 1.0 without ${!outcome ? 'a case outcome' : 'an injury or illness type'}; copied as pending so it can be completed.`)

    if (status === 'PRIVACY_CASE') {
      withheldName = true
      problems.push('A privacy case in 1.0: the name is copied as "Privacy Case". Mark it a privacy case when completing it.')
    }

    status = 'PENDING'
  }

  const recordable = status === 'RECORDABLE' || status === 'PRIVACY_CASE'
  const archived = Boolean(row.archived_at)
  const closed = ['CLOSED', 'COMPLETE', 'COMPLETED'].includes(text(payload.status || row.status).toUpperCase())
  const year = injuryDate ? Number(injuryDate.slice(0, 4)) : null
  const begin = clockTime(payload.timeBeganWork, payload.timeBeganWorkAmPm)
  const event = clockTime(payload.timeOfEvent, payload.timeOfEventAmPm)
  const description = text(payload.description) || text(payload.injuryDescription) || text(payload.decisionRationale) || text(linked.description)
  const eventLocation = text(payload.eventLocation) || text(payload.whereEventOccurred) || text(payload.location)

  if (injuryDate && injuryDate > context.today) problems.push('The injury date is in the future.')

  return {
    oshaCase: {
      incident_id: context.incidentId,
      personnel_id: context.personnelId,
      location_id: context.locationId,
      division_id: context.divisionId,
      employee_name: withheldName ? 'Privacy Case' : employeeName || 'Unknown employee',
      job_title: text(payload.jobTitle) || text(employee.jobTitle) || null,
      injury_date: injuryDate,
      event_location: eventLocation || null,
      injury_description: description || null,
      recordability: recordable ? 'recordable' : status === 'NOT_RECORDABLE' ? 'not_recordable' : 'pending',
      is_privacy_case: status === 'PRIVACY_CASE',
      case_outcome: recordable ? outcome : null,
      case_type: type,
      days_away: recordable ? daysAway : 0,
      restricted_days: recordable ? restrictedDays : 0,
      date_of_death: recordable && outcome === 'death' ? asDate(payload.dateOfDeath) : null,
      employee_street: text(payload.street) || text(employee.street) || text(employee.address) || null,
      employee_city: text(payload.city) || text(employee.city) || null,
      employee_state: text(payload.state) || text(employee.state) || null,
      employee_zip: text(payload.zip) || text(employee.zip) || text(employee.zipCode) || null,
      employee_date_of_birth: asDate(payload.dateOfBirth) || asDate(employee.dateOfBirth),
      employee_date_hired: asDate(payload.dateHired) || asDate(employee.dateHired),
      employee_sex: sexOf(payload.gender ?? employee.gender),
      physician_name: text(payload.physicianName) || text(payload.physician) || null,
      treatment_facility: text(payload.treatmentFacility) || text(payload.facility) || null,
      treatment_street: text(payload.treatmentStreet) || null,
      treatment_city: text(payload.treatmentCity) || null,
      treatment_state: text(payload.treatmentState) || null,
      treatment_zip: text(payload.treatmentZip) || null,
      treated_in_er: asBool(payload.treatedInEr),
      hospitalized_overnight: asBool(payload.hospitalizedOvernight),
      time_began_work: begin,
      time_of_event: event,
      time_cannot_be_determined: asBool(payload.timeCannotBeDetermined) === true,
      activity_before: text(payload.activityBefore) || text(payload.whatDoing) || null,
      what_happened: text(payload.whatHappened) || null,
      injury_or_illness: text(payload.injuryOrIllness) || description || null,
      object_or_substance: text(payload.objectOrSubstance) || null,
      completed_by_name: text(payload.completedBy) || null,
      completed_by_title: text(payload.completedByTitle) || null,
      completed_by_phone: text(payload.completedByPhone) || null,
      completed_date: asDate(payload.completedByDate),
      status: archived ? 'voided' : closed ? 'closed' : 'open',
      void_reason: archived ? 'Archived in Forge 1.0 before the move to 2.0.' : null,
      voided_at: archived ? new Date(String(row.archived_at)).toISOString() : null,
      closed_at: closed && !archived ? new Date(String(row.updated_at || row.created_at)).toISOString() : null,
      created_at: new Date(String(row.created_at)).toISOString()
    },
    sourceCaseNumber: text(payload.caseNumber),
    year,
    division: divisionFromPayload(payload) || divisionFromPayload(incident) || cleanName(linked.division) || divisionFromPayload(employee),
    problems
  }
}

/** The free-text establishment on a 1.0 case: a site's name, a room ("5th Floor"), or a path ("Company / Division / Room"). */
export const caseEstablishment = (payload: Row) => cleanName(text(payload.establishment) || text(payload.establishmentName) || text(payload.establishment_name))

export type PlaceCandidate = { names: unknown[]; locationId: string | null; division?: string | null }

/**
 * Where an establishment text puts a case: the text, and each part of it split at "/", ">", "|", "\\" or " - ", is
 * compared (without case or extra spaces) with the names of mapped sites and OSHA divisions. Only an answer naming
 * exactly one 2.0 location counts; a room name, or parts naming two places, give none.
 */
export const placeFromEstablishment = (value: unknown, candidates: PlaceCandidate[]) => {
  const whole = cleanName(value)

  if (!whole) return null
  const parts = new Set([whole, ...whole.split(/\s*[/>|\\]\s*|\s+[-–]\s+/)].map(nameKey).filter(Boolean))
  const matches = candidates.filter(candidate => candidate.locationId && candidate.names.some(name => nameKey(name) && parts.has(nameKey(name))))
  const locations = new Set(matches.map(candidate => candidate.locationId))

  if (locations.size !== 1) return null

  return { locationId: matches[0].locationId as string, division: matches.map(candidate => candidate.division).find(Boolean) || null }
}

/** The recordability group of a case for the mapping file's oshaUnplaced setting. */
export const unplacedGroup = (recordabilityValue: unknown) =>
  recordabilityValue === 'recordable' ? 'recordable' : recordabilityValue === 'not_recordable' ? 'notRecordable' : 'pending'

/** 1.0's Form 300A details for one establishment and year (parseOshaForm300AMeta). */
export const read300A = (raw: unknown, establishmentName = '') => {
  const value = record(raw)

  if (!value) return null
  const naics = text(value.naics).replace(/\D/g, '').slice(0, 6)

  return {
    establishment_name: text(value.establishmentName) || text(value.establishment) || establishmentName || null,
    street: text(value.street) || null,
    city: text(value.city) || null,
    state: text(value.state) || null,
    zip: text(value.zip) || null,
    industry_description: text(value.industryDescription) || null,
    naics_code: naics.length >= 2 ? naics : null,
    annual_average_employees: asInt(value.annualAverageEmployees),
    total_hours_worked: asInt(value.totalHoursWorked),
    certifier_name: text(value.companyExecutive) || null,
    certifier_title: text(value.executiveTitle) || null,
    certifier_phone: text(value.phone) || null,
    certification_date: asDate(value.certificationDate)
  }
}

export type Form300A = NonNullable<ReturnType<typeof read300A>>

/** Certified in 2.0 only when 1.0 had everything a certification needs; otherwise kept as a draft to finish. */
export const isCertifiable = (meta: Form300A) =>
  Boolean(meta.certifier_name && meta.certifier_title && meta.certification_date && meta.annual_average_employees !== null && meta.total_hours_worked !== null)

// ---------------------------------------------------------------------------
// Mapping file (reviewed by the person running the copy)
// ---------------------------------------------------------------------------

export type MappingFile = {
  sourceTenantId: string
  organizationId: string
  /** 1.0 site id → existing 2.0 location id, or null to create a location from the site. */
  sites: Record<string, string | null>
  /** 1.0 OSHA division (as written) → 2.0 location id, "site:<1.0 site id>", or "new" to create a location named after it. */
  oshaDivisions: Record<string, string>
  /** 1.0 role code → 2.0 tenant role key. */
  roles: Record<string, string>
  /** 2.0 role for a user with no mapped 1.0 role. */
  defaultRole: string
  /**
   * OSHA cases no division, site, incident, employee or establishment places, by recordability: "skip" (the default,
   * with a note) or where to put them: a 2.0 location id, "site:<1.0 site id>" or a 1.0 site id.
   */
  oshaUnplaced?: Partial<Record<'pending' | 'recordable' | 'notRecordable', string>>
  /**
   * Active 1.0 QR codes 2.0 has no place for yet (their equipment or vehicle isn't copied, or 2.0 has no QR code for
   * what they point at): "wait" (the default: not copied, and scan can't be switched), "leave" (not copied; their
   * stickers stop working at the switch) or "location" (copied as a scan-menu QR code on their site's location).
   */
  scanUnplaced?: string
  alertSignFeeds?: string
  /** 1.0 QR id → the 1.0 form its sticker opens in 2.0, for a sticker whose own 1.0 page has no place in 2.0. */
  scanForms?: Record<string, string>
  /** 1.0 form ids whose automatic EHS Director signature (autoEhsSignature) is turned on in 2.0 too. */
  autoSignatures?: string[]
  /**
   * Driver files 1.0 only links to in its old Firebase storage, which 1.0's import also put in 1.0's document storage:
   * the company's Firebase id, and each stored object's size and type by its key there. A link whose file isn't listed is
   * noted, not copied.
   */
  firebaseFiles?: { business: string; files: Record<string, { size: number; contentType: string }> }
  /** 1.0 let any employee who entered their number return equipment to service. 2.0 makes that a QR setting, off by default. */
  scanEmployeeReturnToService?: boolean
  /**
   * 1.0 equipment type (free text, as written) → 2.0 asset type (ASSET_TYPES). A type not listed becomes "equipment".
   * The draft suggests one from the name; the company reviews it.
   */
  equipmentTypes?: Record<string, string>
}

export const SCAN_UNPLACED_CHOICES = ['wait', 'leave', 'location'] as const

export const OSHA_UNPLACED_GROUPS = ['pending', 'recordable', 'notRecordable'] as const

export const TENANT_ROLE_KEYS = ['company-owner', 'company-administrator', 'location-administrator', 'supervisor', 'employee', 'read-only']

/** A draft for 1.0 role codes: administrators and owners keep their access, everyone else is an employee. */
export const suggestRole = (code: unknown) => {
  const word = text(code).toLowerCase()

  if (/owner/.test(word)) return 'company-owner'
  if (/admin/.test(word)) return /site|location|facility/.test(word) ? 'location-administrator' : 'company-administrator'
  if (/supervisor|manager|lead/.test(word)) return 'supervisor'
  if (/read|view|auditor/.test(word)) return 'read-only'

  return 'employee'
}

/** Problems with a mapping file before anything is copied. */
export const checkMapping = (mapping: MappingFile, known: { locationIds: string[]; siteIds: string[]; divisions: string[]; roleCodes: string[] }) => {
  const problems: string[] = []
  const locations = new Set(known.locationIds)

  for (const [site, target] of Object.entries(mapping.sites || {})) {
    if (!known.siteIds.includes(site)) problems.push(`sites: ${site} isn't a site of this 1.0 company.`)
    if (target !== null && !locations.has(target)) problems.push(`sites: ${site} points at ${target}, which isn't a location of this 2.0 company.`)
  }

  for (const division of known.divisions) {
    const target = Object.entries(mapping.oshaDivisions || {}).find(([name]) => nameKey(name) === nameKey(division))?.[1]

    if (!target) problems.push(`oshaDivisions: "${division}" has OSHA cases or a Form 300A but no location.`)
    else if (target !== 'new' && !target.startsWith('site:') && !locations.has(target)) problems.push(`oshaDivisions: "${division}" points at ${target}, which isn't a location of this 2.0 company.`)
    else if (target.startsWith('site:') && !known.siteIds.includes(target.slice(5))) problems.push(`oshaDivisions: "${division}" points at ${target}, which isn't a site of this 1.0 company.`)
  }

  for (const code of known.roleCodes) {
    const target = mapping.roles?.[code] || mapping.defaultRole

    if (!TENANT_ROLE_KEYS.includes(target)) problems.push(`roles: "${code}" maps to "${target}", which isn't a 2.0 role.`)
  }

  if (!TENANT_ROLE_KEYS.includes(mapping.defaultRole)) problems.push(`defaultRole: "${mapping.defaultRole}" isn't a 2.0 role.`)

  const unplaced = mapping.oshaUnplaced

  if (unplaced !== undefined && unplaced !== null && !record(unplaced)) problems.push('oshaUnplaced: must be an object such as { "pending": "skip", "recordable": "skip" }.')

  for (const [group, choice] of Object.entries(record(unplaced) || {})) {
    const value = text(choice)

    if (!(OSHA_UNPLACED_GROUPS as readonly string[]).includes(group)) problems.push(`oshaUnplaced: "${group}" isn't one of ${OSHA_UNPLACED_GROUPS.join(', ')}.`)
    else if (value !== 'skip' && !locations.has(value) && !known.siteIds.includes(value.replace(/^site:/, ''))) {
      problems.push(`oshaUnplaced: "${group}" is "${value}", which is neither "skip", a location of this 2.0 company nor a site of this 1.0 company.`)
    }
  }

  if (mapping.scanUnplaced !== undefined && !(SCAN_UNPLACED_CHOICES as readonly string[]).includes(mapping.scanUnplaced)) {
    problems.push(`scanUnplaced: "${mapping.scanUnplaced}" isn't one of ${SCAN_UNPLACED_CHOICES.join(', ')}.`)
  }

  if (mapping.alertSignFeeds !== undefined && !(ALERT_SIGN_CHOICES as readonly string[]).includes(mapping.alertSignFeeds)) {
    problems.push(`alertSignFeeds: "${mapping.alertSignFeeds}" isn't one of ${ALERT_SIGN_CHOICES.join(', ')}.`)
  }

  if (mapping.scanForms !== undefined && !record(mapping.scanForms)) problems.push('scanForms: must be an object such as { "<1.0 QR id>": "<1.0 form id>" }.')
  if (mapping.autoSignatures !== undefined && !(Array.isArray(mapping.autoSignatures) && mapping.autoSignatures.every(id => typeof id === 'string'))) problems.push('autoSignatures: must be a list of 1.0 form ids.')
  if (mapping.firebaseFiles !== undefined) {
    const { business, files } = (record(mapping.firebaseFiles) ? mapping.firebaseFiles : {}) as Row

    if (!/^business-\w+$/.test(text(business)) || !record(files)) problems.push('firebaseFiles: must be an object such as { "business": "business-123", "files": { "<1.0 storage key>": { "size": 1, "contentType": "application/pdf" } } }.')
    else {
      const wrong = Object.entries(files as Row).filter(([key, file]) => !key.startsWith(`tenants/${mapping.sourceTenantId}/`) || !record(file) || !(Number((file as Row).size) >= 1) || !text((file as Row).contentType))

      if (wrong.length) problems.push(`firebaseFiles: ${wrong.length} file(s) aren't in this company's 1.0 storage, or have no size or type.`)
    }
  }

  if (mapping.scanEmployeeReturnToService !== undefined && typeof mapping.scanEmployeeReturnToService !== 'boolean') {
    problems.push('scanEmployeeReturnToService: must be true or false.')
  }

  const types = mapping.equipmentTypes

  if (types !== undefined && types !== null && !record(types)) problems.push('equipmentTypes: must be an object such as { "Forklift": "forklift" }.')

  for (const [name, type] of Object.entries(record(types) || {})) {
    if (!(ASSET_TYPES as readonly string[]).includes(text(type))) problems.push(`equipmentTypes: "${name}" maps to "${text(type)}", which isn't one of ${ASSET_TYPES.join(', ')}.`)
  }

  return problems
}

// ---------------------------------------------------------------------------
// Corrective actions
// ---------------------------------------------------------------------------
//
// 1.0 writes industrial_corrective_actions from six places (manual create, inspection completion, QR issue reports,
// sanitation, an older API route, the Firebase import), each with its own status and priority words. The readers
// below follow legacy/forge-platform/apps/platform-api/src/modules/industrial/industrial-domain.service.ts and its
// reports, which count OPEN / ACTIVE / IN_PROGRESS as open and COMPLETED (or any completed_at) as done.

const CAPA_OPEN_WORDS = ['', 'OPEN', 'ACTIVE', 'NEW', 'ACKNOWLEDGED', 'SUBMITTED', 'APPROVED', 'ASSIGNED', 'DUE', 'PENDING', 'DRAFT', 'PUBLISHED', 'REOPENED']
const CAPA_IN_PROGRESS_WORDS = ['IN_PROGRESS', 'STARTED', 'WORKING', 'UNDERWAY']

/** 1.0 status → 2.0 status, or null for a status 2.0 has no match for. 1.0 has no verification step, so done is closed. */
export const capaStatus = (status: unknown, completedAt: unknown): string | null => {
  const word = text(status).toUpperCase().replace(/[\s-]+/g, '_')

  if (/^(CANCEL|VOID|DENIED|RESCIND|REJECT)/.test(word)) return 'canceled'
  if (/^(COMPLET|CLOS|RESOLV|DONE|VERIF|PASSED)/.test(word)) return 'closed'
  // No status but a completion date: 1.0's reports count it as done.
  if (!word && completedAt) return 'closed'
  if (CAPA_IN_PROGRESS_WORDS.includes(word)) return 'in_progress'
  if (CAPA_OPEN_WORDS.includes(word)) return 'open'

  return completedAt ? 'closed' : null
}

const CAPA_SEVERITIES: Record<string, string> = {
  LOW: 'low',
  MINOR: 'low',
  MEDIUM: 'moderate',
  MODERATE: 'moderate',
  NORMAL: 'moderate',
  HIGH: 'high',
  MAJOR: 'high',
  SERIOUS: 'high',
  CRITICAL: 'critical',
  SEVERE: 'critical',
  URGENT: 'critical'
}

const CAPA_SOURCES: Record<string, { type: string; label: string }> = {
  INSPECTION: { type: 'inspection', label: 'Inspection' },
  INCIDENT: { type: 'incident', label: 'Incident' },
  QR_ISSUE: { type: 'other', label: 'QR issue report' },
  SANITATION_FINDING: { type: 'other', label: 'Sanitation finding' },
  SANITATION_ENV_SAMPLE: { type: 'other', label: 'Sanitation environmental sample' }
}

/** The inline photos 1.0 keeps in a CAPA's payload: inspection and QR report photos, then close-out photos. */
export const capaPhotoLists = (payload: Row) => [
  { values: Array.isArray(payload.photos) ? payload.photos : [], label: 'Photo from Forge 1.0' },
  { values: Array.isArray(payload.closeoutPhotos) ? payload.closeoutPhotos : [], label: 'Close-out photo from Forge 1.0' }
]

/** personnelName: the 1.0 person the CAPA is assigned to, used when they have no 2.0 record. */
export type CapaContext = { locationId: string | null; divisionId: string | null; personnelId: string | null; personnelName?: string | null }

export const mapCorrectiveAction = (row: Row, context: CapaContext) => {
  const payload = unwrapPayload(row.source_payload)
  const problems: string[] = []
  const rawStatus = text(row.status)
  let status = capaStatus(rawStatus, row.completed_at)

  if (!status) {
    status = 'open'
    problems.push(`Status "${rawStatus}" isn't a 2.0 status; copied as Open. Review it.`)
  }

  const priority = text(row.priority) || text(row.risk_level) || text(payload.priority)
  let severity = CAPA_SEVERITIES[priority.toUpperCase()]

  if (!severity) {
    severity = 'moderate'
    if (priority) problems.push(`Priority "${priority}" isn't a 2.0 severity; set to Moderate. Review it.`)
  }

  const parent = text(row.parent_entity_type).toUpperCase().replace(/[\s-]+/g, '_')
  const known = CAPA_SOURCES[parent]
  const source = known || (['', 'MANUAL', 'UNKNOWN'].includes(parent) ? { type: 'manual', label: '' } : { type: 'other', label: text(row.parent_entity_type) })
  const inspectionTitle = text(payload.inspectionTitle)
  const sourceReference = source.label ? `${source.label} in 1.0${parent === 'INSPECTION' && inspectionTitle ? `: ${inspectionTitle}` : ''}`.slice(0, 500) : null

  // A QR report's "owner" is the person who reported it, not someone assigned to fix it.
  const reporter = parent === 'QR_ISSUE'
  const fullTitle = cleanName(row.title) || cleanName(payload.title) || 'Corrective action'
  const title = fullTitle.length > 200 ? fullTitle.slice(0, 199) + '…' : fullTitle
  const ownerName = cleanName(row.owner_name) || (reporter ? '' : cleanName(context.personnelName))

  const details = [
    fullTitle !== title ? fullTitle : '',
    text(row.description),
    text(row.finding) ? `Finding: ${text(row.finding)}` : '',
    reporter && ownerName ? `Reported by: ${ownerName}${payload.immediateHazard === true ? ' (immediate hazard)' : ''}` : '',
    reporter && text(payload.category) ? `Category: ${text(payload.category)}` : '',
    !reporter && ownerName && !context.personnelId ? `Owner in 1.0: ${ownerName}` : ''
  ].filter(Boolean)

  const dueDate = asDate(row.due_date) || asDate(payload.dueDate)
  const updatedAt = new Date(String(row.updated_at || row.created_at)).toISOString()
  const completedAt = row.completed_at ? new Date(String(row.completed_at)).toISOString() : null
  const done = status === 'closed' ? completedAt || updatedAt : null
  const by = cleanName(row.closeout_completed_by_name)
  const evidence = text(row.evidence_notes)

  const closure =
    status === 'closed'
      ? [`Completed in Forge 1.0${by ? ` by ${by}` : ''}. 1.0 has no verification step.`, evidence].filter(Boolean).join('\n\n')
      : status === 'canceled'
        ? 'Canceled in Forge 1.0.'
        : null

  return {
    capa: {
      title,
      description: details.join('\n\n') || fullTitle,
      action_type: 'corrective',
      severity,
      status,
      source_type: source.type,
      source_id: null,
      source_reference: sourceReference,
      location_id: context.locationId,
      division_id: context.divisionId,
      assigned_personnel_id: reporter ? null : context.personnelId,
      action_plan: text(row.required_action) || null,
      due_at: dueDate ? `${dueDate}T23:59:00.000Z` : null,
      completed_at: done,
      closed_at: done,
      closure_notes: closure,
      created_at: new Date(String(row.created_at)).toISOString(),
      updated_at: updatedAt
    },
    problems
  }
}

// ---------------------------------------------------------------------------
// Safety Supplies (port slice 28d)
// ---------------------------------------------------------------------------

const lowerKey = (value: unknown) => text(value).toLowerCase().replace(/[\s-]+/g, '_')

/** A positive amount, or null (1.0 keeps 0 for "not set" on several fields). */
const positive = (value: unknown) => {
  const amount = Number(value)

  return value !== null && value !== undefined && value !== '' && Number.isFinite(amount) && amount > 0 ? amount : null
}

/** Zero or more, or null. */
const amountOrNull = (value: unknown) => {
  const amount = Number(value)

  return value !== null && value !== undefined && value !== '' && Number.isFinite(amount) && amount >= 0 ? amount : null
}

const dayOf = (value: unknown) => (value ? asDate(value) || new Date(String(value)).toISOString().slice(0, 10) : null)

const isoOf = (value: unknown) => (value ? new Date(String(value)).toISOString() : null)

export const SUPPLY_INVENTORY_TYPES = ['consumable', 'reusable', 'serialized', 'lot_controlled', 'employee_assigned']

/** 1.0's supply room types are 2.0's (upper case); anything else is "other". */
export const supplyRoomKind = (raw: unknown) => {
  const kind = lowerKey(raw)

  return ['supply_room', 'warehouse', 'cabinet', 'vehicle', 'job_site', 'other'].includes(kind) ? kind : 'other'
}

export const isSupplyActive = (row: Row) => !row.archived_at && ['', 'ACTIVE'].includes(text(row.status).toUpperCase())

/**
 * A 1.0 item as a 2.0 catalog item. 1.0 let an item track lots and serial numbers at once, and expiry without lots;
 * 2.0 keeps expiry per lot and one of the two, so those are settled here (serial numbers win) and noted.
 */
export const mapSupplyItem = (row: Row, context: { categoryId: string | null; courseIds: string[] }) => {
  const problems: string[] = []
  let type = lowerKey(row.inventory_type)

  if (!SUPPLY_INVENTORY_TYPES.includes(type)) {
    if (type) problems.push(`Tracking "${text(row.inventory_type)}" isn't a 2.0 type; copied as consumable.`)
    type = 'consumable'
  }

  const serial = row.serial_tracking_required === true || type === 'serialized'
  let lot = row.lot_tracking_required === true || type === 'lot_controlled'

  if (serial && lot) {
    problems.push('1.0 tracked both lots and serial numbers; 2.0 keeps serial numbers.')
    lot = false
  }

  let expiry = row.expiration_tracking_required === true

  // 2.0 keeps expiry dates on lots: an item that tracked expiry tracks lots too (a serialized one can't).
  if (expiry && serial) {
    problems.push('Expiry tracking dropped: 2.0 keeps expiry per lot, and the item is serialized.')
    expiry = false
  } else if (expiry) lot = true

  if (serial) type = 'serialized'
  else if (type === 'serialized') type = lot ? 'lot_controlled' : 'reusable'

  const standards = [row.ansi_standard, row.astm_standard, row.niosh_approval, row.nfpa_standard, row.manufacturer_certification].map(text).filter(Boolean).join('; ')
  const extra = [text(row.short_name) && `Short name: ${text(row.short_name)}`, text(row.gl_account) && `GL account: ${text(row.gl_account)}`, text(row.cost_center) && `Cost center: ${text(row.cost_center)}`]
  const codes = Array.isArray(row.required_training_codes) ? (row.required_training_codes as unknown[]).map(text).filter(Boolean) : []

  if (codes.length && codes.length !== context.courseIds.length) problems.push(`Required training ${codes.join(', ')}: only courses found in 2.0 by code are kept.`)

  const min = amountOrNull(row.minimum_quantity)
  let max = amountOrNull(row.maximum_quantity)

  if (max !== null && min !== null && max < min) {
    problems.push('The maximum was below the minimum in 1.0; the maximum is left empty.')
    max = null
  }

  return {
    item: {
      item_number: text(row.item_number).slice(0, 40),
      name: cleanName(row.name) || text(row.item_number) || 'Item',
      description: text(row.description) || null,
      category_id: context.categoryId,
      inventory_type: type,
      lot_tracking: lot,
      expiration_tracking: expiry,
      serial_tracking: serial,
      assign_to_employee: row.employee_assignment_required === true || type === 'employee_assigned',
      unit_of_measure: (text(row.unit_of_measure) || 'EA').toUpperCase().slice(0, 20),
      package_quantity: positive(row.package_quantity),
      sku: text(row.sku) || text(row.internal_item_number) || null,
      barcode: text(row.barcode) || null,
      upc: text(row.upc) || null,
      manufacturer: text(row.manufacturer) || text(row.brand) || null,
      model: text(row.model) || text(row.manufacturer_part_number) || null,
      ppe_category: text(row.ppe_category) || null,
      standards: standards || null,
      min_quantity: min,
      max_quantity: max,
      reorder_point: amountOrNull(row.reorder_point),
      reorder_quantity: positive(row.reorder_quantity),
      lead_time_days: positive(row.lead_time_days) === null ? null : Math.round(Number(row.lead_time_days)),
      standard_cost: amountOrNull(row.standard_cost),
      last_cost: amountOrNull(row.last_purchase_cost),
      average_cost: amountOrNull(row.average_unit_cost),
      inspection_interval_days: row.inspection_required === true && positive(row.inspection_frequency_days) ? Math.round(Number(row.inspection_frequency_days)) : null,
      required_course_ids: context.courseIds,
      notes: extra.filter(Boolean).join('\n') || null,
      archived_at: isSupplyActive(row) ? null : isoOf(row.archived_at || row.updated_at),
      created_at: isoOf(row.created_at),
      updated_at: isoOf(row.updated_at)
    },
    problems
  }
}

const MOVEMENT_KINDS: Record<string, string> = {
  RECEIVE: 'receive',
  RECEIPT: 'receive',
  ISSUE: 'issue',
  PPE_ISSUE: 'issue',
  RETURN: 'return',
  PPE_RETURN: 'ppe_return',
  TRANSFER_OUT: 'transfer_out',
  TRANSFER_IN: 'transfer_in',
  KIT_RESTOCK: 'kit_restock',
  ADJUST: 'adjust'
}

/**
 * A 1.0 stock transaction's 2.0 movement kind, and a reason when it becomes an adjustment (counts, scrap, damage,
 * expiry). Reservations are left out: 2.0 keeps them on the request lines, which are copied with their requests.
 */
export const supplyMovement = (row: Row): { kind: string; reason: string | null } | null => {
  const type = text(row.transaction_type).toUpperCase().replace(/[\s-]+/g, '_')

  if (['RESERVE', 'RELEASE', 'UNRESERVE'].includes(type)) return null
  const kind = MOVEMENT_KINDS[type] || 'adjust'
  const reason = text(row.reason)
  const label = type ? type.toLowerCase().replace(/_/g, ' ') : 'adjustment'

  return { kind, reason: kind === 'adjust' && type !== 'ADJUST' ? `${label.charAt(0).toUpperCase() + label.slice(1)} in 1.0${reason ? `: ${reason}` : ''}` : reason || null }
}

/** The supply room a 1.0 transaction happened in: where stock left for a decrease, where it arrived otherwise. */
export const supplyMovementRoom = (row: Row) => {
  const quantity = Number(row.quantity)

  return text(quantity < 0 ? row.source_location_id || row.destination_location_id : row.destination_location_id || row.source_location_id) || null
}

const UNIT_STATUSES = ['available', 'issued', 'assigned', 'out_of_service', 'lost', 'retired']
const UNIT_CONDITIONS: Record<string, string> = { new: 'new', good: 'good', fair: 'fair', poor: 'fair', damaged: 'damaged', unsafe: 'unsafe', lost: 'lost' }

/** A serialized unit. 2.0 needs a supply room for a unit on the shelf; one without becomes out of service. */
export const mapSupplyUnit = (row: Row, context: { roomId: string | null; locationId: string | null; personnelId: string | null }) => {
  const problems: string[] = []
  let status = lowerKey(row.status)

  if (!UNIT_STATUSES.includes(status)) {
    problems.push(`Unit status "${text(row.status)}" isn't a 2.0 status; copied as out of service.`)
    status = 'out_of_service'
  }

  if (row.archived_at && status !== 'retired') status = 'retired'
  if ((status === 'assigned' || status === 'issued') && !context.personnelId) problems.push("The person holding it wasn't copied; it keeps its status without a holder.")

  if (status === 'available' && !context.roomId) {
    problems.push('On the shelf in 1.0 but in no supply room that was copied; copied as out of service.')
    status = 'out_of_service'
  }

  return {
    unit: {
      asset_number: text(row.forge_asset_number),
      manufacturer_serial: text(row.manufacturer_serial_number) || null,
      supply_location_id: context.roomId,
      location_id: context.locationId,
      status,
      condition: UNIT_CONDITIONS[lowerKey(row.condition)] || 'good',
      assigned_personnel_id: status === 'assigned' || status === 'issued' ? context.personnelId : null,
      received_on: dayOf(row.purchase_date),
      last_inspected_on: dayOf(row.last_inspection_at),
      next_inspection_on: status === 'retired' || status === 'lost' ? null : dayOf(row.next_inspection_at),
      status_note: row.retirement_date ? `Retired ${dayOf(row.retirement_date)} in 1.0.` : null,
      created_at: isoOf(row.created_at),
      updated_at: isoOf(row.updated_at)
    },
    problems
  }
}

const RETURN_CONDITIONS = ['good', 'fair', 'damaged', 'unsafe', 'lost']
const DISPOSITIONS = ['return_to_stock', 'scrap', 'lost']

/** A PPE assignment. 1.0's LOST becomes returned as lost, which is how 2.0 records it. */
export const mapSupplyAssignment = (row: Row) => {
  const status = text(row.status).toUpperCase()
  const returned = status !== 'ASSIGNED' && status !== ''
  const condition = status === 'LOST' ? 'lost' : lowerKey(row.return_condition)
  const disposition = status === 'LOST' ? 'lost' : lowerKey(row.return_disposition)

  return {
    quantity: positive(row.quantity) ?? 1,
    issued_on: dayOf(row.issue_date) || dayOf(row.created_at),
    replacement_due_on: dayOf(row.replacement_due_date),
    expected_return_on: dayOf(row.expected_return_date),
    status: returned ? 'returned' : 'assigned',
    returned_at: returned ? isoOf(row.returned_at || row.updated_at) : null,
    return_condition: returned ? (RETURN_CONDITIONS.includes(condition) ? condition : null) : null,
    return_disposition: returned ? (DISPOSITIONS.includes(disposition) ? disposition : null) : null,
    return_note: [text(row.notes), text(row.size_label) && `Size in 1.0: ${text(row.size_label)}`].filter(Boolean).join('\n') || null,
    created_at: isoOf(row.created_at)
  }
}

/** A lot. 1.0's expired lots stay current in 2.0 (expiry is a date there, not a status). */
export const mapSupplyLot = (row: Row) => {
  const status = lowerKey(row.status)
  const quantity = amountOrNull(row.quantity) ?? 0

  return {
    lot_number: text(row.lot_number) || 'LOT',
    manufacturer_lot: text(row.manufacturer_lot) || null,
    quantity,
    expires_on: dayOf(row.expiration_date),
    received_on: dayOf(row.date_received),
    status: quantity === 0 ? 'depleted' : status === 'quarantined' ? 'quarantined' : 'current',
    quarantine_reason: status === 'quarantined' ? 'Quarantined in 1.0.' : null,
    created_at: isoOf(row.created_at),
    updated_at: isoOf(row.updated_at)
  }
}

/** A vendor; 1.0 kept the address in one box, which goes on the first line. */
export const mapSupplyVendor = (row: Row) => {
  const lines = text(row.address)
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean)

  return {
    vendor_number: text(row.vendor_number),
    name: cleanName(row.name) || text(row.vendor_number),
    account_number: text(row.account_number) || null,
    contact_name: text(row.sales_rep_name) || null,
    phone: text(row.phone) || null,
    email: text(row.email) || null,
    website: text(row.website) || null,
    address_line1: lines[0] || null,
    address_line2: lines.slice(1).join(', ') || null,
    payment_terms: text(row.payment_terms) || null,
    shipping_terms: text(row.shipping_terms) || null,
    notes: text(row.notes) || null,
    status: isSupplyActive(row) ? 'active' : 'inactive',
    created_at: isoOf(row.created_at),
    updated_at: isoOf(row.updated_at)
  }
}

// ---- open and closed work: requests, purchasing, counts, kits, inspections, settings ----------------------------
//
// Read as 1.0's industrial-safety-supplies.service.ts and industrial-supply-request-qr.service.ts write them.

const pick = (raw: unknown, table: Record<string, string>, fallback: string) => table[text(raw).toUpperCase().replace(/[\s-]+/g, '_')] || fallback

const REQUEST_STATUSES: Record<string, string> = {
  SUBMITTED: 'submitted',
  PENDING: 'submitted',
  UNDER_REVIEW: 'in_review',
  APPROVED: 'approved',
  PARTIALLY_APPROVED: 'approved',
  READY_FOR_PICKUP: 'ready',
  PARTIALLY_FULFILLED: 'partially_fulfilled',
  BACKORDERED: 'backordered',
  FULFILLED: 'fulfilled',
  DENIED: 'denied',
  CANCELLED: 'cancelled',
  CANCELED: 'cancelled'
}

/** A 1.0 request status as 2.0's (anything unknown is a new request, to be reviewed again). */
export const supplyRequestStatus = (raw: unknown) => pick(raw, REQUEST_STATUSES, 'submitted')

/** Requests that are over: nothing stays reserved for them. */
export const SUPPLY_REQUEST_CLOSED = ['fulfilled', 'denied', 'cancelled']

const PRIORITIES: Record<string, string> = { LOW: 'routine', NORMAL: 'routine', ROUTINE: 'routine', HIGH: 'soon', SOON: 'soon', URGENT: 'urgent', EMERGENCY: 'urgent' }

/** A 1.0 supply request (who asked, where, how urgent, where it stands); the caller places it and names the requester. */
export const mapSupplyRequest = (row: Row) => {
  const status = supplyRequestStatus(row.status)
  const kind = pick(row.requestor_type, { EMPLOYEE: 'employee', CONTRACTOR: 'contractor', VISITOR: 'visitor' }, 'employee')
  const closedAt = isoOf(row.fulfilled_at || row.denied_at || row.cancelled_at || (SUPPLY_REQUEST_CLOSED.includes(status) ? row.updated_at : null))
  const hash = text(row.public_status_token_hash).toLowerCase()

  return {
    request_number: text(row.request_number),
    source: /^QR/.test(text(row.source).toUpperCase()) ? 'qr' : 'app',
    requester_kind: kind,
    requester_company: text(row.contractor_company) || null,
    requester_phone: text(row.contractor_phone) || null,
    work_area: text(row.work_area) || null,
    priority: pick(row.priority, PRIORITIES, 'routine'),
    needed_by: dayOf(row.needed_by),
    notes:
      [text(row.reason) && `Reason: ${text(row.reason)}`, text(row.notes), text(row.internal_notes) && `Internal notes in 1.0: ${text(row.internal_notes)}`, text(row.contractor_email) && `Email: ${text(row.contractor_email)}`]
        .filter(Boolean)
        .join('\n\n')
        .slice(0, 4000) || null,
    status,
    employee_message: text(row.employee_message) || null,
    denial_reason: status === 'denied' ? text(row.denial_reason) || 'Denied in 1.0.' : null,
    cancel_reason: status === 'cancelled' ? 'Cancelled in 1.0.' : null,
    // 1.0 and 2.0 both keep the SHA-256 of the requester's status link.
    status_token_hash: /^[0-9a-f]{64}$/.test(hash) ? hash : null,
    submitted_at: isoOf(row.submitted_at || row.created_at),
    reviewed_at: isoOf(row.review_started_at),
    approved_at: isoOf(row.approved_at),
    ready_at: isoOf(row.ready_at),
    closed_at: closedAt,
    updated_at: isoOf(row.updated_at || row.created_at)
  }
}

const LINE_STATUSES: Record<string, string> = {
  PENDING: 'pending',
  APPROVED: 'approved',
  PARTIALLY_APPROVED: 'approved',
  RESERVED: 'approved',
  READY: 'approved',
  READY_FOR_PICKUP: 'approved',
  PARTIALLY_FULFILLED: 'approved',
  BACKORDERED: 'backordered',
  DENIED: 'denied',
  FULFILLED: 'fulfilled',
  CANCELLED: 'cancelled',
  CANCELED: 'cancelled'
}

/**
 * A request line's amounts as 2.0 holds them: approved covers what was issued and reserved (lines from before 1.0
 * kept an approved amount record none), and nothing stays reserved on a closed request.
 */
export const mapSupplyRequestLine = (row: Row, requestStatus: string) => {
  const requested = positive(row.quantity_requested)

  if (!requested) return null
  const issued = Math.min(amountOrNull(row.quantity_issued) ?? 0, requested)
  const reserved = SUPPLY_REQUEST_CLOSED.includes(requestStatus) ? 0 : Math.min(amountOrNull(row.quantity_reserved) ?? 0, requested)
  const approved = Math.min(requested, Math.max(amountOrNull(row.quantity_approved) ?? 0, issued, reserved))
  let status = pick(row.status, LINE_STATUSES, 'pending')

  if (requestStatus === 'fulfilled' && status === 'pending') status = 'fulfilled'
  if (requestStatus === 'cancelled' && status === 'pending') status = 'cancelled'
  if (requestStatus === 'denied' && status === 'pending') status = 'denied'

  return {
    custom_description: text(row.custom_item_description) || null,
    quantity_requested: requested,
    quantity_approved: approved,
    quantity_reserved: Math.min(reserved, approved),
    quantity_issued: Math.min(issued, approved),
    status,
    expected_on: dayOf(row.expected_availability_date),
    status_note: [text(row.denial_reason), text(row.backorder_reason), text(row.notes)].filter(Boolean).join('\n').slice(0, 1000) || null,
    updated_at: isoOf(row.updated_at || row.created_at)
  }
}

const EVENT_KINDS: Record<string, string> = {
  REQUEST_CREATED: 'submitted',
  REQUEST_SUBMITTED: 'submitted',
  REVIEW_STARTED: 'in_review',
  REQUEST_ASSIGNED: 'assigned',
  REQUEST_APPROVED: 'approved',
  REQUEST_BACKORDERED: 'backordered',
  REQUEST_DENIED: 'denied',
  REQUEST_READY: 'ready',
  REQUEST_FULFILLED: 'fulfilled',
  REQUEST_CANCELLED: 'cancelled'
}

/** One step in a request's history. */
export const mapSupplyRequestEvent = (row: Row) => {
  const metadata = record(row.metadata_json) || {}
  const kind = pick(row.event_type, EVENT_KINDS, 'note')

  return {
    kind,
    from_status: row.previous_status ? supplyRequestStatus(row.previous_status) : null,
    to_status: row.new_status ? supplyRequestStatus(row.new_status) : null,
    message: (text(metadata.message) || text(metadata.note) || text(metadata.reason) || (kind === 'note' ? `${text(row.event_type) || 'Event'} in 1.0.` : '')).slice(0, 2000) || null,
    metadata: { ...metadata, source_system: 'forge_1x', source_event: text(row.event_type) },
    created_at: isoOf(row.created_at)
  }
}

const PO_STATUSES: Record<string, string> = {
  DRAFT: 'draft',
  PENDING_APPROVAL: 'draft',
  APPROVED: 'approved',
  ORDERED: 'ordered',
  PARTIAL: 'partially_received',
  PARTIALLY_RECEIVED: 'partially_received',
  RECEIVED: 'received',
  CLOSED: 'closed',
  CANCELLED: 'cancelled',
  CANCELED: 'cancelled'
}

/** A purchase order's header. 1.0 had no step between "waiting for approval" and a draft, so those are drafts. */
export const mapSupplyPurchaseOrder = (row: Row) => {
  const status = pick(row.status, PO_STATUSES, 'draft')
  const ordered = ['ordered', 'partially_received', 'received', 'closed'].includes(status)

  return {
    po_number: text(row.po_number),
    status,
    order_date: dayOf(row.order_date),
    expected_on: dayOf(row.expected_delivery),
    notes: [text(row.notes), text(row.status).toUpperCase() === 'PENDING_APPROVAL' ? 'Waiting for approval in 1.0.' : ''].filter(Boolean).join('\n\n') || null,
    subtotal: amountOrNull(row.subtotal) ?? 0,
    tax: amountOrNull(row.tax_amount) ?? 0,
    shipping: amountOrNull(row.shipping_amount) ?? 0,
    approved_at: status !== 'draft' && status !== 'cancelled' ? isoOf(row.updated_at || row.created_at) : null,
    ordered_at: ordered ? isoOf(row.order_date || row.updated_at || row.created_at) : null,
    received_at: status === 'received' || status === 'closed' ? isoOf(row.updated_at) : null,
    closed_at: status === 'closed' || status === 'cancelled' ? isoOf(row.updated_at) : null,
    close_reason: status === 'cancelled' ? 'Cancelled in 1.0.' : status === 'closed' ? 'Closed in 1.0.' : null,
    created_at: isoOf(row.created_at),
    updated_at: isoOf(row.updated_at || row.created_at)
  }
}

/** A purchase order line, or null when nothing was ordered. */
export const mapSupplyPurchaseOrderLine = (row: Row) => {
  const ordered = positive(row.quantity_ordered)

  if (!ordered) return null
  // 2.0 works out the line total (and the order's total) itself.
  return {
    quantity_ordered: ordered,
    quantity_received: Math.min(amountOrNull(row.quantity_received) ?? 0, ordered),
    unit_cost: amountOrNull(row.unit_price) ?? 0
  }
}

const COUNT_STATUSES: Record<string, string> = { DRAFT: 'in_progress', IN_PROGRESS: 'in_progress', PENDING_APPROVAL: 'submitted', SUBMITTED: 'submitted', APPROVED: 'completed', COMPLETED: 'completed', CANCELLED: 'cancelled', CANCELED: 'cancelled' }

/** An inventory count's header. */
export const mapSupplyCount = (row: Row) => {
  const status = row.archived_at ? 'cancelled' : pick(row.status, COUNT_STATUSES, 'in_progress')

  return {
    count_number: text(row.count_number),
    count_type: pick(row.count_type, { CYCLE: 'cycle', FULL: 'full', SPOT: 'spot' }, 'cycle'),
    blind: Boolean(row.blind),
    status,
    note: text(row.notes) || null,
    started_at: isoOf(row.created_at),
    submitted_at: status === 'submitted' || status === 'completed' ? isoOf(row.submitted_at || row.updated_at) : null,
    completed_at: status === 'completed' ? isoOf(row.approved_at || row.submitted_at || row.updated_at) : null,
    cancelled_at: status === 'cancelled' ? isoOf(row.archived_at || row.updated_at) : null,
    cancel_reason: status === 'cancelled' ? (row.archived_at ? 'Archived in 1.0.' : 'Cancelled in 1.0.') : null,
    updated_at: isoOf(row.updated_at || row.created_at)
  }
}

const KIT_STATUSES: Record<string, string> = { READY: 'ready', NEEDS_RESTOCK: 'needs_restock', LOW: 'needs_restock', EXPIRED: 'expired', OUT_OF_SERVICE: 'out_of_service', ARCHIVED: 'archived', INACTIVE: 'archived' }
const KIT_TYPES: Record<string, string> = { FIRST_AID: 'first_aid', SPILL: 'spill', SPILL_KIT: 'spill', EYEWASH: 'eyewash', EYE_WASH: 'eyewash', AED: 'aed', FIRE: 'fire', FIRE_EXTINGUISHER: 'fire', TRAUMA: 'trauma', BLEED: 'trauma' }

/** A kit's header. 1.0 didn't count what is in a kit, only what should be; a ready kit is taken as full. */
export const mapSupplyKit = (row: Row) => ({
  kit_number: text(row.kit_number),
  name: cleanName(row.name) || text(row.kit_number) || 'Kit',
  kit_type: pick(row.kit_type, KIT_TYPES, 'other'),
  status: row.archived_at ? 'archived' : pick(row.status, KIT_STATUSES, 'ready'),
  notes: text(row.notes) || null,
  created_at: isoOf(row.created_at),
  updated_at: isoOf(row.updated_at || row.created_at)
})

const INSPECTION_TYPES: Record<string, string> = { PERIODIC: 'periodic', PRE_USE: 'pre_use', PREUSE: 'pre_use', ANNUAL: 'annual', POST_INCIDENT: 'post_incident' }
const INSPECTION_CONDITIONS: Record<string, string> = { NEW: 'new', GOOD: 'good', FAIR: 'fair', POOR: 'fair', DAMAGED: 'damaged', UNSAFE: 'unsafe' }

/** A unit inspection. 2.0 records pass or fail; anything but a pass is a fail, and a fail says what was wrong. */
export const mapSupplyInspection = (row: Row) => {
  const result = /^PASS/.test(text(row.result).toUpperCase()) ? 'pass' : 'fail'
  const deficiencies = text(row.deficiencies) || (result === 'fail' ? `Recorded as ${text(row.result).toLowerCase() || 'failed'} in 1.0.` : '')

  return {
    inspection_type: pick(row.inspection_type, INSPECTION_TYPES, 'other'),
    inspected_on: dayOf(row.inspection_date) || dayOf(row.created_at),
    result,
    condition: pick(row.condition, INSPECTION_CONDITIONS, 'good'),
    deficiencies: deficiencies || null,
    corrective_action: text(row.corrective_action) || null,
    next_inspection_on: dayOf(row.next_inspection_date),
    created_at: isoOf(row.created_at)
  }
}

/** The photos 1.0 kept on an inspection (photos_json: data URLs, stored documents or storage keys, as elsewhere in 1.0). */
export const supplyInspectionPhotos = (row: Row): unknown[] => {
  let value: unknown = row.photos_json

  if (typeof value === 'string') {
    try {
      value = JSON.parse(value)
    } catch {
      value = null
    }
  }

  return Array.isArray(value) ? value.filter(entry => entry !== null && entry !== undefined && entry !== '') : []
}

// 1.0's supply audit log (industrial_supply_audit_log), by the record it was about, as 2.0's supply activity. An
// inspection's entry goes on its unit, as 2.0 records inspections there. Requests and transfers aren't included: 2.0
// keeps a request's history as its events, copied with it, and a transfer is its own record.
const AUDIT_SUBJECTS: Record<string, string> = {
  supply_item: 'item',
  supply_location: 'location',
  supply_category: 'category',
  supply_vendor: 'vendor',
  supply_po: 'purchase_order',
  supply_count: 'count',
  ppe_assignment: 'assignment',
  supply_inspection: 'serial',
  supply_settings: 'settings',
  industrial_supply_settings: 'settings'
}

const AUDIT_ACTIONS: Record<string, [string, string]> = {
  CREATE: ['created', 'Added'],
  UPDATE: ['updated', 'Changed'],
  DELETE: ['archived', 'Archived'],
  STATUS_CHANGE: ['status', 'Status changed'],
  APPROVE: ['approved', 'Approved'],
  INSPECT: ['inspected', 'Inspected'],
  ADJUST: ['adjusted', 'Stock adjusted'],
  RECEIVE: ['received', 'Received'],
  ISSUE: ['issued', 'Issued'],
  PPE_ISSUE: ['issued', 'PPE issued'],
  PPE_RETURN: ['returned', 'PPE returned'],
  FULFILL: ['fulfilled', 'Request fulfilled'],
  TRANSFER: ['transferred', 'Transferred']
}

/** The 2.0 activity subject a 1.0 audit entry belongs to, or null when 2.0 keeps that history another way. */
export const supplyAuditSubject = (row: Row) => AUDIT_SUBJECTS[text(row.resource_type).toLowerCase()] || null

/** A 1.0 audit entry as a 2.0 activity line: what happened, why, and the values 1.0 recorded before and after. */
export const mapSupplyAudit = (row: Row) => {
  const type = text(row.action).toUpperCase().replace(/[\s-]+/g, '_')
  const [action, label] = AUDIT_ACTIONS[type] || [lowerKey(type) || 'updated', type ? type.charAt(0) + type.slice(1).toLowerCase().replace(/_/g, ' ') : 'Changed']
  const reason = text(row.reason)

  return {
    action,
    message: `${label} in Forge 1.0${reason ? `: ${reason}` : ''}`.slice(0, 1000),
    metadata: {
      source_system: 'forge_1x',
      source_action: text(row.action),
      ...(record(row.previous_value) ? { previous: row.previous_value } : {}),
      ...(record(row.new_value) ? { new: row.new_value } : {}),
      ...(reason ? { reason } : {})
    },
    created_at: isoOf(row.created_at)
  }
}

// ---- Disciplinary actions (port slice 29) ---------------------------------------------------------------------------

const DISCIPLINE_TYPES = ['coaching', 'verbal_warning', 'written_warning', 'final_warning', 'suspension', 'termination']
const DISCIPLINE_CATEGORIES = ['safety', 'ppe', 'attendance', 'conduct', 'policy', 'other']

/**
 * A 1.0 disciplinary action as 2.0's (points and counts-until are set by 2.0 from the type and date, as 1.0 derived them).
 * Returns null for an action type 2.0 doesn't have; an unknown category becomes "other" with a note.
 */
export const mapDisciplinaryAction = (row: Row) => {
  const actionType = lowerKey(row.action_type)

  if (!DISCIPLINE_TYPES.includes(actionType)) return null
  const category = lowerKey(row.category) || 'safety'
  const rescinded = text(row.status).toUpperCase() === 'RESCINDED'
  const notes: string[] = []

  if (!DISCIPLINE_CATEGORIES.includes(category)) notes.push(`Its 1.0 category "${text(row.category)}" isn't one 2.0 has; recorded as Other.`)

  return {
    action: {
      action_type: actionType,
      category: DISCIPLINE_CATEGORIES.includes(category) ? category : 'other',
      action_date: dayOf(row.action_date) || dayOf(row.created_at),
      reason: (text(row.reason) || 'No reason was recorded in Forge 1.0.').slice(0, 4000),
      details: text(row.details).slice(0, 8000) || null,
      issued_by_name: text(row.issued_by_name).slice(0, 200) || null,
      status: rescinded ? 'rescinded' : 'active',
      rescinded_at: rescinded ? isoOf(row.rescinded_at || row.updated_at || row.created_at) : null,
      rescinded_reason: rescinded ? (text(row.rescinded_reason) || 'Rescinded in Forge 1.0 (no reason recorded).').slice(0, 4000) : null,
      created_at: isoOf(row.created_at),
      updated_at: isoOf(row.updated_at || row.created_at),
      archived_at: isoOf(row.archived_at)
    },
    notes
  }
}

/** The write-ups 1.0 attached to a disciplinary action (stored documents, by id). */
export const disciplineAttachments = (row: Row) => {
  let value: unknown = row.attachments

  if (typeof value === 'string') {
    try {
      value = JSON.parse(value)
    } catch {
      value = null
    }
  }

  if (!Array.isArray(value)) return []

  return value.flatMap(entry => {
    const item = record(entry)
    const documentId = text(item?.documentId).toLowerCase()

    return item && UUID_PATTERN.test(documentId) ? [{ documentId, fileName: text(item.fileName) || 'Attachment', contentType: text(item.contentType) }] : []
  })
}

/** 1.0's supply settings as 2.0's; 1.0 warned at several days before expiry, 2.0 at one (the earliest). */
export const mapSupplySettings = (row: Row) => {
  const days = (Array.isArray(row.expiration_warning_days) ? row.expiration_warning_days : []).map(Number).filter(day => Number.isInteger(day) && day >= 1 && day <= 365)

  return {
    allow_negative_stock: Boolean(row.allow_negative_inventory),
    require_signature: row.require_employee_acknowledgment !== false,
    allow_training_override: Boolean(row.allow_ppe_issue_override),
    require_count_approval: Boolean(row.require_adjustment_approval),
    blind_counts: Boolean(row.require_blind_inventory_count),
    require_po_approval: row.require_po_approval !== false,
    enable_purchase_requests: row.enable_purchase_requests !== false,
    ...(days.length ? { expiry_warning_days: Math.max(...days) } : {})
  }
}

// ---------------------------------------------------------------------------
// Inline photos (corrective-action payloads and form answers)
// ---------------------------------------------------------------------------
//
// 1.0 kept some photos inside the record: an inspection's or QR report's photos and a CAPA's close-out photos in its
// payload, and form photo answers. Each is a data URL ({ id, fileName, contentType, dataUrl }, as 1.0's field and web
// apps send them), a reference to an object in 1.0's document storage ({ objectKey, sizeBytes }, as sanitation stores
// them), a stored document ({ documentId }) or an outside link. The copy stores the first three as 2.0 evidence.

const PHOTO_EXTENSIONS: Record<string, string> = { 'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'image/heic': 'heic', 'image/heif': 'heif' }

/** 2.0's photo uploads are held to 10 MB (and the forge-evidence bucket to the same). */
export const MAX_INLINE_PHOTO_BYTES = 10 * 1024 * 1024

export const photoExtension = (contentType: unknown) => PHOTO_EXTENSIONS[text(contentType).toLowerCase()] || null

export type InlinePhoto =
  | { kind: 'data'; fileName: string; contentType: string; dataUrl: string }
  | { kind: 'object'; fileName: string; contentType: string; objectKey: string; sizeBytes: number | null }
  | { kind: 'document'; fileName: string; contentType: string; documentId: string }
  | { kind: 'link' | 'unknown'; fileName: string; contentType: string }

const OBJECT_KEY_FIELDS = ['objectKey', 'object_key', 'storageKey', 's3Key', 'storagePath', 'key']

/** What one 1.0 photo entry is (see above). */
export const readInlinePhoto = (entry: unknown): InlinePhoto => {
  const item = record(entry)
  const raw = typeof entry === 'string' ? text(entry) : ''
  const candidates = item ? [item.dataUrl, item.dataURL, item.url, item.src, item.uri].map(text) : [raw]
  const dataUrl = candidates.find(value => /^data:/i.test(value)) || ''
  const link = (item ? [...candidates, text(item.downloadUrl), text(item.downloadURL)] : [raw]).find(value => /^https?:\/\//i.test(value)) || ''
  const documentId = item ? text(item.documentId).toLowerCase() : UUID_PATTERN.test(raw) ? raw.toLowerCase() : ''
  const objectKey = item ? firstText(item, OBJECT_KEY_FIELDS) : !dataUrl && !link && !documentId && /^tenants\//.test(raw) ? raw : ''
  const declaredType = item ? firstText(item, ['contentType', 'mimeType', 'type']).toLowerCase() : ''
  const dataType = /^data:([^;,]+)/i.exec(dataUrl)?.[1]?.toLowerCase() || ''
  const contentType = (dataUrl ? dataType : declaredType) || declaredType || 'image/jpeg'
  const named = item ? firstText(item, ['fileName', 'originalFilename', 'name']) : ''
  const fileName = evidenceFileName(named || `photo.${photoExtension(contentType) || 'jpg'}`)

  if (dataUrl) return { kind: 'data', fileName, contentType, dataUrl }
  if (documentId && UUID_PATTERN.test(documentId)) return { kind: 'document', fileName, contentType, documentId }
  if (objectKey && !/^https?:/i.test(objectKey)) return { kind: 'object', fileName, contentType, objectKey, sizeBytes: asInt(item?.sizeBytes ?? item?.size ?? item?.fileSizeBytes) }

  return { kind: link ? 'link' : 'unknown', fileName, contentType }
}

const looksLike = (contentType: string, bytes: Uint8Array) => {
  if (contentType === 'image/jpeg' || contentType === 'image/jpg') return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
  if (contentType === 'image/png') return bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
  if (contentType === 'image/webp') return String.fromCharCode(...bytes.slice(0, 4)) === 'RIFF' && String.fromCharCode(...bytes.slice(8, 12)) === 'WEBP'
  if (contentType === 'image/gif') return String.fromCharCode(...bytes.slice(0, 3)) === 'GIF'

  return bytes.length > 0
}

/**
 * The image in a data URL, or why it can't be stored: not base64, not an image type 2.0 keeps, bytes that aren't the
 * image they claim to be (as 2.0's own photo upload checks), or larger than 2.0 accepts.
 */
export const decodePhotoDataUrl = (value: unknown): { contentType: string; bytes: Uint8Array } | { error: string } => {
  const match = /^data:([^;,]*)((?:;[^;,]*)*),(.*)$/is.exec(text(value))

  if (!match || !/;base64/i.test(match[2])) return { error: "it isn't a base64 data URL" }
  const contentType = match[1].toLowerCase() === 'image/jpg' ? 'image/jpeg' : match[1].toLowerCase()

  if (!photoExtension(contentType)) return { error: `"${contentType || 'no type'}" isn't an image type 2.0 keeps` }
  const bytes = Buffer.from(match[3].replace(/\s+/g, ''), 'base64')

  if (!bytes.length) return { error: 'it is empty' }
  if (bytes.length > MAX_INLINE_PHOTO_BYTES) return { error: `it is ${bytes.length} bytes, over 2.0's 10 MB` }
  if (!looksLike(contentType, bytes)) return { error: `its bytes aren't a ${contentType} image` }

  return { contentType, bytes: new Uint8Array(bytes) }
}

// ---------------------------------------------------------------------------
// Training
// ---------------------------------------------------------------------------
//
// 1.0 has two kinds of training history (legacy/forge-platform/apps/platform-api/src/modules/industrial):
// - training records (industrial_training_records): imported spreadsheets, the Firebase import and manual entries,
//   one completed course per row, read as industrial-training.service.ts listRecords reads them: course name or
//   title, completed_at / expires_at, and score, result, course code, instructor and notes in the payload, with
//   certificate uploads (payload.certificateUploads, stored documents) as industrial-training-record-attachments reads them.
// - the LMS: courses (industrial_training_sources), assignments to people (industrial_training_assignments and their
//   assignees) and graded completions (industrial_training_completions, with score, passing mark and result).

/** A date (YYYY-MM-DD) as the company's clock shows `instant`. */
export const localDate = (instant: unknown, timeZone: string) => {
  if (!instant) return null
  const at = new Date(String(instant))

  if (Number.isNaN(at.getTime())) return null

  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at)
}

const percentOf = (value: unknown) => {
  if (value === null || value === undefined || value === '') return { value: null, bad: false }
  const number = typeof value === 'number' ? value : Number(text(value).replace(/%$/, ''))

  return Number.isFinite(number) && number >= 0 && number <= 100 ? { value: Math.round(number * 100) / 100, bad: false } : { value: null, bad: true }
}

/** 1.0's result word as 2.0's: passed, failed, incomplete or completed. */
export const trainingResult = (raw: unknown, fallback = 'completed') => {
  const word = text(raw).toUpperCase().replace(/[\s-]+/g, '_')

  if (/^PASS/.test(word)) return 'passed'
  if (/^FAIL/.test(word)) return 'failed'
  if (/^(INCOMPLETE|NOT_COMPLETE)/.test(word)) return 'incomplete'

  return word ? 'completed' : fallback
}

const instantOf = (raw: unknown, timeZone: string) => {
  if (!raw) return null
  if (raw instanceof Date) return Number.isNaN(raw.getTime()) ? null : raw.toISOString()
  const parsed = parseDateTime(raw)

  if (parsed.date) return toInstant(parsed, timeZone)
  const at = new Date(String(raw))

  return Number.isNaN(at.getTime()) ? null : at.toISOString()
}

/** The certificate uploads on a 1.0 training record (readTrainingRecordAttachments). */
export const trainingCertificates = (payload: Row) => {
  const files: IncidentFile[] = []
  const seen = new Set<string>()

  for (const entry of Array.isArray(payload.certificateUploads) ? payload.certificateUploads : []) {
    const item = record(entry)
    const documentId = item ? text(item.documentId).toLowerCase() : ''

    if (!item || !UUID_PATTERN.test(documentId) || seen.has(documentId)) continue
    seen.add(documentId)
    files.push({ documentId, fileName: firstText(item, ['fileName', 'originalFilename', 'name']) || 'Attachment', contentType: firstText(item, ['contentType', 'mimeType']), uploadedAt: text(item.uploadedAt) || null })
  }

  return files
}

/** 2.0 keeps these attachment types on a training record (forge_training_completion_files), up to 12 MB. */
export const TRAINING_FILE_TYPES = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif']
export const MAX_TRAINING_FILE_BYTES = 12 * 1024 * 1024

/** A 1.0 training record as a 2.0 completion of its course, or why it can't be one. */
export const readTrainingRecord = (row: Row, timeZone: string) => {
  const payload = unwrapPayload(row.source_payload)
  const problems: string[] = []
  const courseTitle = (cleanName(row.course_name) || cleanName(row.title) || cleanName(payload.courseName) || cleanName(payload.title) || 'Training').slice(0, 200)
  const completedAt = instantOf(row.completed_at, timeZone) || instantOf(payload.completedAt ?? payload.completionDate ?? payload.dateCompleted, timeZone)
  const score = percentOf(payload.percent ?? payload.scorePercent ?? payload.score)
  let expiresOn = localDate(row.expires_at, timeZone) || asDate(payload.expiresAt ?? payload.expirationDate)

  if (score.bad) problems.push(`Score "${text(payload.percent ?? payload.scorePercent ?? payload.score)}" isn't between 0 and 100; copied without a score.`)
  if (expiresOn && completedAt && expiresOn < completedAt.slice(0, 10)) {
    problems.push(`It expires (${expiresOn}) before it was completed; copied without an expiry date.`)
    expiresOn = null
  }

  const result = typeof payload.result === 'string' && payload.result.trim() ? trainingResult(payload.result) : score.value !== null ? 'passed' : 'completed'
  const notes = [
    text(payload.notes),
    asInt(payload.attemptNumber) ? `Attempt ${asInt(payload.attemptNumber)} in 1.0.` : '',
    text(row.source_collection) === 'training_database_xlsx' ? 'Imported into 1.0 from the training spreadsheet.' : ''
  ].filter(Boolean)

  return {
    courseTitle,
    courseCode: text(payload.courseCode).slice(0, 40) || null,
    employeeNumber: text(payload.employeeNumber) || null,
    // The name the row carries for its person: the spreadsheet import keeps the sheet's (importEmployeeName).
    employeeName: cleanName(firstText(payload, ['employeeName', 'importEmployeeName', 'personnelName', 'traineeName'])) || null,
    archived: Boolean(row.archived_at) || text(row.status).toUpperCase() === 'ARCHIVED',
    completion: completedAt
      ? {
          completed_at: completedAt,
          expires_at: expiresOn,
          score: score.value,
          result,
          instructor: text(payload.instructorName).slice(0, 200) || null,
          certificate_number: firstText(payload, ['certificateNumber', 'certificateNo', 'certificate_number', 'certNumber', 'completionCode']).slice(0, 100) || null,
          notes: notes.join('\n\n').slice(0, 4000) || null,
          source: 'manual',
          approval_status: 'approved',
          approved_at: completedAt,
          created_at: isoOf(row.created_at),
          updated_at: isoOf(row.updated_at || row.created_at)
        }
      : null,
    certificates: trainingCertificates(payload),
    problems
  }
}

export const TRAINING_ONLY_PERSON_NOTE = 'Added from Forge 1.0 training history only: 1.0 had no personnel record for this employee number.'

/**
 * A person 1.0 knows only from training records (an employee number with no 1.0 personnel record: mostly former
 * employees) as an inactive 2.0 person, so their training history has someone to belong to.
 */
export const mapTrainingOnlyPerson = (employeeNumber: string, name: string | null) => {
  const split = splitName(name)

  return {
    first_name: split.first || 'Employee',
    last_name: split.last || text(employeeNumber),
    employee_number: text(employeeNumber),
    employment_status: 'inactive',
    custom_data: { source_system: 'forge_1x', created_from: 'training_records', note: TRAINING_ONLY_PERSON_NOTE }
  }
}

/** A 1.0 LMS course (industrial_training_sources) as a 2.0 course. */
export const mapTrainingCourse = (row: Row) => ({
  title: (cleanName(row.title) || 'Training course').slice(0, 200),
  description: [text(row.description), text(row.edition) ? `Edition: ${text(row.edition)}` : ''].filter(Boolean).join('\n\n') || null,
  is_active: !row.archived_at && ['', 'ACTIVE', 'PUBLISHED'].includes(text(row.status).toUpperCase()),
  custom_data: { source_system: 'forge_1x', source_id: String(row.id) },
  created_at: isoOf(row.created_at),
  updated_at: isoOf(row.updated_at || row.created_at)
})

// Course content (port slice 39a). 1.0 kept versions with sections, but one question bank and one set of materials for the
// whole course, and showed a learner a single material: the one its assignment pinned, else the earliest published.

/** 1.0's kiosk text: a learner ticked it before every quiz. */
export const TRAINING_ACKNOWLEDGEMENT = 'I acknowledge that I have reviewed this training material and understand the requirements.'
export const MAX_TRAINING_MATERIAL_BYTES = 500_000_000
/** Every type 1.0's materials accept (training-materials.mime.ts). 2.0 keeps the extra ones for 1.0's files only. */
export const TRAINING_MATERIAL_TYPES = [
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'video/mp4',
  'video/webm',
  'video/quicktime',
  'video/ogg',
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'text/plain'
]

const TRAINING_TOPICS = ['general', 'new_hire', 'safety', 'loto', 'ppe', 'emergency', 'fleet', 'equipment', 'compliance', 'refresher']
const isPublished = (row: Row) => text(row.status).toUpperCase() === 'PUBLISHED'

/** The topic of a 1.0 material; the media kinds 1.0 once kept there are General, as 1.0 shows them. */
export const trainingTopic = (category: unknown) => {
  const topic = text(category).toLowerCase()

  return TRAINING_TOPICS.includes(topic) ? topic : 'general'
}

/** Whether 1.0 lets learners see a material: published, and its upload (and video conversion) finished. */
export const trainingMaterialShown = (row: Row) => !row.archived_at && text(row.status).toUpperCase() === 'ACTIVE' && isPublished({ status: row.visibility })

/** A section's text, from the blocks 1.0's course player reads; `unread` counts the blocks it couldn't show either. */
export const trainingSectionBody = (content: unknown) => {
  const blocks = typeof content === 'string' ? [content] : Array.isArray(content) ? content : []
  const parts = blocks.map(block => {
    const item = record(block)

    return typeof block === 'string' ? block.trim() : item ? [item.text, item.body, item.content].map(text).find(Boolean) || '' : ''
  })

  return { body: parts.filter(Boolean).join('\n\n') || null, unread: parts.filter(part => !part).length }
}

export const mapTrainingSection = (row: Row) => {
  const minutes = asInt(row.estimated_minutes)

  return {
    title: cleanName(row.title) || 'Section',
    body: trainingSectionBody(row.content_json).body,
    is_required: row.required !== false,
    estimated_minutes: minutes && minutes > 0 ? minutes : null,
    created_at: isoOf(row.created_at)
  }
}

/**
 * A 1.0 question, or why 2.0 can't have it. 2.0 shows up to 6 answers: with more, the correct one and the first others
 * stay. `kept` is each 2.0 answer's position in 1.0's list, for reading 1.0's attempts.
 */
export const mapTrainingQuestion = (row: Row) => {
  const all = (Array.isArray(row.choices) ? row.choices : []).map(choice => text(record(choice) ? firstText(record(choice) as Row, ['text', 'label', 'value']) : choice))
  const correct = Number(row.correct_index)
  const stem = text(row.stem)

  if (!stem) return { error: 'it has no question text' }
  if (!Number.isInteger(correct) || !all[correct]) return { error: 'its correct answer is not one of its choices' }
  const filled = all.map((_, index) => index).filter(index => all[index])

  if (filled.length < 2) return { error: 'it has fewer than 2 answers' }
  const others = filled.filter(index => index !== correct).slice(0, 5)
  const kept = [correct, ...others].sort((a, b) => a - b)
  const page = text(row.page_ref)

  return {
    question: {
      stem,
      choices: kept.map(index => all[index]),
      correct_index: kept.indexOf(correct),
      explanation: [text(row.explanation), page ? `Reference: ${page}` : ''].filter(Boolean).join('\n\n') || null,
      is_active: isPublished(row) && !row.archived_at,
      created_at: isoOf(row.created_at)
    },
    kept,
    dropped: filled.length - kept.length
  }
}

/**
 * The 2.0 versions of a 1.0 course. Learners in 1.0 get the newest published version, of a published course. That one is
 * published in 2.0, a newer draft is the draft, and the rest are retired. With no version at all (1.0's course builder
 * makes none), version 1 holds the questions and material. Only the published and draft versions (`current`) get those.
 */
export const planTrainingVersions = (course: Row, versions: Row[], ready: boolean) => {
  const open = ['', 'ACTIVE', 'PUBLISHED'].includes(text(course.status).toUpperCase())
  const sorted = versions.filter(row => !row.archived_at).sort((a, b) => Number(a.version_number) - Number(b.version_number))
  const published = open ? [...sorted].reverse().find(isPublished) : null
  const newest = sorted[sorted.length - 1]
  const draft = newest && newest !== published && (!published || !isPublished(newest)) ? newest : null
  const plan = sorted.map(row => ({ row: row as Row | null, number: Number(row.version_number), status: row === published ? 'published' : row === draft ? 'draft' : 'retired' }))

  // 1.0 needed no version to run a quiz: with only drafts, learners of an open course still had its questions.
  if (open && !published && ready) {
    if (draft) plan[plan.length - 1].status = 'published'
    else plan.push({ row: null, number: 1, status: 'published' })
  } else if (!plan.length) plan.push({ row: null, number: 1, status: 'draft' })

  return plan.map(item => ({ ...item, current: item.status !== 'retired' }))
}

/** A 1.0 assignee's place in an assignment, as a 2.0 assignment's status. */
/** 1.0's kiosk and assignment QR tokens are kept as a sha256, the way 2.0 keeps its kiosk links'. */
export const kioskTokenHash = (value: unknown) => (/^[0-9a-f]{64}$/.test(text(value)) ? text(value) : null)

/**
 * A 1.0 quiz attempt as a 2.0 attempt (the assignment, version and number are the caller's). `completion` is the graded
 * completion of the attempt, whose score 1.0 recorded; `passing` the assignment's mark. `question(id)` gives the copied
 * question and which of 1.0's answers it kept: a question 2.0 doesn't have is left out, and the score stays 1.0's. An
 * attempt nobody finished is abandoned, because 2.0 can't take it up halfway; the learner starts a new one.
 */
export const mapTrainingAttempt = (row: Row, completion: Row | null, passing: unknown, question: (id: string) => { id: string; kept: number[] } | null) => {
  const finished = text(row.status).toUpperCase() === 'COMPLETED'
  const given = (Array.isArray(row.answers) ? row.answers : []).map(record).filter(Boolean) as Row[]
  const asked = (Array.isArray(row.question_ids) ? row.question_ids : []).map(String)
  const copied = asked.map(id => ({ id, target: question(id) })).filter(item => item.target)
  const total = Math.max(asInt(row.score_total) || 0, given.length)
  const correct = asInt(row.score_correct) || 0
  const percent = percentOf(completion?.score_percent).value ?? Math.min(100, Math.round((correct / Math.max(total, 1)) * 100))
  const mark = Math.min(100, Math.max(1, asInt(completion?.passing_percent ?? passing) || 70))

  return {
    attempt: {
      channel: text(row.employee_number) && !row.user_id ? 'kiosk' : 'online',
      status: finished ? 'submitted' : 'abandoned',
      score_correct: finished && total ? correct : null,
      score_total: finished && total ? total : null,
      score_percent: finished ? percent : null,
      passing_percent: mark,
      passed: finished ? (completion ? trainingResult(completion.result, percent >= mark ? 'passed' : 'failed') === 'passed' : percent >= mark) : null,
      started_at: isoOf(row.started_at || row.created_at),
      submitted_at: finished ? isoOf(row.completed_at || row.updated_at || row.started_at) : null
    },
    questionIds: copied.map(item => item.target?.id as string),
    answers: finished
      ? copied.map(item => {
          const chosen = given.find(answer => String(answer.questionId) === item.id)
          const index = chosen ? (item.target?.kept.indexOf(Number(chosen.selectedIndex)) ?? -1) : -1

          return index < 0 ? null : index
        })
      : null,
    missing: asked.length - copied.length
  }
}

export const assignmentStatus = (assignee: Row, assignment: Row) => {
  const word = text(assignee.status).toUpperCase().replace(/[\s-]+/g, '_')

  if (/^(COMPLET|PASS)/.test(word) || assignee.completed_at) return 'completed'
  if (assignment.archived_at || /^(ARCHIV|CANCEL|REMOVED)/.test(word) || /^(ARCHIV|CANCEL)/.test(text(assignment.status).toUpperCase())) return 'canceled'
  if (/^(IN_PROGRESS|STARTED|FAIL)/.test(word)) return 'in_progress'

  return 'assigned'
}

/** A 1.0 assignee row as a 2.0 assignment (the course and person are resolved by the caller). */
export const mapTrainingAssignment = (assignee: Row, assignment: Row, timeZone: string) => {
  const status = assignmentStatus(assignee, assignment)
  const canceledAt = status === 'canceled' ? isoOf(assignment.archived_at || assignee.updated_at || assignment.updated_at) : null

  return {
    status,
    assigned_at: isoOf(assignee.created_at || assignment.created_at),
    due_date: localDate(assignment.due_at, timeZone),
    notes: [`Assigned in Forge 1.0: ${cleanName(assignment.title) || 'training'}.`, text(assignment.description)].filter(Boolean).join('\n\n').slice(0, 2000),
    canceled_at: canceledAt,
    cancel_reason: canceledAt ? 'Archived in Forge 1.0 before the move to 2.0.' : null,
    created_at: isoOf(assignee.created_at || assignment.created_at),
    updated_at: isoOf(assignee.updated_at || assignee.created_at)
  }
}

/** A graded 1.0 completion (industrial_training_completions) as a 2.0 completion. */
export const mapTrainingCompletion = (row: Row) => {
  const score = percentOf(row.score_percent)
  const completedAt = isoOf(row.completed_at || row.created_at) as string

  return {
    completed_at: completedAt,
    score: score.value,
    result: trainingResult(row.result, score.value !== null && row.passing_percent != null ? (score.value >= Number(row.passing_percent) ? 'passed' : 'failed') : 'completed'),
    notes: [row.attempt_number ? `Attempt ${row.attempt_number} in 1.0` : '', row.passing_percent != null ? `passing mark ${row.passing_percent}%` : ''].filter(Boolean).join(', ').replace(/^./, c => c.toUpperCase()) || null,
    source: 'online',
    approval_status: 'approved',
    approved_at: completedAt,
    created_at: isoOf(row.created_at || row.completed_at)
  }
}

/**
 * 1.0 wrote a passed course twice: a graded completion, and a training record of the same attempt
 * (industrial-training-assignments.service.ts). Pairs them by what 1.0 stored on both, never by name or date: the quiz
 * attempt, else (a paper quiz, or an attempt 1.0 has deleted) the assignment, employee number and attempt number.
 * `keep` is the row 2.0 shows: the graded completion, except for a paper quiz, whose completion is dated when its
 * scores were typed in; its record has the day it was taken.
 */
export const pairTrainingRows = (completions: Row[], records: Row[]) => {
  const byAttempt = new Map<string, Row>()
  const byAssignment = new Map<string, Row>()
  const paired = new Set<string>()
  const pairs: { completionId: string; recordId: string; keep: 'completion' | 'record' }[] = []
  const place = (assignmentId: unknown, employeeNumber: unknown, attempt: unknown) => {
    const number = employeeNumberKey(employeeNumber)

    return text(assignmentId) && number ? `${text(assignmentId)}|${number}|${asInt(attempt) || 1}` : ''
  }

  for (const row of completions) {
    if (trainingResult(row.result) !== 'passed') continue
    const key = place(row.assignment_id, row.employee_number, row.attempt_number)

    if (row.attempt_id) byAttempt.set(String(row.attempt_id), row)
    else if (key && !byAssignment.has(key)) byAssignment.set(key, row)
  }

  for (const row of records) {
    const collection = text(row.source_collection)
    const paper = collection === 'industrial_training_paper_quiz'

    if (row.archived_at || text(row.status).toUpperCase() === 'ARCHIVED') continue
    if (!paper && collection !== 'industrial_training_assignments') continue
    const payload = unwrapPayload(row.source_payload)
    const completion =
      (!paper && byAttempt.get(text(payload.attemptId) || text(row.source_document_id))) || byAssignment.get(place(payload.assignmentId, payload.employeeNumber, payload.attemptNumber))

    if (!completion || paired.has(String(completion.id))) continue
    paired.add(String(completion.id))
    pairs.push({ completionId: String(completion.id), recordId: String(row.id), keep: paper ? 'record' : 'completion' })
  }

  return pairs
}

// ---------------------------------------------------------------------------
// Scan (1.0's QR links: qr_links, their scan log and audit events)
// ---------------------------------------------------------------------------
//
// Read as 1.0's scan page reads them: legacy/forge-platform/apps/platform-api/src/modules/industrial/
// industrial-public-qr.service.ts (targets, access), qr-action-config.ts (the action menu) and qr-token.ts (statuses,
// access modes). 2.0's side is port slice 10 (apps/web/src/lib/forgeScanRules.ts).

/** Where a 1.0 QR's target goes in 2.0: the 1.0 table it names, the 2.0 table it was copied to, and the 2.0 target type. */
export type ScanPlacement = { type: 'location' | 'asset' | 'vehicle' | 'form'; sourceTable: string; targetTable: string; waitsFor: string | null }

// A LOTO procedure's QR becomes a QR on the procedure's equipment (2.0 opens LOTO from its equipment's scan menu): the
// copy resolves the copied procedure to its asset.

const SCAN_PLACEMENTS: Record<string, ScanPlacement> = {
  LOCATION: { type: 'location', sourceTable: 'industrial_sites', targetTable: 'locations', waitsFor: null },
  SITE: { type: 'location', sourceTable: 'industrial_sites', targetTable: 'locations', waitsFor: null },
  EQUIPMENT: { type: 'asset', sourceTable: 'industrial_equipment', targetTable: 'forge_assets', waitsFor: 'equipment' },
  MACHINE: { type: 'asset', sourceTable: 'industrial_equipment', targetTable: 'forge_assets', waitsFor: 'equipment' },
  TOOL: { type: 'asset', sourceTable: 'industrial_equipment', targetTable: 'forge_assets', waitsFor: 'equipment' },
  VEHICLE: { type: 'vehicle', sourceTable: 'industrial_fleet_vehicles', targetTable: 'forge_fleet_vehicles', waitsFor: 'fleet vehicles' },
  FORM: { type: 'form', sourceTable: 'industrial_form_definitions', targetTable: 'forge_form_templates', waitsFor: 'forms' },
  FORM_DEFINITION: { type: 'form', sourceTable: 'industrial_form_definitions', targetTable: 'forge_form_templates', waitsFor: 'forms' },
  LOTO_PROCEDURE: { type: 'asset', sourceTable: 'industrial_loto_procedures', targetTable: 'forge_loto_procedures', waitsFor: 'LOTO procedure' }
}

/** Why 2.0 has no place for a QR pointing at this (1.0 target types with no 2.0 QR target). */
const SCAN_NO_PLACE: Record<string, string> = {
  SUPPLY_ITEM: "2.0's supply QR codes are request stations, not items, kits, units or rooms",
  SAFETY_SUPPLY: "2.0's supply QR codes are request stations, not items, kits, units or rooms",
  SUPPLY_KIT: "2.0's supply QR codes are request stations, not items, kits, units or rooms",
  SUPPLY_SERIAL: "2.0's supply QR codes are request stations, not items, kits, units or rooms",
  SUPPLY_LOCATION: "2.0's supply QR codes are request stations, not items, kits, units or rooms",
  TRAINING: '2.0 has no QR code for a training assignment'
}

/** 1.0's emergency text alert sign-up sticker (EMERGENCY_SMS_SIGNUP_QR_TARGET): 2.0's 'sms_signup' QR, on the company. */
export const SMS_SIGNUP_TARGET = 'EMERGENCY_SMS_SIGNUP'

export const scanTargetKey = (value: unknown) => text(value).toUpperCase().replace(/[\s-]+/g, '_')

/** The 2.0 placement of a 1.0 QR target type, or why there is none. */
export const scanPlacement = (targetType: unknown, targetId: unknown): { placement: ScanPlacement } | { reason: string } => {
  const key = scanTargetKey(targetType)

  if (!key || !text(targetId)) return { reason: 'it points at nothing in 1.0' }
  if (SCAN_PLACEMENTS[key]) return { placement: SCAN_PLACEMENTS[key] }

  return { reason: SCAN_NO_PLACE[key] || `2.0 has no QR code for a ${key.toLowerCase().replace(/_/g, ' ')}` }
}

/** 1.0 access mode → 2.0's. 1.0's public modes let anyone report an issue; signing in with an employee number becomes 2.0's employee_number. */
export const scanAccessMode = (raw: unknown) => {
  const mode = scanTargetKey(raw)

  if (['PUBLIC_ACTION', 'PUBLIC_LIMITED', 'PUBLIC_READ', 'PUBLIC_FORM_ONLY'].includes(mode)) return 'public_report'
  if (mode === 'EMPLOYEE_NUMBER' || mode === 'AUTHENTICATED_RECORD') return 'employee_number'

  return 'signed_in'
}

/**
 * 2.0 status of a 1.0 QR, or null for one deleted (archived) in 1.0. Lost, damaged and replaced stickers no longer
 * scan in 1.0, so they're disabled.
 */
export const scanStatus = (row: Row) => {
  if (row.archived_at) return null
  const status = scanTargetKey(row.status)

  if (status === 'ARCHIVED') return 'archived'

  return ['', 'ACTIVE'].includes(status) ? 'active' : 'disabled'
}

/** Whether a 1.0 QR can be scanned today (active, with a token, so a sticker may be out there). */
export const isLiveScanQr = (row: Row) => scanStatus(row) === 'active' && Boolean(text(row.token_hash))

const SCAN_FLAG_ALIASES: Record<string, string[]> = {
  reportIssue: ['reportIssue', 'report_issue', 'allowIssueReporting'],
  history: ['equipmentHistory', 'equipment_history', 'allowHistoryAccess'],
  markOutOfService: ['markOutOfService', 'mark_out_of_service'],
  returnToService: ['returnToService', 'return_to_service'],
  lotoView: ['viewLoto', 'view_loto', 'loto', 'allowLoto']
}

const SCAN_FORM_IDS = ['formDefinitionId', 'form_definition_id', 'formId']
const SCAN_FORM_ONLY = ['formOnly', 'form_only', 'openFormDirectly']
const SCAN_VIEW_FORMS = ['viewForms', 'view_forms', 'allowForms']

const SCAN_LINKED_IDS: Array<[string[], string]> = [
  [['lotoProcedureId', 'loto_procedure_id', 'lotoId'], 'a LOTO procedure'],
  [['jsaId', 'jsa_id'], 'a JSA'],
  [['documentId', 'document_id'], 'a document'],
  [['trainingAssignmentId', 'training_assignment_id', 'requiredTrainingId'], 'a training assignment'],
  [['chemicalSafetyId', 'chemical_safety_id', 'sdsId'], 'a safety data sheet']
]

/**
 * A 1.0 action_config as 2.0's (forgeScanRules QrActionConfig). In 1.0 a switch that isn't set is on, as in 2.0.
 * 1.0's inspection checklists and the records a QR linked to aren't copied, so those come back as notes.
 */
export const mapScanConfig = (raw: unknown, options: { employeeReturnToService?: boolean; lotoCopied?: boolean; formCopied?: boolean } = {}) => {
  const config = record(raw) || {}
  const flag = (aliases: string[]) => {
    for (const alias of aliases) {
      const value = asBool(config[alias])

      if (value !== null) return value
    }

    return true
  }
  const notes: string[] = []
  const templates = record(config.inspectionTemplates) || record(config.inspection_templates) || record(config.templates) || {}
  const checklists = ['DAILY', 'WEEKLY', 'MONTHLY'].filter(freq => text(templates[freq] ?? templates[freq.toLowerCase()]) && flag([`${freq.toLowerCase()}Inspection`, `${freq.toLowerCase()}_inspection`]))

  if (checklists.length) notes.push(`Its ${checklists.map(freq => freq.toLowerCase()).join(', ')} inspection checklist${checklists.length > 1 ? 's' : ''} in 1.0 ${checklists.length > 1 ? "aren't" : "isn't"} copied (1.0's inspection templates aren't): choose a 2.0 checklist on the QR code.`)

  for (const [aliases, what] of SCAN_LINKED_IDS) {
    // A LOTO procedure copied onto the QR's own equipment opens from its menu (View LOTO).
    if (what === 'a LOTO procedure' && options.lotoCopied) continue
    if (aliases.some(alias => text(config[alias]))) notes.push(`It linked to ${what} in 1.0, which 2.0's scan menu doesn't carry.`)
  }

  // The form is on the menu of the sticker that's for it; a sticker for something else doesn't carry it.
  if (scanFormId(raw) && !options.formCopied) notes.push("It linked to a form in 1.0, which 2.0's scan menu doesn't carry.")

  const returnToService = flag(SCAN_FLAG_ALIASES.returnToService)

  return {
    config: {
      reportIssue: flag(SCAN_FLAG_ALIASES.reportIssue),
      inspectionTemplates: {},
      markOutOfService: flag(SCAN_FLAG_ALIASES.markOutOfService),
      returnToService,
      employeeReturnToService: Boolean(options.employeeReturnToService) && returnToService,
      // 1.0 took equipment out of service on any failed item.
      outOfServiceOnFailedInspection: true,
      history: flag(SCAN_FLAG_ALIASES.history),
      lotoView: flag(SCAN_FLAG_ALIASES.lotoView),
      formTemplateIds: [],
      // 1.0's "open the form directly": only the form, straight after the employee number.
      ...(options.formCopied ? { formOnly: SCAN_FORM_ONLY.some(alias => asBool(config[alias]) === true) } : {})
    },
    notes
  }
}

/** The LOTO procedure a 1.0 QR's settings link to (1.0 sets it on a LOTO procedure's QR), or ''. */
export const scanLotoProcedureId = (raw: unknown) => {
  const config = record(raw) || {}

  return SCAN_LINKED_IDS[0][0].map(alias => text(config[alias])).find(Boolean) || ''
}

/** The form a 1.0 QR's settings link to ("Fill out form", unless that is turned off), or ''. */
export const scanFormId = (raw: unknown) => {
  const config = record(raw) || {}

  if (SCAN_VIEW_FORMS.map(alias => asBool(config[alias])).find(value => value !== null) === false) return ''

  return SCAN_FORM_IDS.map(alias => text(config[alias])).find(Boolean) || ''
}

/**
 * What a 1.0 QR points at, as 1.0's scan page reads it: its target, else (a sticker kept without a target) the form its
 * settings name (scan-actions.ts open_form; industrial-public-qr.service.ts linkedFormId), else the LOTO procedure they
 * name, which 1.0's menu and LOTO page open (scan-actions.ts addLinkedSafetyActions,
 * industrial-public-qr.service.ts getPublicLotoProcedure).
 */
export const scanEffectiveTarget = (row: Row): { type: string; id: string } => {
  const type = scanTargetKey(row.target_type)
  const id = text(row.target_id)

  if (id) return { type, id }

  const loto = scanLotoProcedureId(row.action_config)
  const form = scanFormId(row.action_config)

  if (form && (!loto || type === 'FORM')) return { type: 'FORM', id: form }

  return loto ? { type: 'LOTO_PROCEDURE', id: loto } : { type, id: '' }
}

// ---------------------------------------------------------------------------
// Automatic EHS Director signature (1.0's autoEhsSignature form setting) and saved signatures
// ---------------------------------------------------------------------------

/** A 1.0 form's autoEhsSignature setting (in its source payload), or null. As 1.0's autoEhsSignatureSetting. */
export const autoEhsSignature = (sourcePayload: unknown): { userId: string; enabledAt: string; includeSupervisor: boolean } | null => {
  const raw = unwrapPayload(sourcePayload).autoEhsSignature

  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null

  const setting = raw as Row
  const userId = text(setting.userId)
  const enabledAt = text(setting.enabledAt)

  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(userId) && enabledAt ? { userId, enabledAt, includeSupervisor: setting.includeSupervisor === true } : null
}

export const SAVED_SIGNATURE_MAX = 300_000

/**
 * A 1.0 person's saved signature (signature_url, else signatureUrl in their payload, as 1.0 reads it), when 2.0 can
 * keep it: a PNG or JPEG data URL of at most 300,000 characters. Otherwise why not (null when they have none).
 */
export const savedSignatureImage = (person: Row): { image: string } | { reason: string } | null => {
  const value = text(person.signature_url) || text(unwrapPayload(person.source_payload).signatureUrl)

  if (!value) return null
  if (!/^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+$/.test(value)) return { reason: "their 1.0 saved signature isn't a PNG or JPEG image kept in the record" }
  if (value.length > SAVED_SIGNATURE_MAX) return { reason: 'their 1.0 saved signature is larger than 2.0 keeps' }

  return { image: value }
}

/** 1.0's QR target for a safety supply request station (industrial-supply-request-qr.service.ts). */
export const SUPPLY_STATION_TARGET = 'SUPPLY_REQUEST_STATION'

// ---------------------------------------------------------------------------
// Emergency text consents (1.0 industrial_personnel_sms_consents and the person's sms_authorized_at / sms_opted_out_at)
// ---------------------------------------------------------------------------

/** E.164, 10-digit numbers taken as US numbers: the same as 2.0's forge_sms_e164. Null when it isn't a phone number. */
export const smsE164 = (value: unknown): string | null => {
  const raw = text(value)
  const digits = raw.replace(/[^0-9]/g, '')
  const phone = raw.startsWith('+') ? '+' + digits : digits.length === 10 ? '+1' + digits : digits.length === 11 && digits.startsWith('1') ? '+' + digits : ''

  return /^\+[1-9][0-9]{9,14}$/.test(phone) ? phone : null
}

/** A 2.0 consent row, as forge_sms_consents keeps it (only what the plan needs to compare). */
export type SmsConsent2x = { action: 'authorized' | 'revoked'; method: string; phone: string; created_at: string }

export type SmsConsentCopy = {
  /** industrial_personnel_sms_consents (a 1.0 record), or industrial_personnel_sms_state (the person's 1.0 state). */
  sourceTable: 'industrial_personnel_sms_consents' | 'industrial_personnel_sms_state'
  sourceId: string
  consent: SmsConsent2x & { consent_text: string | null; consent_version: string | null; signature_name: string | null; evidence_note: string; actor_user_id: string | null }
}

const SMS_1X_METHODS: Record<string, string> = { QR_SELF_SERVICE: 'signed on the sign-up QR code', ADMIN: 'recorded by an administrator' }
const later = (a: string, b: string) => Date.parse(a) > Date.parse(b)

/**
 * What to add to 2.0 for one person's emergency text consent, so 2.0 texts them exactly when 1.0 does: 1.0's signed
 * records (`rows`, the ones not copied yet, oldest first), then, when 1.0's state differs from where that leaves 2.0,
 * one more row for it. 1.0 texts a person whose sms_authorized_at is set and sms_opted_out_at isn't, at the number on
 * their record; some were authorized before 1.0 kept signed records. `existing` is the person's 2.0 rows, oldest
 * first. A consent signed or revoked in 2.0 itself is newer than 1.0's: nothing older from 1.0 goes over it.
 * Copied rows are method 'forge_1x', and keep 1.0's wording, version and signature when 1.0 has them.
 */
export const planSmsConsents = (person: Row, rows: Row[], existing: SmsConsent2x[]): { copies: SmsConsentCopy[]; notes: string[] } => {
  const copies: SmsConsentCopy[] = []
  const notes: string[] = []
  const own = existing.filter(row => row.method !== 'forge_1x').map(row => row.created_at)
  const ownLatest = own.length ? own.reduce((a, b) => (later(b, a) ? b : a)) : null
  let latest: SmsConsent2x | null = existing.length ? existing[existing.length - 1] : null

  for (const row of [...rows].sort((a, b) => Date.parse(text(a.created_at)) - Date.parse(text(b.created_at)))) {
    const action = text(row.action).toUpperCase() === 'REVOKED' ? 'revoked' : text(row.action).toUpperCase() === 'AUTHORIZED' ? 'authorized' : null
    const at = text(row.created_at)

    if (ownLatest && !later(at, ownLatest)) {
      notes.push(`A 1.0 text consent record of ${at.slice(0, 10)} is older than one made in 2.0; not copied.`)
      continue
    }

    if (!action) {
      notes.push(`A 1.0 text consent record has action "${text(row.action)}"; not copied.`)
      continue
    }

    const phone = smsE164(row.phone_number) || (action === 'revoked' && latest ? latest.phone : null)

    if (!phone) {
      notes.push(`A 1.0 text consent record of ${at.slice(0, 10)} has no valid mobile number; not copied.`)
      continue
    }

    const how = SMS_1X_METHODS[text(row.method).toUpperCase()] || text(row.method).toLowerCase() || 'recorded'
    const consent = {
      action,
      method: 'forge_1x',
      phone,
      consent_text: text(row.consent_text) || null,
      consent_version: text(row.consent_version) || null,
      signature_name: text(row.signature_name).slice(0, 200) || null,
      evidence_note: `Copied from Forge 1.0, where it was ${how}.`,
      actor_user_id: text(row.actor_user_id) || null,
      created_at: at
    } as const

    copies.push({ sourceTable: 'industrial_personnel_sms_consents', sourceId: text(row.id), consent })
    latest = consent
  }

  const authorizedAt = text(person.sms_authorized_at)
  const optedOutAt = text(person.sms_opted_out_at)
  const stateAt = optedOutAt || authorizedAt || text(person.updated_at) || text(person.created_at)

  // Signed or revoked in 2.0 since 1.0's last change: 2.0 decides.
  if (ownLatest && (!stateAt || !later(stateAt, ownLatest))) return { copies, notes }

  const state = (action: 'authorized' | 'revoked', phone: string, at: string, note: string): SmsConsentCopy => ({
    sourceTable: 'industrial_personnel_sms_state',
    sourceId: [text(person.id), action, phone, at].join('|'),
    consent: { action, method: 'forge_1x', phone, consent_text: null, consent_version: null, signature_name: null, evidence_note: note, actor_user_id: null, created_at: at }
  })

  if (authorizedAt && !optedOutAt) {
    const phone = smsE164(person.phone)

    if (!phone) notes.push("1.0 sends them emergency texts, but the number on their record isn't a valid mobile number: not signed up in 2.0.")
    else if (!(latest?.action === 'authorized' && latest.phone === phone)) {
      copies.push(
        state(
          'authorized',
          phone,
          authorizedAt,
          latest?.action === 'authorized'
            ? `Copied from Forge 1.0: signed up there on ${authorizedAt.slice(0, 10)}, and 1.0 texts the number now on their record.`
            : `Copied from Forge 1.0: signed up there on ${authorizedAt.slice(0, 10)}, before 1.0 kept signed records.`
        )
      )
    }
  } else if (latest?.action === 'authorized') {
    copies.push(state('revoked', latest.phone, stateAt, optedOutAt ? `Copied from Forge 1.0: opted out there on ${optedOutAt.slice(0, 10)}.` : 'Copied from Forge 1.0, where they are not signed up for texts.'))
  }

  return { copies, notes }
}

const STATION_CATALOG: Record<string, string> = { ALL_SITE: 'requestable', CATEGORIES: 'categories', ITEMS: 'items', LOCATION_ONLY: 'in_stock' }
const STATION_STOCK: Record<string, string> = { HIDDEN: 'hidden', AVAILABILITY: 'availability', EXACT: 'exact' }

/**
 * A 1.0 supply request station (a qr_links row; its settings are action_config.supplyRequestStation, read with 1.0's
 * defaults as parseStationConfig does) as 2.0's forge_supply_stations fields, the QR's access mode, the 1.0 ids still to
 * map (categories, items, people) and notes. 1.0 lets anyone request when the station allows anonymous requests or
 * doesn't require an employee ID: 2.0's public_report. Otherwise the requester gives an employee number (employee_number).
 */
export const mapSupplyStation = (row: Row) => {
  const config = record(row.action_config) || {}
  const station = record(config.supplyRequestStation) || config
  const flag = (key: string, fallback: boolean) => {
    const value = asBool(station[key])

    return value === null ? fallback : value
  }
  const ids = (key: string) => (Array.isArray(station[key]) ? (station[key] as unknown[]).map(text).filter(Boolean) : [])
  const catalog = text(station.catalogMode).toUpperCase()
  const stock = text(station.inventoryVisibility).toUpperCase()
  const allowAnonymous = flag('allowAnonymous', false)
  const requireEmployeeId = flag('requireEmployeeId', true)
  const notes: string[] = []

  if (flag('allowAttachments', false)) notes.push("it took photos with a request in 1.0; 2.0's request stations take none.")
  if (catalog && !STATION_CATALOG[catalog]) notes.push(`its 1.0 catalog setting "${text(station.catalogMode)}" isn't one of 2.0's; it offers every requestable item.`)

  const primary = text(station.primaryRecipientUserId)

  return {
    station: {
      name: cleanName(row.label) || text(row.display_code) || 'Supply request station',
      description: text(row.description) || null,
      work_area: text(station.workArea) || null,
      allow_contractors: flag('allowContractors', false),
      allow_custom_items: flag('allowCustomItems', false),
      allow_urgent: flag('allowUrgent', true),
      allow_notes: flag('allowNotes', true),
      catalog_mode: STATION_CATALOG[catalog] || 'requestable',
      stock_display: STATION_STOCK[stock] || 'availability',
      allow_out_of_stock: flag('allowOutOfStockRequests', true)
    },
    accessMode: allowAnonymous || !requireEmployeeId ? 'public_report' : 'employee_number',
    categoryIds: ids('categoryIds'),
    itemIds: ids('itemIds'),
    notifyUserIds: [...new Set([...(primary ? [primary] : []), ...ids('notifyUserIds')])],
    notes
  }
}

/** The QR number: 1.0's display code (printed on the sticker) when it can be one, else null for 2.0 to number it. */
export const scanQrNumber = (displayCode: unknown) => {
  const code = text(displayCode)

  return /^[A-Za-z0-9][A-Za-z0-9_.-]{0,39}$/.test(code) ? code.toUpperCase() : null
}

/** What a 1.0 QR's settings are: compared by verify (a scan in 1.0 moves the QR's updated_at, a settings change is what matters). */
export const scanQrSettings = (row: Row) =>
  JSON.stringify([text(row.label), text(row.description), text(row.status), text(row.access_mode), record(row.action_config) || {}, text(row.target_type), text(row.target_id), text(row.token_hash), text(row.display_code), Boolean(row.archived_at)])

const SCAN_ACTIONS: Record<string, string> = {
  CONTEXT: 'open',
  SCAN: 'open',
  OPEN: 'open',
  IDENTIFY: 'identify',
  REPORT_ISSUE: 'report_issue',
  OUT_OF_SERVICE: 'out_of_service',
  RETURN_TO_SERVICE: 'return_to_service',
  HISTORY: 'history',
  VIEW_LOTO: 'view_loto',
  INSPECTION_START: 'inspection_start',
  INSPECTION_STARTED: 'inspection_start',
  INSPECTION_COMPLETE: 'inspection_complete',
  INSPECTION_COMPLETED: 'inspection_complete',
  TRAINING_OPENED: 'open_record',
  SMS_SIGNUP: 'sms_signup'
}

/** A 1.0 scan event (industrial_qr_link_scan_events) as a 2.0 scan-log entry. */
export const mapScanEvent = (row: Row) => {
  const action = scanTargetKey(row.action)
  const result = scanTargetKey(row.result)
  const status = Number(row.response_status) || 0
  const metadata = record(row.metadata) || {}

  return {
    action: SCAN_ACTIONS[action] || (action ? action.toLowerCase().slice(0, 64) : 'open'),
    result: ['DENIED', 'FORBIDDEN', 'UNAUTHORIZED', 'BLOCKED'].includes(result)
      ? 'denied'
      : ['FAILED', 'FAILURE', 'ERROR', 'NOT_FOUND', 'INVALID'].includes(result) || (!result && status >= 400)
        ? 'failed'
        : 'ok',
    correctiveActionId: text(metadata.correctiveActionId) || null,
    metadata: { ...metadata, forge_1x_id: String(row.id), forge_1x_action: text(row.action) || null, ...(row.anonymous ? { anonymous: true } : {}) },
    scanned_at: isoOf(row.scanned_at || row.created_at)
  }
}

/** A 1.0 QR audit event that changed equipment status, as a 2.0 asset status change; null for any other event. */
export const scanStatusChange = (row: Row) => {
  const type = scanTargetKey(row.event_type)
  const details = record(row.details) || {}

  if (type !== 'ASSET_MARKED_OUT_OF_SERVICE' && type !== 'ASSET_RETURNED_TO_SERVICE') return null
  const out = type === 'ASSET_MARKED_OUT_OF_SERVICE'

  return {
    from_status: out ? 'active' : 'out_of_service',
    to_status: out ? 'out_of_service' : 'active',
    reason: out ? text(details.reason).slice(0, 1000) || null : null,
    notes: text(details.notes).slice(0, 2000) || null,
    source: scanTargetKey(details.source) === 'QR_ISSUE' ? 'qr_issue' : 'qr_scan',
    personnelId: text(details.personnelId) || null,
    actor_name: text(details.personnelName) || null,
    changed_at: isoOf(row.event_at || row.created_at)
  }
}

/** Whether a 1.0 corrective action is a QR issue report (createQrIssueCorrectiveAction). */
export const isScanIssue = (row: Row) => scanTargetKey(row.parent_entity_type) === 'QR_ISSUE' || scanTargetKey(unwrapPayload(row.source_payload).source) === 'QR_ISSUE'

/** The QR a 1.0 issue report came from. */
export const scanIssueQrId = (row: Row) => text(unwrapPayload(row.source_payload).qrLinkId) || (scanTargetKey(row.parent_entity_type) === 'QR_ISSUE' ? text(row.parent_entity_id) : '') || null

/** A 1.0 QR issue report (kept as a corrective action) as a 2.0 scan issue report. */
export const mapScanIssue = (row: Row) => {
  const payload = unwrapPayload(row.source_payload)
  const priority = text(row.priority).toLowerCase()
  const title = cleanName(row.title).slice(0, 200) || 'Issue reported from a QR scan'
  const reporter = text(payload.reporterName)

  return {
    title,
    description: (text(row.description) || text(row.finding) || title).slice(0, 5000),
    priority: ['low', 'medium', 'high', 'critical'].includes(priority) ? priority : 'medium',
    category: text(payload.category) || null,
    immediate_hazard: asBool(payload.immediateHazard) === true,
    anonymous: asBool(payload.anonymous) === true || !text(payload.reporterPersonnelId || row.assigned_personnel_id),
    reporter_name: reporter && !['Anonymous scanner', 'QR reporter'].includes(reporter) ? reporter : null,
    reporterPersonnelId: text(payload.reporterPersonnelId || row.assigned_personnel_id) || null,
    created_at: isoOf(row.created_at)
  }
}

// ---------------------------------------------------------------------------
// Equipment (1.0's industrial_equipment → 2.0 assets)
// ---------------------------------------------------------------------------

// Read as 1.0's equipment screen reads them (industrial-domain.service.ts mapEquipmentItem): a thin row, with the rest
// in source_payload, under the Firebase assetRecords keys that scripts/seed-equipment-from-source.mjs normalized.

/** 2.0's asset types (lookup assets.type). Forklifts, cranes and machines also have their own program in 2.0. */
export const ASSET_TYPES = ['equipment', 'forklift', 'crane', 'machine', 'tool', 'ppe', 'safety_device', 'facility_system', 'vehicle_equipment', 'technology', 'other'] as const

/** The 2.0 program an asset of this type is enrolled in separately, by its screen name. */
export const ASSET_PROGRAMS: Record<string, string> = { forklift: 'Forklifts', crane: 'Cranes', machine: 'Machines' }

/** First non-empty value among `keys`, numbers included (Firebase kept some tags as numbers). */
const firstValue = (source: Row, keys: readonly string[]) => {
  for (const key of keys) {
    const value = text(typeof source[key] === 'number' || typeof source[key] === 'string' ? source[key] : '')

    if (value) return value
  }

  return ''
}

/** 1.0's placeholder names for equipment imported without one. */
const placeholderName = (value: unknown) => !text(value) || /^imported-/i.test(text(value))

/** A 1.0 equipment row as 1.0's screen shows it. */
export const readEquipment = (row: Row) => {
  const payload = unwrapPayload(row.source_payload)

  return {
    payload,
    name: cleanName(placeholderName(row.name) ? firstValue(payload, ['equipmentName', 'name', 'title', 'label', 'displayName']) || row.name : row.name),
    tag: firstValue(row, ['equipment_number']) || firstValue(payload, ['assetTag', 'equipmentNumber', 'equipment_number']),
    type: cleanName(firstValue(row, ['equipment_type']) || firstValue(payload, ['equipmentType', 'category', 'type', 'equipment_type'])),
    manufacturer: firstValue(payload, ['manufacturer', 'make']) || null,
    model: firstValue(payload, ['model']) || null,
    serialNumber: firstValue(payload, ['serialNumber', 'serial_number', 'serial']) || null,
    area: firstValue(payload, ['areaName', 'locationDetail', 'location_detail']),
    siteName: firstValue(payload, ['siteName', 'locationName', 'site', 'location']),
    divisionName: firstValue(payload, ['divisionName', 'division']),
    notes: firstValue(payload, ['notes', 'description']),
    condition: firstValue(payload, ['condition']),
    outOfService: payload.outOfService === true || payload.out_of_service === true,
    outOfServiceReason: firstValue(payload, ['outOfServiceReason', 'out_of_service_reason']) || null
  }
}

const EQUIPMENT_STATUS: Record<string, string> = {
  ACTIVE: 'active',
  IN_SERVICE: 'active',
  AVAILABLE: 'active',
  OPERATIONAL: 'active',
  OK: 'active',
  OUT_OF_SERVICE: 'out_of_service',
  OOS: 'out_of_service',
  DOWN: 'out_of_service',
  TAGGED_OUT: 'out_of_service',
  LOCKED_OUT: 'out_of_service',
  MAINTENANCE: 'maintenance',
  IN_MAINTENANCE: 'maintenance',
  UNDER_MAINTENANCE: 'maintenance',
  REPAIR: 'maintenance',
  IN_REPAIR: 'maintenance',
  UNDER_REPAIR: 'maintenance',
  RESERVED: 'reserved',
  RETIRED: 'retired',
  DECOMMISSIONED: 'retired',
  DISPOSED: 'retired',
  SCRAPPED: 'retired',
  SOLD: 'retired',
  INACTIVE: 'retired'
}

/**
 * 2.0's status for 1.0 equipment, or null when it was deleted (archived: 1.0 shows it nowhere). Out of service from a
 * scan (1.0 kept the flag in the payload too) wins over the column.
 */
export const equipmentStatus = (row: Row): { status: string; note: string | null } | null => {
  const raw = text(row.status).toUpperCase().replace(/[\s-]+/g, '_')

  if (row.archived_at || raw === 'ARCHIVED' || raw === 'DELETED') return null
  if (readEquipment(row).outOfService) return { status: 'out_of_service', note: null }
  if (!raw) return { status: 'active', note: null }
  if (EQUIPMENT_STATUS[raw]) return { status: EQUIPMENT_STATUS[raw], note: null }

  return { status: 'active', note: `Its 1.0 status "${text(row.status)}" isn't one of 2.0's; copied as active.` }
}

const CONDITIONS: Array<[RegExp, string]> = [
  [/^(excellent|new|like new)$/i, 'excellent'],
  [/^(good|ok|okay|serviceable)$/i, 'good'],
  [/^(fair|worn|average)$/i, 'fair'],
  [/^(poor|needs? repair|damaged)$/i, 'poor'],
  [/^(unserviceable|broken|unusable|out of service|failed)$/i, 'unserviceable']
]

/** 2.0's condition for 1.0's (free text in the payload): good when there's none or 2.0 has no match. */
export const equipmentCondition = (raw: unknown): { condition: string; note: string | null } => {
  const value = cleanName(raw)

  if (!value) return { condition: 'good', note: null }
  const found = CONDITIONS.find(([pattern]) => pattern.test(value))

  return found ? { condition: found[1], note: null } : { condition: 'good', note: `Its 1.0 condition "${value}" isn't one of 2.0's; copied as good.` }
}

const TYPE_HINTS: Array<[RegExp, string]> = [
  [/fork ?lift|lift truck|reach truck|order picker|pallet (jack|truck)|telehandler/i, 'forklift'],
  [/crane|hoist/i, 'crane'],
  [/\b(ppe|harness|lanyard|respirator|scba|gloves?|helmet|hard hat)\b/i, 'ppe'],
  [/extinguisher|eye ?wash|safety shower|aed|defibrillator|gas (monitor|detector)|smoke detector|fire alarm|first aid/i, 'safety_device'],
  [/hvac|boiler|compressor|generator|sprinkler|chiller|air handler/i, 'facility_system'],
  [/computer|laptop|tablet|phone|printer|radio|camera|scanner/i, 'technology'],
  [/\b(tool|drill|saw|grinder|wrench|torch|welder)s?\b/i, 'tool'],
  [/machine|conveyor|press|lathe|mixer|packer|bagger|auger|elevator|dryer|mill|sewer|sealer/i, 'machine'],
  [/trailer|vehicle|truck|cart|atv|utv/i, 'vehicle_equipment']
]

/** A draft 2.0 type for a 1.0 equipment type (free text), for the mapping file the company reviews. */
export const suggestAssetType = (raw: unknown) => {
  const value = cleanName(raw)

  return TYPE_HINTS.find(([pattern]) => pattern.test(value))?.[1] || 'equipment'
}

/** The 2.0 type the mapping file gives a 1.0 type (matched by name, any case); equipment when it gives none. */
export const assetTypeFor = (types: Record<string, string> | undefined, raw: unknown) => {
  const key = nameKey(raw)
  const found = key ? Object.entries(types || {}).find(([name]) => nameKey(name) === key)?.[1] : null

  return found && (ASSET_TYPES as readonly string[]).includes(found) ? found : 'equipment'
}

/** An asset tag 2.0 can keep as the asset number: printable, at most 40 characters. */
export const assetNumberOf = (tag: unknown) => {
  const value = text(tag).replace(/\s+/g, ' ')

  return value && value.length <= 40 && !/[\u0000-\u001f]/.test(value) ? value : null
}

// ---------------------------------------------------------------------------
// LOTO procedures (industrial_loto_procedures, with their energy sources, isolation points and steps)
// ---------------------------------------------------------------------------
//
// Read as 1.0 reads them (legacy/forge-platform/apps/platform-api/src/modules/industrial/industrial-domain.service.ts
// getLotoDetail, normalizeLotoProcedureDisplay, deriveLotoProcedureChildrenFromPayload, createLoto and
// transitionLotoProcedure; apps/industrial-web/src/lib/loto.ts for the editor's payload). The procedure row is thin:
// the editor's form lives in its payload (precautions as `notes`, print text, sequences, restoration checks, photos),
// and each lockout point the editor saves becomes a row in each child table, whose payload is the editor's step. Older
// imports have no child rows: 1.0 then builds them from the payload's steps, and so does the copy.
//
// 2.0 (apps/web/supabase/migrations/20260924250000_forge_loto_runtime.sql, 20261115170000_forge_loto_parity.sql) keeps
// one row per lockout point (forge_loto_energy_sources: the energy, where it is isolated, the devices and how zero
// energy is verified), ordered steps, and photos per point or of the equipment.

const plainLotoText = (value: unknown) => {
  const value_ = typeof value === 'string' ? value.trim() : ''

  return value_ && !value_.includes('[object Object]') ? value_ : ''
}

/** 1.0 procedure status → 2.0's (draft, review, approved, retired), or null for one deleted (archived) in 1.0. */
export const lotoStatus = (row: Row): { status: 'draft' | 'review' | 'approved' | 'retired'; note: string | null } | null => {
  if (row.archived_at) return null
  const word = scanTargetKey(row.status)

  if (['', 'DRAFT', 'NEW'].includes(word)) return { status: 'draft', note: null }
  if (word === 'NEEDS_CORRECTION' || word === 'RETURNED') return { status: 'draft', note: null }
  if (['IN_REVIEW', 'PENDING_APPROVAL', 'SUBMITTED', 'REVIEW', 'PENDING'].includes(word)) return { status: 'review', note: null }
  if (['ACTIVE', 'APPROVED', 'PUBLISHED', 'CURRENT', 'IN_USE'].includes(word)) return { status: 'approved', note: null }
  if (['CLOSED', 'RETIRED', 'INACTIVE', 'OBSOLETE', 'SUPERSEDED', 'ARCHIVED'].includes(word)) return { status: 'retired', note: null }

  return { status: 'draft', note: `Its 1.0 status "${text(row.status)}" isn't one of 2.0's; copied as a draft. Review it.` }
}

/** 2.0's energy type lookup key (loto.energy_type) for a 1.0 energy name and tag code. */
const LOTO_LETTER_TYPE: Record<string, string> = { E: 'electrical', P: 'pneumatic', H: 'hydraulic', M: 'mechanical', G: 'gravity', CG: 'gravity', T: 'thermal', C: 'chemical' }

export const lotoEnergyType = (name: unknown, code: unknown) => {
  const words = nameKey(name)

  if (/stored|capacitor|spring|accumulator/.test(words)) return 'stored_energy'

  return LOTO_LETTER_TYPE[lotoEnergyLetter(text(code), text(name)) || ''] || 'other'
}

export type LotoPhotoEntry = { url: string; fileName: string; caption: string | null; annotations: ReturnType<typeof normalizeLotoArrows> }

/** Photos of one slot (the equipment, or one lockout point), as 1.0's editor keeps them: an array, or older single fields. */
export const lotoPhotos = (list: unknown, legacy: { url?: unknown; fileName?: unknown; annotations?: unknown; caption?: unknown } = {}): LotoPhotoEntry[] => {
  const entries: LotoPhotoEntry[] = []

  for (const item of Array.isArray(list) ? list : []) {
    const row = record(item)

    if (!row) continue
    const url = firstText(row, ['imageUrl', 'stepImageUrl', 'equipmentImageUrl', 'stepImageStorageKey', 'equipmentImageStorageKey', 'url'])

    if (!url) continue
    entries.push({
      url,
      fileName: firstText(row, ['fileName', 'stepImageFileName', 'equipmentImageFileName', 'filename']),
      caption: firstText(row, ['caption', 'equipmentImageCaption']) || null,
      annotations: normalizeLotoArrows(row.annotations ?? row.stepImageAnnotations ?? row.equipmentImageAnnotations)
    })
  }

  if (entries.length) return entries
  const url = text(legacy.url)

  return url ? [{ url, fileName: text(legacy.fileName), caption: text(legacy.caption) || null, annotations: normalizeLotoArrows(legacy.annotations) }] : []
}

/** Where a LOTO photo is: a data URL the copy can store, or a link or 1.0 storage key it can't (2.0 keeps LOTO photos apart). */
export const lotoPhotoKind = (url: string) => (/^data:/i.test(url) ? 'data' : /^https?:\/\//i.test(url) ? 'link' : 'stored')

export type LotoPoint = {
  sourceTable: string | null
  sourceIds: Array<[string, string]>
  energy_type: string
  energy_code: string | null
  source_name: string
  magnitude: string | null
  isolation_location: string
  isolation_device: string | null
  lockout_device: string | null
  verification_method: string
  notes: string | null
  photos: LotoPhotoEntry[]
  missing: string[]
}

export type LotoStep = { sourceId: string | null; step_type: string; title: string; instructions: string; verification_required: boolean; verification_instructions: string | null }

const LOTO_STEP_TYPES: Record<string, [string, string]> = {
  SHUTDOWN: ['shutdown', 'Shut down equipment'],
  ISOLATION: ['isolate', 'Isolate energy'],
  VERIFICATION: ['verify', 'Verify isolation'],
  RESTART: ['restore', 'Restore to service'],
  OTHER: ['other', 'Step']
}

const NOT_RECORDED = 'Not recorded in Forge 1.0'

/** A 1.0 lockout point (an editor step, with its child rows when 1.0 has them) as a 2.0 energy source. */
const lotoPoint = (form: Row, { energy, point, verification }: { energy?: Row | null; point?: Row | null; verification?: string } = {}): LotoPoint => {
  const nested = record(form.energySource) || record(form.energy) || {}
  const isolation = record(form.isolation) || record(form.isolationPoint) || {}
  const code = firstText(form, ['descriptionCode', 'code'])
  const energyName = cleanName(firstText(form, ['energySourceName', 'energyType']) || text(energy?.energy_type) || firstText(nested, ['name', 'energySourceName', 'type']) || code)
  const location = cleanName(text(point?.location_description) || firstText(form, ['isolationLocationText', 'locationDescription', 'location']) || firstText(isolation, ['locationText', 'locationDescription']))
  const lockoutDevice = cleanName(firstText(form, ['lockoutDeviceName', 'deviceName']) || firstText(isolation, ['lockoutDeviceName']))
  const pointLabel = cleanName(text(point?.label))
  const verify = cleanName(verification || firstText(form, ['verificationMethodName', 'verificationMethod']) || (typeof form.verification === 'string' ? text(form.verification) : ''))
  const custom = cleanName(firstText(form, ['customDescription', 'customText']))
  const printed = text(firstText(form, ['printedProcedureDescription', 'printedDescription', 'instruction', 'text', 'stepText']))
  const type = lotoEnergyType(energyName, code)
  const sourceName = custom || energyName || pointLabel || 'Energy source'
  const notes = [
    printed && printed !== sourceName ? printed : '',
    text(energy?.description) || firstText(form, ['energyNotes', 'description']),
    pointLabel && ![location, lockoutDevice, energyName].includes(pointLabel) ? `Isolation point in 1.0: ${pointLabel}` : '',
    type === 'other' && energyName && nameKey(energyName) !== 'other' ? `Energy type in 1.0: ${energyName}` : ''
  ].filter(Boolean)

  return {
    sourceTable: null,
    sourceIds: [],
    energy_type: type,
    energy_code: code ? code.slice(0, 20) : null,
    source_name: sourceName.slice(0, 300),
    magnitude: cleanName(firstText(form, ['energyMagnitude', 'magnitude']) || text(energy?.magnitude) || firstText(nested, ['magnitude', 'energyMagnitude'])) || null,
    isolation_location: location || NOT_RECORDED,
    isolation_device: cleanName(text(point?.isolation_method) || firstText(form, ['isolationAction', 'isolationMethod', 'method']) || firstText(isolation, ['action', 'method'])) || null,
    lockout_device: lockoutDevice || null,
    verification_method: verify || NOT_RECORDED,
    notes: [...new Set(notes)].join('\n') || null,
    photos: lotoPhotos(form.stepImages, { url: firstText(form, ['stepImageUrl', 'stepImageStorageKey']), fileName: form.stepImageFileName, annotations: form.stepImageAnnotations }),
    missing: [location ? '' : 'where it is isolated', verify ? '' : 'how zero energy is verified'].filter(Boolean)
  }
}

/** A 1.0 step row (industrial_loto_steps, or one 1.0 derives from the payload) as a 2.0 step. */
const lotoStep = (phase: unknown, instruction: string, isVerification: boolean, sourceId: string | null, label = ''): LotoStep => {
  const [stepType, title] = LOTO_STEP_TYPES[scanTargetKey(phase)] || LOTO_STEP_TYPES.OTHER
  const body = text(instruction) || title

  return {
    sourceId,
    step_type: isVerification ? 'verify' : stepType,
    title: (label ? `${isVerification ? 'Verify isolation' : title}: ${label}` : isVerification ? 'Verify isolation' : title).slice(0, 200),
    instructions: body,
    verification_required: isVerification,
    verification_instructions: isVerification ? body : null
  }
}

/**
 * The lockout points and steps of a 1.0 procedure: from its child rows when it has any (as 1.0 shows it), otherwise
 * built from the payload's steps as 1.0 builds them. Each point and step names the 1.0 rows it came from.
 */
export const lotoContent = (procedure: Row, children: { energySources: Row[]; isolationPoints: Row[]; steps: Row[] }) => {
  const payload = unwrapPayload(procedure.source_payload)
  const live = (rows: Row[]) => rows.filter(row => !row.archived_at).sort((a, b) => Number(a.sort_order ?? a.step_number ?? 0) - Number(b.sort_order ?? b.step_number ?? 0))
  const energySources = live(children.energySources)
  const isolationPoints = live(children.isolationPoints)
  const steps = live(children.steps)
  const points: LotoPoint[] = []
  const outSteps: LotoStep[] = []

  if (energySources.length || isolationPoints.length || steps.length) {
    const energyById = new Map(energySources.map(row => [String(row.id), row]))
    const used = new Set<string>()
    const verificationOf = (pointId: string) =>
      steps
        .filter(step => step.is_verification && String(step.isolation_point_id) === pointId)
        .map(step => text(step.instruction).replace(/^Verify zero energy:\s*/i, ''))
        .find(Boolean)

    for (const row of isolationPoints) {
      const energy = row.energy_source_id ? energyById.get(String(row.energy_source_id)) || null : null
      const form = unwrapPayload(row.source_payload)
      const made = lotoPoint(Object.keys(form).length ? form : unwrapPayload(energy?.source_payload), { energy, point: row, verification: verificationOf(String(row.id)) })

      made.sourceIds.push(['industrial_loto_isolation_points', String(row.id)])
      if (energy && !used.has(String(energy.id))) {
        used.add(String(energy.id))
        made.sourceIds.push(['industrial_loto_energy_sources', String(energy.id)])
      }
      points.push(made)
    }

    // Energy sources no isolation point names: a point of their own.
    for (const energy of energySources.filter(row => !used.has(String(row.id)))) {
      const made = lotoPoint(unwrapPayload(energy.source_payload), { energy })

      made.sourceIds.push(['industrial_loto_energy_sources', String(energy.id)])
      points.push(made)
    }

    const pointLabel = new Map(isolationPoints.map(row => [String(row.id), cleanName(row.label)]))

    for (const step of [...steps].sort((a, b) => Number(a.step_number ?? 0) - Number(b.step_number ?? 0))) {
      outSteps.push(lotoStep(step.step_phase, text(step.instruction), Boolean(step.is_verification), String(step.id), step.isolation_point_id ? pointLabel.get(String(step.isolation_point_id)) || '' : ''))
    }
  } else {
    // As 1.0's deriveLotoProcedureChildrenFromPayload: one point per payload step, an isolation step for it, and a
    // verification step when it names how.
    const rows = (Array.isArray(payload.steps) ? payload.steps : []).map(item => record(item) || {})
    const ordered = rows.map((row, index) => ({ row, index, number: Number(row.stepNumber ?? row.order ?? row.sortOrder ?? index + 1) || index + 1 })).sort((a, b) => a.number - b.number)

    for (const { row } of ordered) {
      if (!firstText(row, ['energySourceName', 'energyType', 'descriptionCode', 'customDescription', 'instruction', 'text', 'stepText', 'printedProcedureDescription', 'lockoutDeviceName', 'label', 'isolationLocationText', 'locationDescription', 'verificationMethodName'])) continue
      const made = lotoPoint(row)

      points.push(made)
      const label = made.energy_code || made.source_name
      const printed = firstText(row, ['instruction', 'text', 'stepText', 'printedProcedureDescription', 'printedDescription'])
      const built = [
        made.source_name !== 'Energy source' ? `Isolate ${made.source_name}` : '',
        made.magnitude ? `(${made.magnitude})` : '',
        made.isolation_location !== NOT_RECORDED ? `at ${made.isolation_location}` : '',
        made.isolation_device ? `by ${made.isolation_device}` : '',
        made.lockout_device ? `using ${made.lockout_device}` : ''
      ]
        .filter(Boolean)
        .join(' ')

      outSteps.push(lotoStep(row.stepPhase ?? row.phase ?? 'ISOLATION', printed || built, false, null, label))
      if (made.verification_method !== NOT_RECORDED) outSteps.push(lotoStep('VERIFICATION', `Verify zero energy: ${made.verification_method}`, true, null, label))
    }
  }

  return { points, steps: outSteps }
}

/** 1.0's precautions (the payload's `notes`), as 2.0's: a category and text each. */
export const lotoPrecautions = (raw: unknown) => {
  const items = typeof raw === 'string' ? [{ key: 'note-0', category: 'General', text: raw }] : Array.isArray(raw) ? raw : []
  const list = items
    .map((item, index) => {
      if (typeof item === 'string') return { key: `note-${index}`, category: 'General', text: item }
      const row = record(item) || {}

      return { key: firstText(row, ['id', 'key']), category: firstText(row, ['category']) || 'General', text: firstText(row, ['text', 'body', 'note', 'content']) || firstText(row, ['shortName']) }
    })
    .filter(item => text(item.text))

  return { precautions: normalizePrecautions(list), given: list.length }
}

/** A sequence (shutdown or restore): 2.0 needs a step name and a description on each row. */
export const lotoSequence = (raw: unknown) => {
  const rows = (Array.isArray(raw) ? raw : [])
    .map(item => record(item) || {})
    .map((row, index) => {
      const step = firstText(row, ['step', 'title', 'name'])
      const description = firstText(row, ['description', 'text'])

      return step || description ? { step: step || `Step ${index + 1}`, description: description || step } : null
    })
    .filter(Boolean)

  return { sequence: normalizeSequence(rows), given: rows.length }
}

/** The procedure itself: what the copy puts on the 2.0 procedure, with the 1.0 fields 2.0 has no column for. */
export const readLotoProcedure = (row: Row) => {
  const payload = unwrapPayload(row.source_payload)
  const revision = text(row.revision) || text(payload.revision) || '1'
  const revisionNumber = Number(/^\D{0,4}(\d{1,6})(?:\.0+)?$/.exec(revision)?.[1]) || null
  const checks = (Array.isArray(payload.restorationChecks) ? payload.restorationChecks : []).map(item =>
    typeof item === 'string' ? { label: item } : { key: firstText(record(item) || {}, ['checkKey', 'id', 'key']), label: firstText(record(item) || {}, ['label', 'text', 'instruction', 'checkLabel', 'name']) }
  )
  const attachments = (Array.isArray(payload.attachments) ? payload.attachments : [])
    .map(item => record(item) || {})
    .map((item, index) => firstText(item, ['filename', 'name', 'title']) || firstText(item, ['url', 'storageKey', 'downloadUrl']) || `Attachment ${index + 1}`)
  const returns = (Array.isArray(payload.reviewReturnHistory) ? payload.reviewReturnHistory : [])
    .map(item => record(item) || {})
    .map(item => ({ notes: text(item.notes), at: item.returnedAt || null, userId: text(item.returnedByUserId) || null, name: text(item.returnedByName) || null }))
    .filter(item => item.notes)

  if (!returns.length && text(payload.reviewReturnNotes)) returns.push({ notes: text(payload.reviewReturnNotes), at: payload.reviewReturnedAt || null, userId: text(payload.reviewReturnedByUserId) || null, name: text(payload.reviewReturnedByName) || null })

  return {
    payload,
    title: cleanName(row.title) || (firstText(payload, ['equipmentName', 'equipmentUnit', 'equipment']) ? `${cleanName(firstText(payload, ['equipmentName', 'equipmentUnit', 'equipment']))} LOTO` : 'LOTO procedure'),
    number: cleanName(row.procedure_number) || cleanName(payload.procedureNumber),
    revision,
    revisionNumber,
    scope: plainLotoText(row.scope) || plainLotoText(payload.scope) || plainLotoText(payload.description) || plainLotoText(payload.workDescription) || null,
    notes: text(row.notes) || null,
    precautions: lotoPrecautions(payload.notes),
    printPurpose: plainLotoText(payload.printPurpose) || null,
    printScope: plainLotoText(payload.printScopeStatement) || plainLotoText(payload.printScope) || null,
    printEnforcement: plainLotoText(payload.printEnforcement) || null,
    shutdown: lotoSequence(payload.shutdownSequence),
    restore: lotoSequence(payload.restoreSequence),
    restorationChecks: normalizeRestorationChecks(checks.filter(item => item.label)),
    restorationGiven: checks.filter(item => item.label).length,
    approvedAt: row.approved_at || payload.approvedAt || payload.activatedAt || null,
    approvedByUserId: text(payload.approvedByUserId) || null,
    approvedByName: text(payload.approvedByName) || null,
    submittedAt: payload.submittedForReviewAt || null,
    effectiveAt: row.effective_at || payload.effectiveAt || null,
    reviewDue: payload.reviewDueAt || payload.reviewDue || null,
    returns,
    equipment: {
      id: UUID_PATTERN.test(text(row.equipment_id)) ? text(row.equipment_id) : UUID_PATTERN.test(text(payload.equipmentId)) ? text(payload.equipmentId) : '',
      tag: firstText(payload, ['equipmentExternalId', 'equipmentNumber', 'assetTag']),
      name: cleanName(firstText(payload, ['equipmentName', 'equipmentUnit', 'equipment'])),
      type: cleanName(firstText(payload, ['equipmentTypeName', 'equipmentTypeNameSnapshot', 'equipmentType']))
    },
    siteName: cleanName(firstText(payload, ['siteName', 'siteNameSnapshot', 'site'])),
    areaName: cleanName(firstText(payload, ['areaName', 'areaNameSnapshot', 'area', 'processLine'])),
    departmentName: cleanName(firstText(payload, ['departmentName', 'departmentNameSnapshot', 'department'])),
    divisionName: cleanName(firstText(payload, ['divisionName', 'divisionNameSnapshot', 'division'])),
    tags: (Array.isArray(payload.tags) ? payload.tags : text(payload.tags) ? [payload.tags] : []).map(text).filter(Boolean),
    attachments,
    equipmentPhotos: lotoPhotos(payload.equipmentImages, { url: firstText(payload, ['equipmentImageUrl', 'equipmentImageStorageKey']), fileName: payload.equipmentImageFileName, annotations: payload.equipmentImageAnnotations, caption: payload.equipmentImageCaption })
  }
}

// Sanitation (port slice 30)
// ---------------------------------------------------------------------------
//
// 1.0 kept sanitation in industrial_sanitation_* (legacy/forge-platform/packages/database/src/schema/industrial-sanitation.ts),
// with statuses in capitals. 1.0's "locations" are 2.0's areas and 1.0's sites are 2.0's locations. The readers below
// turn one 1.0 row into 2.0's columns; where it goes (location, area, links) is decided by the copy (migrate-tenant.cjs).

const word = (value: unknown) => text(value).toUpperCase().replace(/[\s/-]+/g, '_')
const clip = (value: unknown, max: number) => text(value).slice(0, max) || null
const yes = (value: unknown) => asBool(value) === true

/** A 1.0 jsonb list (or one kept as a JSON string), as an array. */
export const jsonList = (value: unknown): unknown[] => {
  let current = value

  if (typeof current === 'string') {
    try {
      current = JSON.parse(current)
    } catch {
      return []
    }
  }

  return Array.isArray(current) ? current : []
}

const jsonObject = (value: unknown): Row => {
  let current = value

  if (typeof current === 'string') {
    try {
      current = JSON.parse(current)
    } catch {
      return {}
    }
  }

  return record(current) || {}
}

/** Text items of a 1.0 list (strings, or objects with a name or label), trimmed, without repeats. */
export const textList = (value: unknown, max = 30, length = 200) =>
  [
    ...new Set(
      jsonList(value)
        .map(item => (typeof item === 'string' ? text(item) : firstText(record(item) || {}, ['name', 'label', 'value', 'title'])))
        .filter(Boolean)
        .map(item => item.slice(0, length))
    )
  ].slice(0, max)

const archivedAt = (row: Row) =>
  isoOf(row.archived_at) || (['INACTIVE', 'ARCHIVED', 'RETIRED', 'DELETED'].includes(word(row.status)) ? isoOf(row.updated_at || row.created_at) : null)

const sanPick = <T extends string>(value: unknown, allowed: readonly T[], aliases: Record<string, T>, fallback: T): T => {
  const key = word(value)
  const lower = key.toLowerCase() as T

  if (aliases[key]) return aliases[key]

  return allowed.includes(lower) ? lower : fallback
}

const canonical = (value: string, list: readonly string[]) => list.find(item => item.toLowerCase() === value.toLowerCase()) || value

/** A site's sanitation profile. */
export const mapSanitationProfile = (row: Row) => {
  const notes: string[] = []
  let threshold = Number(row.dust_action_threshold_inches)

  if (!(threshold > 0 && threshold <= 12)) {
    if (row.dust_action_threshold_inches != null) notes.push(`Its dust action level (${text(row.dust_action_threshold_inches)} in) isn't one 2.0 accepts; 1/8 inch is used.`)
    threshold = 0.125
  }

  return {
    profile: {
      facility_types: textList(row.facility_types).map(item => canonical(item, FACILITY_TYPES)),
      frameworks: textList(row.compliance_frameworks).map(item => canonical(item, COMPLIANCE_FRAMEWORKS)),
      dust_threshold_in: threshold,
      dust_unit: ['MM', 'MILLIMETERS', 'MILLIMETRES'].includes(word(row.dust_measurement_unit)) ? 'mm' : 'in',
      independent_verification: row.independent_verification_required == null ? true : yes(row.independent_verification_required),
      created_at: isoOf(row.created_at),
      updated_at: isoOf(row.updated_at || row.created_at)
    },
    notes
  }
}

export const mapSanitationZone = (row: Row) => ({
  code: clip(row.code, 30),
  name: clip(row.name, 200) || clip(row.code, 200) || 'Zone',
  description: clip(row.description, 2000),
  sort_order: asInt(row.sort_order) ?? 0,
  is_food_contact: yes(row.is_food_contact),
  archived_at: archivedAt(row),
  created_at: isoOf(row.created_at),
  updated_at: isoOf(row.updated_at || row.created_at)
})

const AREA_TYPES = ['area', 'room', 'line', 'equipment', 'bin_silo', 'pit_tunnel', 'gallery', 'dock', 'warehouse', 'exterior', 'other'] as const
const AREA_ALIASES: Record<string, (typeof AREA_TYPES)[number]> = {
  BIN: 'bin_silo',
  SILO: 'bin_silo',
  TANK: 'bin_silo',
  PIT: 'pit_tunnel',
  TUNNEL: 'pit_tunnel',
  BOOT_PIT: 'pit_tunnel',
  LOADOUT: 'dock',
  LOADING_DOCK: 'dock',
  OUTSIDE: 'exterior',
  GROUNDS: 'exterior',
  PRODUCTION_LINE: 'line',
  MACHINE: 'equipment'
}

/** A 1.0 sanitation location (a room, line or bin) as a 2.0 area. */
export const mapSanitationArea = (row: Row) => {
  const metadata = jsonObject(row.metadata)

  return {
    name: clip(row.name, 200) || clip(row.area, 200) || 'Area',
    area_type: sanPick(row.location_type, AREA_TYPES, AREA_ALIASES, 'area'),
    building: clip(row.building, 200),
    floor_area: clip(row.area, 200),
    is_priority: yes(row.is_priority_housekeeping),
    priority_reason: clip(row.priority_reason, 300),
    notes: clip(metadata.notes, 2000),
    archived_at: archivedAt(row),
    created_at: isoOf(row.created_at),
    updated_at: isoOf(row.updated_at || row.created_at)
  }
}

/** 1.0 checklist sections as 2.0's: risk levels in lower case, question ids 2.0 accepts (1.0's id → 2.0's in `ids`). */
export const sanitationSections = (raw: unknown) => {
  const source = jsonObject(raw)
  const list = typeof raw === 'string' || Array.isArray(raw) ? jsonList(raw) : []
  const sectionList = list.length ? list : jsonList(source.sections)
  const ids = new Map<string, string>()
  const taken: string[] = []

  const sections = cleanSections(
    sectionList.map((section, index) => {
      const item = record(section) || {}

      return {
        ...item,
        id: text(item.id) || `section-${index + 1}`,
        title: (text(item.title) || `Section ${index + 1}`).slice(0, 200),
        questions: jsonList(item.questions).map(question => {
          const q = record(question) || {}
          const sourceId = text(q.id)
          const label = (text(q.label) || text(q.question) || sourceId || 'Question').slice(0, 300)
          const candidate = sourceId.toLowerCase()
          const id = /^[a-z0-9][a-z0-9_-]{0,79}$/.test(candidate) && !taken.includes(candidate) ? candidate : questionId(sourceId || label, taken)

          taken.push(id)
          if (sourceId) ids.set(sourceId, id)

          return {
            ...q,
            id,
            label,
            riskLevel: text(q.riskLevel ?? q.risk_level).toLowerCase(),
            description: text(q.description).slice(0, 2000),
            regulationRef: text(q.regulationRef ?? q.regulation_ref).slice(0, 200)
          }
        })
      }
    })
  ).filter(section => section.questions.length)

  return { sections, ids, description: clip(source.description, 2000) }
}

const TEMPLATE_CATEGORY_KEYS = Object.keys(TEMPLATE_CATEGORIES) as (keyof typeof TEMPLATE_CATEGORIES)[]
const TEMPLATE_ALIASES: Record<string, keyof typeof TEMPLATE_CATEGORIES> = {
  PRE_OP: 'preop',
  PREOPERATIONAL: 'preop',
  PRE_OPERATIONAL: 'preop',
  HOUSEKEEPING: 'dust',
  DUST_HOUSEKEEPING: 'dust',
  PEST_CONTROL: 'pest',
  SANITATION: 'general',
  MSS: 'verification'
}

export const sanitationTemplateCategory = (value: unknown) => sanPick(value, TEMPLATE_CATEGORY_KEYS, TEMPLATE_ALIASES, 'custom')

/** A company checklist. Null when it has no questions 2.0 can keep. */
export const mapSanitationTemplate = (row: Row) => {
  const { sections, ids, description } = sanitationSections(row.template_json)

  if (!sections.length) return null

  return {
    template: {
      code: clip(row.code, 40),
      name: clip(row.name, 200) || clip(row.code, 200) || 'Checklist',
      category: sanitationTemplateCategory(row.category),
      description: description || clip(row.description, 2000),
      sections,
      version: Math.max(1, asInt(row.version_number) ?? 1),
      archived_at: archivedAt(row),
      created_at: isoOf(row.created_at),
      updated_at: isoOf(row.updated_at || row.created_at)
    },
    ids
  }
}

const PASS_WORDS = ['PASS', 'PASSED', 'YES', 'OK', 'ACCEPTABLE', 'SATISFACTORY', 'COMPLIANT', 'TRUE']
const FAIL_WORDS = ['FAIL', 'FAILED', 'NO', 'MINOR', 'MAJOR', 'CRITICAL', 'UNACCEPTABLE', 'UNSATISFACTORY', 'NON_COMPLIANT', 'FALSE']
const NA_WORDS = ['NA', 'N_A', 'NOT_APPLICABLE']

/** One 1.0 answer as 2.0's: pass, fail, N/A or unanswered (1.0 kept the result under result, answer or status). */
export const sanitationAnswer = (entry: unknown) => {
  const item = record(entry) || { result: entry }
  const result = word(item.result ?? item.answer ?? item.status)

  if (PASS_WORDS.includes(result)) return 'pass'
  if (FAIL_WORDS.includes(result)) return 'fail'
  if (NA_WORDS.includes(result)) return 'na'

  return ''
}

/**
 * A 1.0 inspection's answers against its checklist: answers keyed by 2.0's question ids, with notes. Answers to
 * questions the checklist doesn't have (a changed 1.0 checklist) are kept in an extra section. The photos are returned
 * apart, by question, for the copy to store; it fills in `responses[question].photos`.
 */
export const sanitationResponses = (raw: unknown, sections: Section[], ids: Map<string, string>) => {
  const answers = jsonObject(raw)
  const known = new Set(sections.flatMap(section => section.questions.map(question => question.id)))
  const taken = [...known]
  const extra: Section = { id: 'forge-1x-other', title: 'Other answers from Forge 1.0', questions: [] }
  const responses: Responses = {}
  const photos: Record<string, unknown[]> = {}

  for (const [key, value] of Object.entries(answers)) {
    const item = record(value) || { result: value }
    let id = ids.get(key) || (known.has(key) ? key : '')

    if (!id) {
      id = questionId(key, taken)
      taken.push(id)
      const severity = text(item.severity).toLowerCase()

      extra.questions.push({ id, label: (text(item.label) || key).slice(0, 300), riskLevel: severity === 'critical' || severity === 'major' ? severity : 'minor' })
    }

    const notes = [text(item.notes) || text(item.comments), text(item.photoNote)].filter(Boolean).join('\n').slice(0, 2000)

    responses[id] = { answer: sanitationAnswer(item), notes }
    const list = [...jsonList(item.photos), ...(text(item.photoDataUrl) ? [item.photoDataUrl] : [])]

    if (list.length) photos[id] = list
  }

  return { sections: extra.questions.length ? [...sections, extra] : sections, responses, photos }
}

/**
 * 2.0's signature ({ kind, name, value, signed_at }) from 1.0's: a drawn image (data URL) or a typed name. Without one,
 * a typed signature in the signer's name records that it was signed off in 1.0.
 */
export const sanitationSignature = (raw: unknown, fallbackName: string, at: unknown) => {
  const list = Array.isArray(raw) || typeof raw === 'string' ? jsonList(raw) : [raw]
  const item = record(list.find(entry => record(entry)) ?? raw) || {}
  const image = [item.dataUrl, item.signatureDataUrl, item.image, item.signature, item.value].map(text).find(value => /^data:image\//i.test(value)) || ''
  const name = (firstText(item, ['name', 'signerName', 'signedBy', 'typedName', 'printedName']) || fallbackName || 'Signed in Forge 1.0').slice(0, 200)

  return { kind: image ? 'drawn' : 'typed', name, value: image || null, signed_at: isoOf(item.signedAt ?? item.signed_at ?? at) }
}

const COMPLIANCE = ['pass', 'fail', 'critical_fail', 'released', 'production_hold'] as const
const SAN_SEVERITIES = ['critical', 'major', 'minor', 'observation'] as const
const INSPECTION_DONE = ['COMPLETED', 'COMPLETE', 'SUBMITTED', 'CLOSED', 'APPROVED', 'SIGNED']
const INSPECTION_VOID = ['CANCELLED', 'CANCELED', 'DISCARDED', 'VOID', 'VOIDED', 'DELETED']

/** A 1.0 inspection's status, scores and dates as 2.0's (score and compliance worked out when 1.0 has none). */
export const mapSanitationInspection = (row: Row, sections: Section[], responses: Responses, preop: boolean) => {
  const status = word(row.status)
  const scored = scoreInspection(sections, responses, preop)
  const done = INSPECTION_DONE.includes(status) || (!!row.completed_at && !INSPECTION_VOID.includes(status))
  const discarded = !done && (INSPECTION_VOID.includes(status) || !!row.archived_at)
  const score = Number(row.score_percent)
  const compliance = text(row.compliance_status).toLowerCase()
  const severity = text(row.severity_max).toLowerCase()

  return {
    status: done ? 'completed' : discarded ? 'discarded' : 'in_progress',
    compliance_status: done ? ((COMPLIANCE as readonly string[]).includes(compliance) ? compliance : scored.complianceStatus) : null,
    score_percent: done ? (row.score_percent != null && row.score_percent !== '' && Number.isFinite(score) ? Math.max(0, Math.min(100, score)) : scored.score) : null,
    severity_max: (SAN_SEVERITIES as readonly string[]).includes(severity) ? severity : scored.severityMax || null,
    failed_count: scored.failed.length,
    started_at: isoOf(row.started_at || row.created_at),
    completed_at: done ? isoOf(row.completed_at || row.updated_at || row.created_at) : null,
    discarded_at: discarded ? isoOf(row.archived_at || row.updated_at || row.created_at) : null,
    discard_reason: discarded ? `${INSPECTION_VOID.includes(status) ? 'Cancelled' : 'Archived'} in Forge 1.0.` : null,
    title: clip(row.title, 300) || 'Sanitation inspection',
    shift: clip(row.shift, 60),
    product_line: clip(row.product_line, 200),
    production_order: clip(row.production_order, 120),
    notes: clip(row.notes, 4000),
    created_at: isoOf(row.created_at),
    updated_at: isoOf(row.updated_at || row.created_at)
  }
}

const FINDING_DONE = ['CLOSED', 'RESOLVED', 'VERIFIED', 'COMPLETED', 'COMPLETE', 'CORRECTED']

export const mapSanitationFinding = (row: Row) => {
  const status = word(row.status)
  const closed = FINDING_DONE.includes(status) || !!row.closed_at
  const count = Math.max(1, asInt(row.recurrence_count) ?? 1)

  return {
    question_key: clip(row.question_key, 80),
    category: (text(row.category).toLowerCase().replace(/[\s-]+/g, '_') || 'general').slice(0, 40),
    title: clip(row.title, 300) || clip(row.subcategory, 300) || clip(row.category, 300) || 'Finding',
    description: clip(row.description, 4000),
    severity: sanPick(row.severity, SAN_SEVERITIES, { HIGH: 'major', MEDIUM: 'minor', LOW: 'observation' }, 'minor'),
    status: closed ? 'closed' : ['IN_PROGRESS', 'ASSIGNED', 'ACKNOWLEDGED'].includes(status) ? 'in_progress' : 'open',
    regulation_refs: textList(row.regulation_refs, 20, 200),
    recurrence_count: count,
    is_recurring: count >= 2,
    stop_work: yes(row.stop_work),
    product_hold: yes(row.product_hold),
    close_note: closed ? 'Closed in Forge 1.0.' : null,
    closed_at: closed ? isoOf(row.closed_at || row.updated_at || row.created_at) : null,
    created_at: isoOf(row.created_at),
    updated_at: isoOf(row.updated_at || row.created_at)
  }
}

/** A dust measurement, or why 2.0 can't hold it. "Over the action level" is worked out as 2.0 does. */
export const mapSanitationDust = (row: Row, profileThreshold: number) => {
  const unit = ['MM', 'MILLIMETERS', 'MILLIMETRES'].includes(word(row.unit)) ? 'mm' : 'in'
  const raw = row.dust_depth ?? row.dust_depth_inches
  const depth = raw == null || raw === '' ? NaN : Number(raw)

  if (!(Number.isFinite(depth) && depth >= 0 && depth <= 1000)) return { error: `its depth (${text(raw) || 'none'}) isn't one 2.0 can record` }
  const depthIn = toInches(depth, unit)
  const threshold = Number(row.action_threshold_inches) > 0 && Number(row.action_threshold_inches) <= 12 ? Number(row.action_threshold_inches) : profileThreshold
  const priority = yes(row.is_priority_area)
  const exceeds = priority && depthIn > threshold
  const notes =
    row.exceeds_action_level != null && yes(row.exceeds_action_level) !== exceeds
      ? [`1.0 marked it ${yes(row.exceeds_action_level) ? 'over' : 'within'} the action level; 2.0 records it as ${exceeds ? 'over' : 'within'} (${depthIn} in against ${threshold} in${priority ? '' : ', not a priority area'}).`]
      : []

  return {
    dust: {
      surface: clip(row.surface, 200),
      measurement_point: clip(row.measurement_point, 300),
      depth,
      unit,
      depth_in: depthIn,
      method: clip(row.measurement_method, 120),
      is_priority: priority,
      threshold_in: threshold,
      exceeds,
      measured_at: isoOf(row.measured_at || row.created_at),
      comments: clip(row.comments, 2000),
      created_at: isoOf(row.created_at)
    },
    notes
  }
}

const FREQUENCIES = ['hourly', 'shift', 'daily', 'weekly', 'biweekly', 'monthly', 'quarterly', 'semiannual', 'annual'] as const
const FREQUENCY_ALIASES: Record<string, (typeof FREQUENCIES)[number]> = {
  PER_SHIFT: 'shift',
  EVERY_SHIFT: 'shift',
  BI_WEEKLY: 'biweekly',
  FORTNIGHTLY: 'biweekly',
  SEMI_ANNUAL: 'semiannual',
  SEMIANNUALLY: 'semiannual',
  ANNUALLY: 'annual',
  YEARLY: 'annual'
}
const METHODS = ['visual', 'atp', 'swab', 'flashlight', 'white_glove', 'other'] as const
const METHOD_ALIASES: Record<string, (typeof METHODS)[number]> = {
  VISUAL_INSPECTION: 'visual',
  ATP_SWAB: 'atp',
  ATP_TEST: 'atp',
  MICRO_SWAB: 'swab',
  FLASHLIGHT_CHECK: 'flashlight',
  WHITE_GLOVE_TEST: 'white_glove'
}

/** A master sanitation schedule entry. A frequency 2.0 doesn't have is scheduled monthly, with a note. */
export const mapSanitationSchedule = (row: Row) => {
  const frequency = sanPick(row.frequency, FREQUENCIES, FREQUENCY_ALIASES, '' as (typeof FREQUENCIES)[number])
  const notes: string[] = []
  const minutes = asInt(row.estimated_duration_minutes)

  if (!frequency) notes.push(`Its frequency "${text(row.frequency_custom) || text(row.frequency)}" isn't one 2.0 has; it is scheduled monthly. Set the right frequency in 2.0.`)

  return {
    schedule: {
      title: clip(row.title, 300) || clip(row.cleaning_task, 300) || 'Cleaning task',
      procedure: clip([text(row.cleaning_task) !== text(row.title) ? text(row.cleaning_task) : '', text(row.cleaning_procedure)].filter(Boolean).join('\n\n'), 8000),
      frequency: frequency || 'monthly',
      cleaning_method: clip(row.cleaning_method, 200),
      estimated_minutes: minutes && minutes >= 1 && minutes <= 10080 ? minutes : null,
      requires_shutdown: yes(row.required_shutdown),
      requires_loto: yes(row.loto_required),
      confined_space: yes(row.confined_space_required),
      ppe: textList(row.ppe_required),
      tools: textList(row.tools_required),
      food_contact: yes(row.food_contact_surface),
      allergen_concern: yes(row.allergen_concern),
      dust_hazard: yes(row.dust_hazard),
      verification_required: row.verification_required == null ? true : yes(row.verification_required),
      verification_method: sanPick(row.verification_method, METHODS, METHOD_ALIASES, 'visual'),
      // No next due date in 1.0: due now, as 2.0 starts a new schedule.
      ...(row.next_due_at ? { next_due_at: isoOf(row.next_due_at) } : {}),
      last_completed_at: isoOf(row.last_completed_at),
      status: !row.status || word(row.status) === 'ACTIVE' ? 'active' : 'paused',
      revision: Math.max(1, asInt(row.revision_number) ?? 1),
      archived_at: archivedAt(row),
      created_at: isoOf(row.created_at),
      updated_at: isoOf(row.updated_at || row.created_at)
    },
    notes
  }
}

const TASK_STATUS: Record<string, string> = {
  SCHEDULED: 'scheduled',
  PENDING: 'scheduled',
  OPEN: 'scheduled',
  ASSIGNED: 'scheduled',
  OVERDUE: 'scheduled',
  IN_PROGRESS: 'in_progress',
  STARTED: 'in_progress',
  COMPLETED: 'awaiting_verification',
  COMPLETE: 'awaiting_verification',
  AWAITING_VERIFICATION: 'awaiting_verification',
  PENDING_VERIFICATION: 'awaiting_verification',
  RECLEAN_REQUIRED: 'reclean_required',
  RECLEAN: 'reclean_required',
  FAILED: 'reclean_required',
  VERIFIED: 'verified',
  CLOSED: 'closed',
  CANCELLED: 'cancelled',
  CANCELED: 'cancelled',
  SKIPPED: 'cancelled',
  MISSED: 'cancelled'
}

/** A cleaning task. A task done in 1.0 keeps the cleaner's signature (or a typed one in their name). */
export const mapSanitationTask = (row: Row, cleanerName: string) => {
  let status = TASK_STATUS[word(row.status)] || 'scheduled'
  const needsCheck = row.verification_required == null ? true : yes(row.verification_required)

  if (status === 'awaiting_verification' && !needsCheck) status = 'closed'
  const done = ['awaiting_verification', 'verified', 'closed'].includes(status)
  const completedAt = isoOf(row.completed_at) || (done ? isoOf(row.updated_at || row.created_at) : null)

  return {
    title: clip(row.title, 300) || 'Cleaning task',
    due_at: isoOf(row.due_at || row.created_at),
    status,
    requires_loto: yes(row.loto_required),
    verification_required: needsCheck,
    started_at: isoOf(row.started_at) || (status !== 'scheduled' && status !== 'cancelled' ? completedAt : null),
    completed_at: completedAt,
    chemicals_used: jsonList(row.chemicals_used).slice(0, 20),
    issues_found: clip(row.issues_found, 4000),
    notes: clip(row.notes, 4000),
    signature: completedAt ? sanitationSignature(row.cleaner_signature_json, cleanerName, completedAt) : null,
    cancel_reason: status === 'cancelled' ? `${word(row.status) === 'MISSED' ? 'Missed' : word(row.status) === 'SKIPPED' ? 'Skipped' : 'Cancelled'} in Forge 1.0.` : null,
    created_at: isoOf(row.created_at),
    updated_at: isoOf(row.updated_at || row.created_at)
  }
}

/** A cleaning verification (pass, or fail = reclean). ATP keeps its reading (RLU) when 1.0 recorded one. */
export const mapSanitationVerification = (row: Row, verifierName: string) => {
  const data = jsonObject(row.result_data)
  const reading = data.rlu ?? data.atpRlu ?? data.atp_rlu ?? data.reading
  const rlu = reading == null || reading === '' ? NaN : Number(reading)
  let method: string = sanPick(row.method, METHODS, METHOD_ALIASES, 'other')
  const result = ['PASS', 'PASSED', 'ACCEPTABLE'].includes(word(row.result)) ? 'pass' : 'fail'
  const notes: string[] = []

  if (method === 'atp' && !(Number.isFinite(rlu) && rlu >= 0)) {
    method = 'other'
    notes.push('1.0 recorded no ATP reading for it; its method is recorded as Other.')
  }

  return {
    verification: {
      method,
      result,
      atp_rlu: method === 'atp' ? rlu : null,
      notes: clip(row.notes, 4000) || (result === 'fail' ? 'Reclean required (recorded in Forge 1.0 without notes).' : null),
      signature: sanitationSignature(row.signature_json, verifierName, row.verified_at || row.created_at),
      verified_at: isoOf(row.verified_at || row.created_at)
    },
    notes
  }
}

const SPILL_STEPS = ['reported', 'cleanup_in_progress', 'cleaned', 'verified', 'closed']
const SPILL_STATUS: Record<string, string> = {
  REPORTED: 'reported',
  OPEN: 'reported',
  NEW: 'reported',
  CLEANUP_IN_PROGRESS: 'cleanup_in_progress',
  IN_PROGRESS: 'cleanup_in_progress',
  CLEANING: 'cleanup_in_progress',
  CLEANED: 'cleaned',
  CLEANED_UP: 'cleaned',
  VERIFIED: 'verified',
  CLOSED: 'closed',
  RESOLVED: 'closed'
}

export const mapSanitationSpill = (row: Row) => {
  const status = SPILL_STATUS[word(row.status)] || (row.verified_at ? 'verified' : row.cleaned_at ? 'cleaned' : 'reported')
  const place = [text(row.building), text(row.area), text(row.exact_location)].filter(Boolean).join(' - ')
  const impact = [text(row.production_impact), text(row.equipment_involved) ? `Equipment involved: ${text(row.equipment_involved)}` : ''].filter(Boolean).join('\n')
  const reached = (step: string) => SPILL_STEPS.indexOf(status) >= SPILL_STEPS.indexOf(step)

  return {
    exact_location: clip(place, 500),
    product: clip(row.product, 300) || 'Not recorded in Forge 1.0',
    estimated_quantity: clip(row.estimated_quantity, 120),
    cause: clip(row.cause, 4000),
    slip_fall_hazard: yes(row.slip_fall_hazard),
    dust_hazard: yes(row.dust_hazard),
    contamination_concern: yes(row.contamination_concern),
    pest_concern: yes(row.pest_concern),
    production_impact: clip(impact, 4000),
    status,
    reported_at: isoOf(row.reported_at || row.created_at),
    cleanup_started_at: reached('cleanup_in_progress') ? isoOf(row.reported_at || row.created_at) : null,
    cleaned_at: reached('cleaned') ? isoOf(row.cleaned_at || row.updated_at || row.reported_at || row.created_at) : null,
    verified_at: reached('verified') ? isoOf(row.verified_at || row.updated_at || row.reported_at || row.created_at) : null,
    closed_at: status === 'closed' ? isoOf(row.updated_at || row.verified_at || row.reported_at || row.created_at) : null,
    close_note: status === 'closed' ? clip(row.notes, 2000) || 'Closed in Forge 1.0.' : null,
    cleanup_note: status !== 'closed' ? clip(row.notes, 2000) : null,
    created_at: isoOf(row.created_at),
    updated_at: isoOf(row.updated_at || row.created_at)
  }
}

const DEVICE_TYPES = ['trap', 'bait_station', 'light_trap', 'glue_board', 'monitor', 'other'] as const
const PESTS = ['rodent', 'insect', 'bird', 'other'] as const
const PEST_ALIASES: Record<string, (typeof PESTS)[number]> = {
  RODENTS: 'rodent',
  MOUSE: 'rodent',
  MICE: 'rodent',
  RAT: 'rodent',
  RATS: 'rodent',
  INSECTS: 'insect',
  STORED_PRODUCT_INSECT: 'insect',
  FLY: 'insect',
  FLIES: 'insect',
  BEETLE: 'insect',
  MOTH: 'insect',
  BIRDS: 'bird'
}
const SERVICE = ['daily', 'weekly', 'biweekly', 'monthly', 'quarterly'] as const

export const mapSanitationPestDevice = (row: Row) => ({
  device_number: clip(row.device_number, 40),
  device_type: sanPick(
    row.device_type,
    DEVICE_TYPES,
    { BAIT: 'bait_station', BAIT_BOX: 'bait_station', SNAP_TRAP: 'trap', MULTI_CATCH: 'trap', MULTI_CATCH_TRAP: 'trap', ILT: 'light_trap', INSECT_LIGHT_TRAP: 'light_trap', PHEROMONE_TRAP: 'monitor', GLUE: 'glue_board' },
    'other'
  ),
  target_pest: sanPick(row.pest_type, PESTS, PEST_ALIASES, 'rodent'),
  placement: clip([text(row.building), text(row.area)].filter(Boolean).join(' - '), 300),
  vendor: clip(row.vendor, 200),
  service_frequency: sanPick(row.service_frequency, SERVICE, { BI_WEEKLY: 'biweekly', FORTNIGHTLY: 'biweekly' }, 'monthly'),
  last_checked_at: isoOf(row.last_inspected_at),
  next_check_at: isoOf(row.next_inspection_at),
  status: !row.status || word(row.status) === 'ACTIVE' ? 'active' : 'inactive',
  archived_at: isoOf(row.archived_at),
  created_at: isoOf(row.created_at),
  updated_at: isoOf(row.updated_at || row.created_at)
})

/** A device check or pest sighting (1.0's pest findings). Activity "none" with no pest is a clean check. */
export const mapSanitationPestCheck = (row: Row) => {
  const level = sanPick(row.activity_level, ['none', 'low', 'moderate', 'high'] as const, { MEDIUM: 'moderate', HEAVY: 'high', SEVERE: 'high', LIGHT: 'low', NO_ACTIVITY: 'none' }, '' as 'none')
  const category = text(row.pest_category) ? sanPick(row.pest_category, PESTS, PEST_ALIASES, 'other') : null
  const count = asInt(row.number_observed)
  const activity = level || (category || (count && count > 0) ? 'low' : 'none')

  return {
    activity_level: activity,
    pest_category: activity === 'none' ? category : category || 'other',
    species: clip(row.pest_species, 120),
    number_observed: count != null && count >= 0 && count <= 100000 ? count : null,
    evidence: clip(row.evidence, 4000),
    droppings: yes(row.droppings),
    nesting: yes(row.nesting),
    entry_point: clip(row.entry_point, 300),
    product_exposure: yes(row.product_exposure),
    observed_at: isoOf(row.observed_at || row.created_at),
    created_at: isoOf(row.created_at)
  }
}

const SAMPLE_TYPES = ['atp', 'swab', 'air', 'water', 'product', 'other'] as const

export const mapSanitationSample = (row: Row) => {
  const verdict = word(row.pass_fail)
  const status =
    verdict === 'PASS' || verdict === 'PASSED'
      ? 'passed'
      : verdict === 'FAIL' || verdict === 'FAILED'
        ? 'failed'
        : ['CANCELLED', 'CANCELED', 'VOID'].includes(word(row.status))
          ? 'cancelled'
          : 'pending'
  const decided = status === 'passed' || status === 'failed'

  return {
    sample_point: clip(row.sample_point, 300) || 'Not recorded in Forge 1.0',
    sample_type: sanPick(
      row.sample_type,
      SAMPLE_TYPES,
      { ATP_SWAB: 'atp', ENVIRONMENTAL_SWAB: 'swab', LISTERIA: 'swab', SALMONELLA: 'swab', MICRO: 'swab', AIR_SAMPLE: 'air', WATER_SAMPLE: 'water', FINISHED_PRODUCT: 'product' },
      'other'
    ),
    test_name: clip(row.test_name, 200),
    laboratory: clip(row.laboratory, 200),
    lot_batch: clip(row.lot_batch, 120),
    collected_at: isoOf(row.collected_at || row.created_at),
    status,
    result: clip(row.result, 200) || (decided ? (status === 'passed' ? 'Pass' : 'Fail') : null),
    result_units: clip(row.result_units, 64),
    detection_limit: clip(row.detection_limit, 64),
    result_at: decided ? isoOf(row.updated_at || row.collected_at || row.created_at) : null,
    created_at: isoOf(row.created_at),
    updated_at: isoOf(row.updated_at || row.created_at)
  }
}

const AIR_STATUS: Record<string, string> = {
  REQUESTED: 'requested',
  PENDING: 'requested',
  PENDING_APPROVAL: 'requested',
  SUBMITTED: 'requested',
  APPROVED: 'approved',
  DENIED: 'denied',
  REJECTED: 'denied',
  COMPLETED: 'completed',
  COMPLETE: 'completed',
  VERIFIED: 'verified',
  CLOSED: 'verified',
  CANCELLED: 'cancelled',
  CANCELED: 'cancelled'
}

/** A compressed-air cleaning request, or why it isn't copied: 1.0 approved it without the ignition checks 2.0 requires. */
export const mapSanitationAirRequest = (row: Row) => {
  const status = AIR_STATUS[word(row.status)] || 'requested'
  const checks = {
    equipment_status_confirmed: yes(row.equipment_status_confirmed),
    ignition_sources_addressed: yes(row.ignition_sources_addressed),
    other_ignition_controlled: yes(row.other_ignition_controlled),
    ppe_confirmed: yes(row.ppe_confirmed),
    area_barricaded: yes(row.area_barricaded),
    dust_collection_reviewed: yes(row.dust_collection_reviewed)
  }

  if (['approved', 'completed', 'verified'].includes(status) && !(checks.equipment_status_confirmed && checks.ignition_sources_addressed && checks.other_ignition_controlled))
    return { error: `1.0 has it ${status} without the equipment and ignition checks 2.0 requires before compressed air is used` }

  return {
    request: {
      area_description: clip(row.area_identified, 500) || 'Not recorded in Forge 1.0',
      reason: clip(row.cleaning_reason, 4000),
      ...checks,
      status,
      decided_at: status === 'requested' || status === 'cancelled' ? null : isoOf(row.approved_at || row.updated_at || row.created_at),
      decision_note: status === 'denied' ? clip(row.denial_reason, 2000) || 'Denied in Forge 1.0.' : null,
      completed_at: status === 'completed' || status === 'verified' ? isoOf(row.completed_at || row.updated_at || row.created_at) : null,
      completion_note: clip(row.notes, 2000),
      verified_at: status === 'verified' ? isoOf(row.verified_at || row.updated_at || row.created_at) : null,
      created_at: isoOf(row.created_at),
      updated_at: isoOf(row.updated_at || row.created_at)
    }
  }
}

const CONCERN_TYPES = ['dust', 'grain_spill', 'pest', 'chemical', 'trash', 'equipment', 'water', 'drain', 'food_contamination', 'foreign_material', 'employee_gmp', 'grounds', 'other'] as const

/** A concern report. One 1.0 turned into a finding is "converted" when that finding is copied too. */
export const mapSanitationConcern = (row: Row, findingCopied: boolean) => {
  const raw = word(row.status)
  const status = findingCopied
    ? 'converted'
    : ['RESOLVED', 'CLOSED', 'COMPLETED', 'CONVERTED'].includes(raw)
      ? 'resolved'
      : ['DISMISSED', 'REJECTED', 'INVALID'].includes(raw)
        ? 'dismissed'
        : ['IN_REVIEW', 'REVIEWING', 'ACKNOWLEDGED', 'ROUTED', 'ASSIGNED', 'IN_PROGRESS'].includes(raw)
          ? 'in_review'
          : 'open'
  const closed = status === 'resolved' || status === 'dismissed' || status === 'converted'

  return {
    concern_type: sanPick(
      row.concern_type,
      CONCERN_TYPES,
      { SPILL: 'grain_spill', SPILLED_GRAIN: 'grain_spill', PESTS: 'pest', RODENT: 'pest', INSECT: 'pest', GARBAGE: 'trash', WASTE: 'trash', LEAK: 'water', STANDING_WATER: 'water', CONTAMINATION: 'food_contamination', GMP: 'employee_gmp' },
      'other'
    ),
    description: clip(row.description, 4000) || `${text(row.concern_type) || 'Concern'} (no description in Forge 1.0)`,
    status,
    reported_at: isoOf(row.reported_at || row.created_at),
    resolution_note: status === 'resolved' || status === 'dismissed' ? `${status === 'dismissed' ? 'Dismissed' : 'Resolved'} in Forge 1.0.` : null,
    resolved_at: closed ? isoOf(row.updated_at || row.created_at) : null,
    created_at: isoOf(row.created_at),
    updated_at: isoOf(row.updated_at || row.created_at)
  }
}

/** What a 1.0 sanitation chemical is approved for, from its free-text intended use. */
export const sanitationChemicalPurpose = (value: unknown) => {
  const use = text(value).toLowerCase()

  if (/saniti[sz]/.test(use)) return 'sanitizer'
  if (/disinfect/.test(use)) return 'disinfectant'
  if (/degreas/.test(use)) return 'degreaser'
  if (/clean|deterg|soap/.test(use)) return 'cleaner'

  return 'other'
}

export const mapSanitationChemical = (row: Row) => ({
  purpose: sanitationChemicalPurpose(row.intended_use),
  concentration: clip(row.concentration, 120),
  application_method: clip(row.application_method, 200),
  contact_time: clip(row.contact_time, 120),
  food_contact_approved: yes(row.food_contact_approved),
  notes: clip(
    [
      text(row.intended_use) ? `Intended use: ${text(row.intended_use)}` : '',
      textList(row.approved_areas).length ? `Approved areas: ${textList(row.approved_areas).join(', ')}` : '',
      textList(row.ppe_required).length ? `PPE: ${textList(row.ppe_required).join(', ')}` : ''
    ]
      .filter(Boolean)
      .join('\n'),
    2000
  ),
  archived_at: archivedAt(row),
  created_at: isoOf(row.created_at),
  updated_at: isoOf(row.updated_at || row.created_at)
})

const plainName = (value: unknown) => text(value).toLowerCase().replace(/\s+/g, ' ')

/** The 2.0 chemical a 1.0 sanitation chemical is: the one product with its name (and maker, when both record one). */
export const matchSanitationChemical = (row: Row, catalog: Row[]) => {
  const name = plainName(row.name)
  const maker = plainName(row.manufacturer)
  const found = catalog.filter(item => plainName(item.product_name) === name && (!maker || !plainName(item.manufacturer) || plainName(item.manufacturer) === maker))

  return name && found.length === 1 ? String(found[0].id) : null
}

/** A 1.0 sanitation number, kept when 2.0 hasn't used it; otherwise the same with -1X-<id> (unique per 1.0 row). */
export const sanitationNumber = (value: unknown, sourceId: unknown, taken: Set<string>, fallback: string) => {
  const kept = text(value).slice(0, 40)

  if (kept && !taken.has(kept.toLowerCase())) return { number: kept, changed: false }

  return { number: `${kept || fallback}-1X-${text(sourceId).replace(/-/g, '').slice(0, 6).toUpperCase()}`, changed: !!kept }
}

/** 2.0's counters (kind, year, last value) at or past the copied numbers, so 2.0 doesn't hand one out again. */
export const sanitationCounters = (numbers: string[]) => {
  const high = new Map<string, number>()

  for (const value of numbers) {
    const match = /^([A-Z]+)-(\d{4})-(\d{1,9})$/.exec(text(value))

    if (!match) continue
    const key = `${match[1]}|${match[2]}`

    high.set(key, Math.max(high.get(key) || 0, Number(match[3])))
  }

  return [...high].map(([key, last]) => ({ kind: key.split('|')[0], year: Number(key.split('|')[1]), last }))
}

// ---------------------------------------------------------------------------
// Labels & Printing (port slice 32e): label templates and media, bridges, printers, routing, supplies, print history
// ---------------------------------------------------------------------------

const printText = (value: unknown, max: number) => text(value).slice(0, max) || null

const printInt = (value: unknown, min: number, max: number, fallback: number) => {
  const n = Number(value)

  return value !== null && value !== '' && Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : fallback
}

/** A size 2.0 keeps (inches, above 0 and up to 24, to the thousandth), else null. */
const printInches = (value: unknown) => {
  const n = Number(value)

  return value !== null && value !== '' && Number.isFinite(n) && n > 0 && n <= 24 ? Math.round(n * 1000) / 1000 : null
}

const printDpi = (value: unknown) => {
  const n = Number(value)

  return value !== null && value !== '' && Number.isInteger(n) && n >= 72 && n <= 1200 ? n : null
}

const printFlag = (value: unknown, fallback: boolean) => (typeof value === 'boolean' ? value : fallback)

const shortId = (value: unknown) => text(value).replace(/-/g, '').slice(0, 6).toUpperCase()

/**
 * A 1.0 template code as 2.0 takes it (letters, digits, dot, dash and underscore, up to 120): kept when 2.0 hasn't
 * used it, otherwise the same with -1X-<id>.
 */
export const labelTemplateCode = (value: unknown, sourceId: unknown, taken: { has: (code: string) => boolean }) => {
  const original = text(value)
  const cleaned = original.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 110) || 'LABEL'

  if (!taken.has(cleaned.toLowerCase())) return { code: cleaned, changed: cleaned !== original, taken: false }

  return { code: `${cleaned}-1X-${shortId(sourceId)}`, changed: true, taken: true }
}

/**
 * What each of a 1.0 template's versions is in 2.0, which keeps one published version and one draft: the newest
 * published one stays published and the newest draft a draft; every other version is archived.
 */
export const labelVersionStatuses = (versions: Row[]) => {
  const statuses = new Map<string, 'draft' | 'published' | 'archived'>()
  let published = false
  let draft = false

  for (const row of [...versions].sort((a, b) => Number(b.version) - Number(a.version))) {
    const status = text(row.status).toUpperCase()

    if (status === 'PUBLISHED' && !published) {
      published = true
      statuses.set(String(row.id), 'published')
    } else if (status === 'DRAFT' && !draft) {
      draft = true
      statuses.set(String(row.id), 'draft')
    } else statuses.set(String(row.id), 'archived')
  }

  return statuses
}

/**
 * A 1.0 template version: its size, DPI, layout (1.0's layout_json, which 2.0's renderer reads as it is) and its fields
 * (1.0 kept them as rows). A size 2.0 can't print (over 24 inches) leaves it out.
 */
export const mapLabelVersion = (row: Row, fieldRows: Row[]) => {
  const width = printInches(row.width_inches)
  const height = printInches(row.height_inches)

  if (!width || !height) return { skip: `its size (${text(row.width_inches) || '?'} × ${text(row.height_inches) || '?'} in) isn't one 2.0 prints (up to 24 inches)` }
  const notes: string[] = []
  const dpi = printDpi(row.dpi)

  if (!dpi) notes.push(`Its DPI (${text(row.dpi) || 'none'}) isn't one 2.0 prints at; it is 300.`)
  const layout = normalizeLayout(unwrapPayload(row.layout_json))

  if (JSON.stringify(layout).length > 250000) return { skip: 'its layout is larger than 2.0 keeps (250 KB)' }
  const seen = new Set<string>()
  const fields = normalizeFields(
    fieldRows.map(field => ({ key: text(field.field_key), type: field.field_type, label: field.label, required: field.required === true, defaultValue: field.default_value ?? undefined }))
  ).filter(field => !seen.has(field.key) && seen.add(field.key))

  if (fields.length < fieldRows.length) notes.push(`${fieldRows.length - fields.length} of its fields aren't kept: a key 2.0 doesn't take (letters, digits, . _ -), listed twice, or past 100 fields.`)

  return { version: { version: Number(row.version), width_in: width, height_in: height, dpi: dpi || 300, layout, fields }, notes }
}

/** A 1.0 media profile (label stock). */
export const mapPrintMedia = (row: Row) => {
  const width = printInches(row.width_inches)
  const height = printInches(row.height_inches)
  const name = printText(row.name, 300)

  if (!name) return { skip: 'it has no name' }
  if (!width || !height) return { skip: `its size (${text(row.width_inches) || '?'} × ${text(row.height_inches) || '?'} in) isn't one 2.0 keeps (up to 24 inches)` }
  const printableWidth = printInches(row.printable_width)
  const printableHeight = printInches(row.printable_height)
  const orientation = text(row.orientation).toLowerCase()

  return {
    media: {
      name,
      manufacturer: printText(row.manufacturer, 120) || 'Brady',
      printer_model: printText(row.printer_model, 120) || 'i4311',
      part_number: printText(row.part_number, 120),
      width_in: width,
      height_in: height,
      continuous: printFlag(row.continuous, false),
      die_cut: printFlag(row.die_cut, true),
      printable_width_in: printableWidth && printableWidth <= width ? printableWidth : null,
      printable_height_in: printableHeight && printableHeight <= height ? printableHeight : null,
      orientation: ['portrait', 'landscape'].includes(orientation) ? orientation : null
    }
  }
}

/**
 * A 1.0 printer bridge. It stays paired: 1.0 kept its access token as the plain SHA-256, as 2.0 does. It is offline
 * until it reaches 2.0 (its server address is changed to 2.0's). One that never finished pairing isn't copied.
 */
export const mapPrintBridge = (row: Row) => {
  const status = text(row.status).toUpperCase()
  const deviceId = printText(row.device_id, 300)

  if (status === 'PAIRING') return { skip: 'it never finished pairing in 1.0 (pair it in 2.0)' }
  if (!deviceId) return { skip: 'it has no device id' }
  const notes: string[] = []
  const hash = text(row.access_token_hash).toLowerCase()
  const paired = /^[0-9a-f]{64}$/.test(hash)

  if (!paired) notes.push("1.0's copy of its access token isn't a SHA-256 2.0 can check: pair it again in 2.0.")

  return {
    bridge: {
      name: printText(row.name, 200) || printText(row.computer_name, 200) || 'Printer bridge',
      device_id: deviceId,
      status: status === 'DISABLED' ? 'DISABLED' : 'OFFLINE',
      enabled: printFlag(row.enabled, true),
      access_token_hash: paired ? hash : null,
      computer_name: printText(row.computer_name, 300),
      os_version: printText(row.os_version, 300),
      bridge_version: printText(row.bridge_version, 64),
      registered_at: row.registered_at || null,
      last_seen_at: row.last_seen_at || null
    },
    notes
  }
}

/** Printer settings 1.0 kept that 2.0 has no place for (the printer's own driver settings apply). */
const PRINTER_PROFILE_EXTRAS: [string, string][] = [
  ['darkness', 'darkness'],
  ['speed', 'speed'],
  ['x_offset', 'horizontal offset'],
  ['y_offset', 'vertical offset'],
  ['default_cut_mode', 'cut mode'],
  ['default_orientation', 'orientation'],
  ['preferred_transport', 'preferred transport']
]

/**
 * A 1.0 printer, with its printer profile (1.0 industrial_printer_profiles): the profile's DPI is the printer's. It
 * comes across offline and not ready: the bridge reports its state when it reaches 2.0.
 */
export const mapPrinter = (row: Row, profile: Row | null) => {
  const notes: string[] = []
  const bluetooth = text(row.transport_type).toUpperCase() === 'BRADY_WEB_BLUETOOTH'
  const device = [row.device_identifier, row.windows_queue_name, row.bluetooth_saved_id, row.bluetooth_device_id, row.name].map(value => text(value)).find(Boolean) || text(row.id)
  const dpi = printDpi(profile?.dpi) || printDpi(row.dpi)
  const extras = PRINTER_PROFILE_EXTRAS.filter(([key]) => profile && text(profile[key]) !== '').map(([, label]) => label)
  const copies = profile ? Number(profile.default_copies) : 1

  if (extras.length || (Number.isFinite(copies) && copies > 1)) notes.push(`Its 1.0 print settings aren't kept (2.0 has no place for them): ${[...extras, ...(copies > 1 ? [`${copies} copies by default`] : [])].join(', ')}.`)
  if (row.division_id || row.department_id) notes.push("Its division or department isn't kept: 2.0 places printers by location.")
  if (!dpi && (row.dpi != null || profile?.dpi != null)) notes.push('Its DPI isn\'t one 2.0 prints at; it is 300.')
  const battery = Number(row.battery_percent)

  return {
    printer: {
      device_identifier: device.slice(0, 500),
      name: printText(row.name, 300) || printText(row.display_name, 300) || 'Printer',
      display_name: printText(row.display_name, 300),
      manufacturer: printText(row.manufacturer, 120),
      model: printText(row.model, 200),
      serial_number: printText(row.serial_number, 120),
      connection_type: printText(row.connection_type, 32),
      transport_type: printText(row.transport_type, 64) || (bluetooth ? 'BRADY_WEB_BLUETOOTH' : 'WINDOWS_SPOOLER'),
      windows_queue_name: printText(row.windows_queue_name, 500),
      bluetooth_device_id: printText(row.bluetooth_device_id, 500),
      bluetooth_saved_id: printText(row.bluetooth_saved_id, 500),
      dpi: dpi || 300,
      max_print_width_in: Number(row.max_print_width_inches) > 0 ? Math.round(Number(row.max_print_width_inches) * 1000) / 1000 : null,
      supports_bitmap: printFlag(row.supports_bitmap, true),
      supports_cut: printFlag(row.supports_cut, false),
      supports_feed: printFlag(row.supports_feed, true),
      supports_multiple_copies: printFlag(row.supports_multiple_copies, true),
      ribbon_ok: typeof row.ribbon_ok === 'boolean' ? row.ribbon_ok : null,
      media_ok: typeof row.media_ok === 'boolean' ? row.media_ok : null,
      battery_percent: row.battery_percent != null && Number.isFinite(battery) ? Math.min(100, Math.max(0, Math.round(battery))) : null,
      supply_name: printText(row.supply_name, 200),
      last_health_at: row.last_health_at || null,
      last_seen_at: row.last_seen_at || null,
      enabled: printFlag(row.enabled, true),
      is_default: row.is_default === true
    },
    bluetooth: bluetooth || (!row.bridge_id && !!text(row.bluetooth_saved_id)),
    notes
  }
}

/** A 1.0 group's printers in the order 2.0 tries them: the primary first, then by 1.0's order. */
export const printerGroupOrder = (members: Row[]) =>
  [...members]
    .sort(
      (a, b) =>
        Number(b.is_primary === true) - Number(a.is_primary === true) ||
        Number(a.sort_order || 0) - Number(b.sort_order || 0) ||
        text(a.created_at).localeCompare(text(b.created_at)) ||
        text(a.id).localeCompare(text(b.id))
    )
    .map(row => String(row.printer_id))
    .filter((id, index, list) => list.indexOf(id) === index)
    .slice(0, 50)

/** 2.0 tries a group's printers in order and takes the first one available. */
export const printerGroupStrategyNote = (strategy: unknown) => {
  const value = text(strategy).toUpperCase()

  return !value || ['PRIMARY_FAILOVER', 'FIRST_AVAILABLE'].includes(value)
    ? null
    : `It was ${value.toLowerCase().replace(/_/g, ' ')} in 1.0; 2.0 tries a group's printers in order and uses the first one available.`
}

const UUID_TEXT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** A 1.0 routing rule: its conditions (site, department, module, record type) and where it sends labels. */
export const mapPrintRoutingRule = (row: Row) => {
  const conditions = unwrapPayload(row.conditions_json)
  const action = unwrapPayload(row.action_json)
  const id = (value: unknown) => (UUID_TEXT.test(text(value)) ? text(value).toLowerCase() : null)

  return {
    name: printText(row.name, 200) || 'Routing rule',
    priority: printInt(row.priority, 0, 1000, 100),
    enabled: printFlag(row.enabled, true),
    siteId: id(conditions.locationId),
    departmentId: id(conditions.divisionId),
    module: printText(conditions.module, 64),
    recordType: printText(conditions.recordType, 64),
    printerId: id(action.printerId),
    groupId: id(action.printerGroupId)
  }
}

export const PRINT_SUPPLY_TYPES = ['PAPER', 'LABELS', 'RIBBON', 'TONER', 'INK', 'CARDS', 'SPECIALTY_MEDIA', 'OTHER']

/** A 1.0 print supply, at the level 1.0 last counted. The people it alerts are 1.0 user ids (alertUsers). */
export const mapPrintSupply = (row: Row) => {
  const notes: string[] = []
  const type = text(row.supply_type).toUpperCase() || 'LABELS'
  const warning = printInt(row.warning_threshold, 0, 10000000, 50)
  let critical = printInt(row.critical_threshold, 0, 10000000, 15)

  if (!PRINT_SUPPLY_TYPES.includes(type)) notes.push(`Its type (${text(row.supply_type)}) isn't one 2.0 has; it is "other".`)
  if (critical > warning) {
    notes.push(`Its critical level (${critical}) was above its low level (${warning}); 2.0 needs it at or below, so it is ${warning}.`)
    critical = warning
  }

  return {
    supply: {
      supply_type: PRINT_SUPPLY_TYPES.includes(type) ? type : 'OTHER',
      name: printText(row.name, 200) || 'Print supply',
      sku: printText(row.sku, 120),
      unit: printText(row.unit, 64) || 'labels',
      starting_quantity: printInt(row.starting_quantity, 0, 10000000, 0),
      estimated_remaining: printInt(row.estimated_remaining, 0, 10000000, 0),
      units_consumed: printInt(row.units_consumed, 0, Number.MAX_SAFE_INTEGER, 0),
      warning_threshold: warning,
      critical_threshold: critical,
      enabled: printFlag(row.enabled, true),
      last_replaced_at: row.last_replaced_at || null
    },
    alertUsers: [...new Set(jsonList(row.alert_user_ids).map(value => text(value)).filter(Boolean))].slice(0, 50),
    notes
  }
}

const PRINT_JOB_FINAL = ['COMPLETED', 'SENT_TO_PRINTER', 'FAILED', 'CANCELLED', 'EXPIRED']

/**
 * A 1.0 print job, as history. 2.0 never prints a copied job: one 1.0 hadn't finished is expired, saying what it was.
 * 1.0 didn't keep the values a label was printed with, only its rendered label (legacy_artifact_key, read where 1.0
 * stored it). Sizes 1.0 left out are its template version's.
 */
export const mapPrintJob = (row: Row, { template, version }: { template?: Row | null; version?: Row | null } = {}) => {
  const status = text(row.status).toUpperCase()
  const finished = PRINT_JOB_FINAL.includes(status)
  const created = text(row.created_at)
  const orientation = text(row.orientation).toUpperCase()
  const sha = text(row.artifact_sha256).toLowerCase()
  const moduleKey = printText(row.module, 64)
  const expires = row.expires_at || (Number.isFinite(Date.parse(created)) ? new Date(Date.parse(created) + 86400000).toISOString() : null)

  return {
    job: {
      label_name: printText(template?.name, 300) || (moduleKey ? `${moduleKey} label` : 'Label from Forge 1.0'),
      width_in: printInches(row.width_inches) || printInches(version?.width_inches) || 4,
      height_in: printInches(row.height_inches) || printInches(version?.height_inches) || 2,
      dpi: printDpi(row.dpi) || printDpi(version?.dpi) || 300,
      copies: printInt(row.copies, 1, 100, 1),
      orientation: ['PORTRAIT', 'LANDSCAPE'].includes(orientation) ? orientation : 'AUTO',
      priority: printInt(row.priority, -10, 10, 0),
      status: finished ? status : 'EXPIRED',
      artifact_type: text(row.artifact_type).toUpperCase() === 'PDF' ? 'PDF' : 'PNG',
      artifact_sha256: /^[0-9a-f]{64}$/.test(sha) ? sha : null,
      legacy_artifact_key: printText(row.artifact_storage_key, 1024),
      source_module: moduleKey,
      record_type: printText(row.record_type, 64),
      reprint_reason: printText(row.reprint_reason, 1000),
      error_code: finished ? printText(row.error_code, 120) : 'NOT_FINISHED_IN_1X',
      error_message: finished
        ? printText(row.error_message, 2000)
        : `It was ${status ? status.toLowerCase().replace(/_/g, ' ') : 'not finished'} in Forge 1.0 when it was copied to 2.0, so 2.0 doesn't print it.`,
      created_at: row.created_at || null,
      queued_at: row.queued_at || row.created_at || null,
      expires_at: expires,
      delivered_at: row.delivered_at || null,
      received_at: row.received_at || null,
      started_at: row.started_at || null,
      completed_at: row.completed_at || null,
      failed_at: row.failed_at || null
    },
    unfinished: finished ? null : status || 'UNKNOWN'
  }
}

/** One event of a 1.0 print job (2.0's events are append-only, as 1.0's). */
export const mapPrintJobEvent = (row: Row) => {
  const source = text(row.source).toLowerCase()
  const metadata = unwrapPayload(row.metadata_json)

  return {
    event: printText(row.event, 120) || 'event',
    status: printText(row.status, 64),
    message: printText(row.message, 2000),
    source: ['user', 'bridge', 'system'].includes(source) ? source : 'system',
    metadata: JSON.stringify(metadata).length <= 12000 ? metadata : { truncated: true },
    created_at: row.created_at || null
  }
}

/** A 1.0 print batch. Its counts and status follow its jobs in 2.0. */
export const mapPrintBatch = (row: Row) => ({
  name: printText(row.name, 300) || 'Batch from Forge 1.0',
  copies_per_item: printInt(row.copies_per_item, 1, 100, 1),
  stop_on_fail: printFlag(row.stop_on_fail, true),
  created_at: row.created_at || null,
  finished_at: row.completed_at || null
})

// ---------------------------------------------------------------------------
// Calendar (port slice 31c): categories, events and reminders
// ---------------------------------------------------------------------------

const CALENDAR_DEFAULT_COLOR = '#696cff'
const CALENDAR_DAY_MS = 86_400_000
const CALENDAR_MAX_EVENT_MS = 366 * CALENDAR_DAY_MS

/** A 1.0 category color as 2.0 keeps it (#rrggbb, lower case); #rgb is widened. Anything else falls back to 1.0's default. */
export const calendarColor = (value: unknown) => {
  const raw = text(value).toLowerCase()

  if (/^#[0-9a-f]{6}$/.test(raw)) return { color: raw, changed: false }
  if (/^#[0-9a-f]{3}$/.test(raw)) return { color: '#' + [...raw.slice(1)].map(c => c + c).join(''), changed: false }

  return { color: CALENDAR_DEFAULT_COLOR, changed: true }
}

/** A 1.0 calendar category. Archived ones aren't copied (2.0 lists only active categories); null for those and nameless ones. */
export const mapCalendarCategory = (row: Row) => {
  const name = text(row.name).slice(0, 120)

  if (!name || row.archived_at) return null
  const notes: string[] = []
  const color = calendarColor(row.color)

  if (color.changed) notes.push(`Its color "${text(row.color)}" isn't one 2.0 reads; it has 1.0's default color.`)
  const order = Math.round(Number(row.sort_order))

  return {
    category: { name, color: color.color, sort_order: Number.isFinite(order) ? Math.min(10000, Math.max(0, order)) : 100, created_at: isoOf(row.created_at), updated_at: isoOf(row.updated_at || row.created_at) },
    notes
  }
}

const calendarRepeat = (rule: unknown) => {
  const found = /FREQ=(DAILY|WEEKLY|MONTHLY)/.exec(text(rule).toUpperCase())

  return found ? (found[1].toLowerCase() as 'daily' | 'weekly' | 'monthly') : 'none'
}

/**
 * A 1.0 calendar event in 2.0's terms, in the company's time zone. 1.0's "all day" was a flag on whatever times were
 * typed, so an all-day event runs from local midnight on its first day to local midnight after its last, as 2.0 keeps
 * them. A cancelled one (status CANCELLED, or archived) is copied cancelled. `{ error }` when it can't be copied.
 */
export const mapCalendarEvent = (row: Row, timeZone: string) => {
  const notes: string[] = []
  const start = new Date(String(row.starts_at || ''))
  let end = new Date(String(row.ends_at || row.starts_at || ''))

  if (Number.isNaN(start.getTime())) return { error: "it has no start time 1.0's calendar could read" }
  if (Number.isNaN(end.getTime()) || end < start) {
    notes.push('Its end was before its start; it ends when it starts.')
    end = start
  }

  const allDay = Boolean(row.all_day)
  let startsAt = start
  let endsAt = end

  if (allDay) {
    const firstDay = calendarDayOf(start, timeZone)
    const lastDay = end > start ? calendarDayOf(new Date(end.getTime() - 1), timeZone) : firstDay

    startsAt = calendarStartOfDay(firstDay, timeZone)
    endsAt = calendarStartOfDay(calendarAddDays(lastDay < firstDay ? firstDay : lastDay, 1), timeZone)
  }

  if (endsAt.getTime() - startsAt.getTime() > CALENDAR_MAX_EVENT_MS) {
    notes.push('It ran over 366 days, the longest 2.0 has; it ends 366 days after it starts.')
    endsAt = allDay ? calendarStartOfDay(calendarAddDays(calendarDayOf(startsAt, timeZone), 366), timeZone) : new Date(startsAt.getTime() + CALENDAR_MAX_EVENT_MS)
  }

  const repeat = calendarRepeat(row.recurrence_rule)

  if (text(row.recurrence_rule) && repeat === 'none') notes.push(`Its repeat "${text(row.recurrence_rule)}" isn't daily, weekly or monthly; it is copied as happening once.`)
  let until = repeat !== 'none' && row.recurrence_until ? calendarDayOf(new Date(String(row.recurrence_until)), timeZone) : null
  const firstDay = calendarDayOf(startsAt, timeZone)

  if (until && until < firstDay) until = firstDay
  const count = repeat !== 'none' && row.recurrence_count != null && Number.isFinite(Number(row.recurrence_count)) ? Math.min(366, Math.max(1, Math.round(Number(row.recurrence_count)))) : null
  const title = text(row.title) || 'Event from Forge 1.0'
  const description = text(row.description)

  if (title.length > 500) notes.push("Its title was longer than 2.0's 500 characters; the rest is cut.")
  if (description.length > 5000) notes.push("Its description was longer than 2.0's 5,000 characters; the rest is cut.")
  const cancelled = Boolean(row.archived_at) || text(row.status).toUpperCase() === 'CANCELLED'

  return {
    event: {
      title: title.slice(0, 500),
      description: description.slice(0, 5000) || null,
      starts_at: startsAt.toISOString(),
      ends_at: endsAt.toISOString(),
      all_day: allDay,
      repeat,
      repeat_until: until,
      repeat_count: count,
      created_at: isoOf(row.created_at),
      archived_at: cancelled ? isoOf(row.archived_at || row.updated_at || row.created_at) : null
    },
    cancelled,
    notes
  }
}

const REMINDER_CHANNELS: Record<string, 'in_app' | 'email' | 'both'> = { IN_APP: 'in_app', EMAIL: 'email', BOTH: 'both' }

/**
 * A 1.0 reminder in 2.0's terms. 1.0 kept one time for each. A pending reminder on an event becomes one "before" the
 * event, by the minutes between them, so it goes off before each time the event happens and moves with it, as 2.0's
 * do; a pending one whose time has passed (1.0 would have sent it the next time someone opened the reminders) is
 * copied cancelled rather than sent late. `event` is the copied event's 2.0 timing and whether it was cancelled.
 */
export const mapCalendarReminder = (
  row: Row,
  { event, timeZone, now, hasTask }: { event: (Parameters<typeof calendarNextReminder>[0] & { cancelled: boolean }) | null; timeZone: string; now: Date; hasTask: boolean }
) => {
  const notes: string[] = []
  const remindAt = new Date(String(row.remind_at || ''))

  if (Number.isNaN(remindAt.getTime())) return { error: 'it has no time 1.0 could read' }
  const channelKey = text(row.channel).toUpperCase()
  const channel = REMINDER_CHANNELS[channelKey] || 'in_app'

  if (!REMINDER_CHANNELS[channelKey]) notes.push(`Its channel "${text(row.channel)}" isn't one 2.0 has; it reminds in the app.`)
  let title = text(row.title) || null

  if (title && title.length > 200) {
    notes.push("Its title was longer than 2.0's 200 characters; the rest is cut.")
    title = title.slice(0, 200)
  }

  if (!event && !title) title = hasTask ? 'Task reminder from Forge 1.0' : 'Reminder from Forge 1.0'
  const status = row.archived_at ? 'CANCELLED' : text(row.status).toUpperCase() || 'PENDING'
  const cancelledAt = isoOf(row.archived_at || row.updated_at || row.created_at)
  const base = { title, channel, created_at: isoOf(row.created_at) }

  if (status === 'SENT') return { reminder: { ...base, kind: 'at', next_at: remindAt.toISOString(), status: 'sent', sent_count: 1, last_sent_at: isoOf(row.sent_at || row.updated_at) || remindAt.toISOString() }, notes }
  if (status !== 'PENDING') return { reminder: { ...base, kind: 'at', next_at: remindAt.toISOString(), status: 'cancelled', cancelled_at: cancelledAt }, notes }

  if (event && event.cancelled) {
    notes.push('Its event was cancelled in 1.0; the reminder is copied cancelled.')

    return { reminder: { ...base, kind: 'at', next_at: remindAt.toISOString(), status: 'cancelled', cancelled_at: cancelledAt }, notes }
  }

  const minutes = event ? Math.round((new Date(event.starts_at).getTime() - remindAt.getTime()) / 60000) : null

  if (event && minutes !== null && minutes >= 0 && minutes <= 525600) {
    const next = calendarNextReminder(event, minutes, now, timeZone)

    if (next) return { reminder: { ...base, title: null, kind: 'before', offset_minutes: minutes, next_at: next.next_at, occurrence_at: next.occurrence_at, status: 'pending' }, notes }
    notes.push("Its event won't happen again; the reminder is copied cancelled.")

    return { reminder: { ...base, kind: 'at', next_at: remindAt.toISOString(), status: 'cancelled', cancelled_at: now.toISOString() }, notes }
  }

  if (remindAt <= now) {
    notes.push("Its time had passed and 1.0 hadn't sent it; it is copied cancelled rather than sent late.")

    return { reminder: { ...base, kind: 'at', next_at: remindAt.toISOString(), status: 'cancelled', cancelled_at: now.toISOString() }, notes }
  }

  return { reminder: { ...base, kind: 'at', next_at: remindAt.toISOString(), status: 'pending' }, notes }
}

// ---------------------------------------------------------------------------
// Workers' comp (port slice 34): claims and what hangs off them
// ---------------------------------------------------------------------------
//
// Read as 1.0's screens read them (legacy/forge-platform/apps/platform-api/src/modules/industrial):
// workers-comp-helpers.ts hydrateWorkersCompFromSource, wc-restrictions-accommodations.ts and
// workers-comp-forms.service.ts. Notes never repeat what a claim, restriction, visit or form says: they are kept in
// the run's report, which people without medical access may read.

const lines = (...parts: unknown[]) => {
  const kept: string[] = []

  for (const part of parts) {
    const value = text(part)

    if (value && !kept.includes(value)) kept.push(value)
  }

  return kept.join('\n') || null
}

/** The first of these that is a real date, as YYYY-MM-DD. */
const firstDay = (...values: unknown[]) => {
  for (const value of values) {
    const day = asDate(value)

    if (day) return day
  }

  return null
}

const isLiveStatus = (value: unknown) => ['', 'ACTIVE', 'OPEN'].includes(text(value).toUpperCase())

/** A 1.0 insurance carrier. 1.0 kept its contact details in one free-form object. Null when it has no name. */
export const mapWcCarrier = (row: Row) => {
  const name = cleanName(row.name)

  if (!name) return null
  const contact = { ...unwrapPayload(row.source_payload), ...unwrapPayload(row.contact) }

  return {
    name,
    policy_number: firstText(contact, ['policyNumber', 'policy_number', 'policy']) || null,
    // The payload also carries the carrier's own name.
    contact_name: [contact.contactName, contact.adjuster, contact.adjusterName, contact.name].map(cleanName).find(value => value && nameKey(value) !== nameKey(name)) || null,
    phone: firstText(contact, ['phone', 'phoneNumber', 'telephone']) || null,
    email: firstText(contact, ['email', 'emailAddress']) || null,
    claims_address: firstText(contact, ['claimsAddress', 'address', 'mailingAddress']) || null,
    is_active: !row.archived_at && isLiveStatus(row.status),
    created_at: isoOf(row.created_at)
  }
}

const WC_SEVERITY_FROM: Record<string, string> = {
  minor: 'minor',
  first_aid: 'minor',
  moderate: 'moderate',
  medical_only: 'moderate',
  medical_treatment: 'moderate',
  restricted: 'restricted',
  restricted_duty: 'restricted',
  lost_time: 'lost_time',
  fatality: 'fatality',
  fatal: 'fatality',
  death: 'fatality'
}

/** 1.0's workflow stage, read as its case page reads it. */
export const wcStage = (raw: unknown) => {
  const stage = lowerKey(raw)

  if (!stage || stage === 'reported' || stage === 'intake') return 'intake'
  if (stage === 'closed') return 'closed'
  if (stage.includes('medical') && stage.includes('review')) return 'medical_review'
  if (stage.includes('treat')) return 'treatment'
  if (stage.includes('return') || stage.includes('rtw')) return 'return_to_work'
  if (stage.includes('claim')) return 'claim_admin'
  if (stage.includes('invest')) return 'investigation'

  return null
}

const SELF_PAY = /^(self[\s-]*(pay|paid|insured|insurance|funded)|no carrier|none|n\/?a)$/i

/** A 1.0 case number that is 1.0's or 2.0's own (WC-2025-0007), not a number an insurer gave the claim. */
const OWN_CASE_NUMBER = /^WC-\d{4}-\d+$/i

export type WcCaseContext = { today: string; personName: string | null; incidentDate: string | null; locationName: string | null }

/**
 * A 1.0 claim in 2.0's terms, with what the copy resolves against other records (person, carrier, OSHA case) beside it.
 * What was saved on the case wins over what its import carried, except the stage, as in 1.0.
 */
export const mapWcCase = (row: Row, { today, personName, incidentDate, locationName }: WcCaseContext) => {
  const notes: string[] = []
  const payload = unwrapPayload(row.source_payload)
  const claim = record(payload.claim) || {}
  const employee = record(payload.employee) || {}
  const intake = record(payload.intake) || {}
  const next = record(payload.nextAction) || {}
  const saved = unwrapPayload(row.claim_summary)
  const adjusters = [saved, claim].map(source => record(jsonList(source.adjusters)[0]) || {})
  const pick = (...values: unknown[]) => values.map(text).find(Boolean) || ''

  // Dates: when it happened, and when it was reported (never before it happened, never in the future).
  const injuries = [saved.dateOfInjury, intake.incidentDate, claim.dateOfInjury].map(asDate).filter((day): day is string => Boolean(day))
  const reported = firstDay(intake.reportedDate, row.reported_at)
  let injury = injuries.find(day => day <= today) || null

  if (!injury) {
    injury = [incidentDate, reported, dayOf(row.created_at)].find(day => day && day <= today) || today
    notes.push(`${injuries.length ? 'Its injury date is in the future' : 'It has no injury date'}; copied with ${injury === incidentDate ? "its incident's date" : injury === reported ? 'the day it was reported' : 'the day it was added'} (${injury}).`)
  }

  let reportedDate = reported

  if (reportedDate && (reportedDate < injury || reportedDate > today)) {
    notes.push(`It was reported ${reportedDate < injury ? 'before its injury date' : 'in the future'} in 1.0; copied without the reported date.`)
    reportedDate = null
  }

  // Status and stage: 2.0's closed cases are in the closed stage, and the other way round.
  const rawStage = pick(payload.workflowStage, row.workflow_stage)
  let stage = wcStage(rawStage)

  if (!stage) {
    notes.push(`Its stage "${rawStage}" isn't one 2.0 has; copied in intake.`)
    stage = 'intake'
  }

  const rawStatus = text(row.status).toUpperCase()
  const closed = rawStatus === 'CLOSED' || stage === 'closed'
  const archived = Boolean(row.archived_at) || rawStatus === 'ARCHIVED'

  if (closed) stage = 'closed'

  const rawSeverity = pick(row.severity, payload.severity)
  const severity = WC_SEVERITY_FROM[lowerKey(rawSeverity)] || null

  if (rawSeverity && !severity) notes.push(`Its severity "${rawSeverity}" isn't one 2.0 has; copied without one.`)

  const workerName = cleanName(personName || pick(payload.workerName, employee.employeeName, employee.name))

  if (!workerName) notes.push('It names nobody; copied as "Unknown employee".')

  // Its number. 1.0 kept one number for the case and the claim, so an insurer's number is both.
  const sourceNumber = pick(row.case_number, saved.claimNumber, claim.claimNumber, payload.caseNumber).slice(0, 80)
  const claimNumber = [saved.claimNumber, claim.claimNumber, row.case_number].map(text).find(value => value && !OWN_CASE_NUMBER.test(value)) || null

  const carrierName = cleanName(pick(saved.carrierName, claim.carrierName))
  const place = pick(payload.locationText, intake.exactLocation, payload.site)
  const priority = lowerKey(next.priority)
  const label = lines(next.label)
  const due = asDate(next.dueDate)
  const days = (column: unknown, value: unknown) => {
    const count = asInt(column) ?? asInt(value)

    return count !== null && count >= 0 ? count : null
  }

  const oshaOutcome = lowerKey(payload.oshaCaseOutcome)

  return {
    wcCase: {
      employee_name: workerName || 'Unknown employee',
      injury_date: injury,
      reported_date: reportedDate,
      status: archived ? 'archived' : closed ? 'closed' : 'active',
      stage,
      severity,
      claim_number: claimNumber,
      adjuster_name: pick(saved.adjusterName, saved.adjuster, adjusters[0].name, claim.adjusterName, claim.adjuster, adjusters[1].name) || null,
      adjuster_phone: pick(saved.adjusterPhone, adjusters[0].phone, claim.adjusterPhone, adjusters[1].phone) || null,
      adjuster_email: pick(saved.adjusterEmail, adjusters[0].email, claim.adjusterEmail, adjusters[1].email) || null,
      body_parts: pick(saved.bodyParts, saved.bodyPart, [text(intake.bodyPart), text(intake.bodySide)].filter(Boolean).join(' '), claim.bodyParts, claim.bodyPart) || null,
      claim_notes: lines(
        saved.notes,
        pick(payload.notes, intake.injuryNarrative, claim.notes),
        place && nameKey(place) !== nameKey(locationName) ? `Place in Forge 1.0: ${place}` : ''
      ),
      next_action_label: label ? (text(next.owner) ? `${label} (${text(next.owner)})` : label) : due ? 'Follow up' : null,
      next_action_due: due,
      next_action_priority: label || due ? (['high', 'medium', 'low'].includes(priority) ? priority : ['urgent', 'critical'].includes(priority) ? 'high' : 'medium') : null,
      closed_at: closed ? isoOf(row.updated_at || row.created_at) : null,
      created_at: isoOf(row.created_at)
    },
    archived,
    sourceNumber,
    workerName,
    carrier: { id: pick(saved.carrierId, claim.carrierId), name: SELF_PAY.test(carrierName) ? '' : carrierName, selfPay: SELF_PAY.test(carrierName) && !/^(none|n\/?a)$/i.test(carrierName) },
    osha: {
      recordable: asBool(payload.oshaRecordable) === true,
      privacy: asBool(payload.oshaPrivacyCase) === true || payload.privacyCase === true,
      caseId: text(payload.oshaCaseId),
      type: CASE_TYPES[Number(text(payload.oshaIllnessCategory) || 1) - 1] || 'injury',
      outcome: ['death', 'days_away', 'job_transfer_restriction', 'other_recordable'].includes(oshaOutcome) ? oshaOutcome : null
    },
    lostTime: { start: firstDay(saved.lostTimeStart, claim.lostTimeStart), end: firstDay(saved.lostTimeEnd, claim.lostTimeEnd) },
    typedDays: { away: days(row.days_away, payload.daysAway), restricted: days(row.restricted_days, payload.restrictedDays) },
    notes
  }
}

const WC_WORK_STATUS_FROM: Record<string, string> = {
  full_duty: 'full_duty',
  returned: 'full_duty',
  returned_to_work: 'full_duty',
  restricted: 'restricted',
  restricted_duty: 'restricted',
  light_duty: 'restricted',
  modified_duty: 'restricted',
  transitional_duty: 'restricted',
  lost_time: 'off_work',
  off_work: 'off_work'
}

export type WcPeriod = { sourceId: string; work_status: string; start_date: string; end_date: string | null; notes: string | null; created_at: string | null; author: string }

/** A 1.0 work status entry. 1.0 also had "No Change" and "N/A", which say nothing about days: `{ error }`. */
export const mapWcPeriod = (row: Row, injuryDate: string) => {
  const notes: string[] = []
  const status = WC_WORK_STATUS_FROM[lowerKey(row.status)]

  if (!status) return { error: `its status "${text(row.status)}" isn't a work status in 2.0` }
  let start = asDate(row.start_date)

  if (!start) {
    start = dayOf(row.created_at) || injuryDate
    notes.push(`It had no start date; it starts the day it was added (${start}).`)
  }

  let end = asDate(row.end_date)

  if (end && end < start) {
    notes.push('Its end was before its start; it ends the day it starts.')
    end = start
  }

  if (end && end < injuryDate) return { error: 'it ended before the injury date' }

  if (start < injuryDate) {
    notes.push('It started before the injury date; it starts on the injury date.')
    start = injuryDate
  }

  return {
    period: { sourceId: String(row.id), work_status: status, start_date: start, end_date: end, notes: text(row.notes) || null, created_at: isoOf(row.created_at), author: authorOf(row) } as WcPeriod,
    notes
  }
}

/** Who wrote a 1.0 work status, visit or weekly note: the column, else what an older one kept in its payload. */
const authorOf = (row: Row) => text(row.created_by_user_id) || text(unwrapPayload(row.source_payload).createdByUserId)

const laterEnd = (a: string | null, b: string | null) => a === null || (b !== null && a > b)

/**
 * 1.0 let work statuses overlap; 2.0 has one status a day. The one that starts later (entered later, on the same day)
 * holds for its days: the earlier one stops the day before and, when it had an end past the later one's, carries on
 * after it. One with no end is over once a later one starts. `replaced` lists the ones left with no days.
 */
export const settleWcPeriods = (periods: WcPeriod[]) => {
  const ordered = [...periods].sort((a, b) => a.start_date.localeCompare(b.start_date) || String(a.created_at).localeCompare(String(b.created_at)) || a.sourceId.localeCompare(b.sourceId))
  let settled: WcPeriod[] = []
  const trimmed = new Set<string>()

  for (const period of ordered) {
    const kept: WcPeriod[] = []

    for (const earlier of settled) {
      const apart = (earlier.end_date !== null && earlier.end_date < period.start_date) || (period.end_date !== null && period.end_date < earlier.start_date)

      if (apart) {
        kept.push(earlier)
        continue
      }

      trimmed.add(earlier.sourceId)
      if (earlier.start_date < period.start_date) kept.push({ ...earlier, end_date: addDaysIso(period.start_date, -1) })
      if (earlier.end_date !== null && period.end_date !== null && laterEnd(earlier.end_date, period.end_date)) kept.push({ ...earlier, start_date: addDaysIso(period.end_date, 1) })
    }

    settled = [...kept, period]
  }

  settled.sort((a, b) => a.start_date.localeCompare(b.start_date))
  const present = new Set(settled.map(period => period.sourceId))
  const replaced = periods.filter(period => !present.has(period.sourceId)).map(period => period.sourceId)

  return { periods: settled, trimmed: [...trimmed].filter(id => present.has(id)), replaced }
}

const pickKnown = (value: unknown, known: readonly string[]) => (known.includes(text(value)) ? text(value) : null)
const pickKnownList = (value: unknown, known: readonly string[]) => [...new Set(jsonList(value).map(text).filter(item => known.includes(item)))]

/** The accommodations checklist 1.0 kept in a restriction's or visit's payload (older ones at its root), or null. */
const wcAccommodations = (payload: Row) => record(payload.accommodations) || (['standWalk', 'sit', 'liftingLevel', 'upperExtremities'].some(key => payload[key] != null) ? payload : null)

/** A 1.0 restriction. The parts of 1.0's checklist 2.0 has no field for are added to its description. */
export const mapWcRestriction = (row: Row, injuryDate: string) => {
  const notes: string[] = []
  const list = wcAccommodations(unwrapPayload(row.source_payload)) || {}
  const start = firstDay(row.start_date, list.transitionalEffectiveDate) || dayOf(row.created_at) || injuryDate
  let end = asDate(row.end_date)

  if (!asDate(row.start_date)) notes.push(`It had no start date; it starts ${asDate(list.transitionalEffectiveDate) ? 'on its transitional duty date' : 'the day it was added'} (${start}).`)

  if (end && end < start) {
    notes.push('Its end was before its start; it ends the day it starts.')
    end = start
  }

  const rawLimit = text(list.pushPullLimitLbs)
  const limit = /^\d+(\.\d+)?\s*(lbs?\.?|pounds)?$/i.test(rawLimit) ? Math.round(parseFloat(rawLimit)) : null
  const keptLimit = limit !== null && limit <= 500 ? limit : null
  const hours = asInt(list.transitionalHours)
  const notApplicable = asBool(list.transitionalNotApplicable) === true
  const injured = [...jsonList(list.injurySides).map(text), ...jsonList(list.injuryParts).map(text), text(list.injuryOther)].filter(Boolean)

  return {
    restriction: {
      start_date: start,
      end_date: end,
      status: isLiveStatus(row.status) ? 'active' : 'lifted',
      stand_walk_hours: pickKnown(list.standWalk, WC_STAND_WALK_OPTIONS),
      sit_hours: pickKnown(list.sit, WC_SIT_OPTIONS),
      lifting_level: pickKnown(list.liftingLevel, WC_LIFTING_OPTIONS),
      upper_extremity: pickKnownList(list.upperExtremities, Object.keys(WC_UPPER_EXTREMITY_LABELS)),
      push_pull_limit_lbs: keptLimit,
      lower_extremity: pickKnownList(list.lowerExtremities, Object.keys(WC_LOWER_EXTREMITY_LABELS)),
      transitional_hours_per_day: !notApplicable && hours !== null && [2, 4, 6, 8].includes(hours) ? hours : null,
      description: lines(
        row.description,
        injured.length ? `Injury: ${injured.join(', ')}` : '',
        rawLimit && keptLimit === null ? `Push/pull limit: ${rawLimit}` : '',
        notApplicable ? 'Transitional duty: not applicable' : '',
        text(list.transitionalWeeks) ? `Transitional duty for ${text(list.transitionalWeeks)} week(s)` : '',
        text(list.transitionalAbleRemaining) ? `Able to work the remaining hours: ${text(list.transitionalAbleRemaining).toLowerCase()}` : '',
        asDate(list.transitionalEffectiveDate) ? `Transitional duty from ${asDate(list.transitionalEffectiveDate)}` : '',
        list.notes
      ),
      created_at: isoOf(row.created_at)
    },
    notes
  }
}

/** A 1.0 medical visit. What it says about work, when that isn't kept as its own work status, goes in its notes. */
export const mapWcEncounter = (row: Row, { hasPeriod }: { hasPeriod: boolean }) => {
  const notes: string[] = []
  const payload = unwrapPayload(row.source_payload)
  const day = asDate(row.appointment_date) || dayOf(row.created_at)
  const status = record(payload.workStatus) || {}
  const said = text(status.status)

  if (!asDate(row.appointment_date)) notes.push(`It had no date; copied with the day it was added (${day}).`)
  const extra = Object.entries(unwrapPayload(row.restricted_payload)).filter(([, value]) => ['string', 'number'].includes(typeof value) && text(value))
  const held = new Set([row.diagnosis, row.treatment, row.medication, row.exam_findings, row.assessment, row.symptoms, row.notes].map(text))

  return {
    encounter: {
      encounter_date: day,
      provider_name: text(row.provider) || null,
      provider_specialty: text(row.provider_specialty) || null,
      facility: text(payload.facility) || null,
      symptoms: text(row.symptoms) || null,
      exam_findings: text(row.exam_findings) || null,
      diagnosis: text(row.diagnosis) || null,
      assessment: text(row.assessment) || null,
      treatment: text(row.treatment) || null,
      medication: text(row.medication) || null,
      notes: lines(
        row.notes,
        said && !hasPeriod ? ['Work status:', said.toLowerCase().replace(/_/g, ' '), asDate(status.startDate) ? `from ${asDate(status.startDate)}` : '', asDate(status.endDate) ? `to ${asDate(status.endDate)}` : '', text(status.notes) ? `(${text(status.notes)})` : ''].filter(Boolean).join(' ') : '',
        ...extra.filter(([, value]) => !held.has(text(value))).map(([key, value]) => `${key}: ${text(value)}`)
      ),
      created_at: isoOf(row.created_at)
    },
    author: authorOf(row),
    notes
  }
}

/** A case's 1.0 weekly notes by the Thursday 2.0 keeps them under; two for one week become one note, oldest first. */
export const wcWeeklyNotes = (rows: Row[]) => {
  const weeks = new Map<string, { week_of: string; notes: string; created_at: string | null; author: string; rows: Row[] }>()

  for (const row of rows) {
    const day = asDate(row.week_of) || dayOf(row.created_at)

    if (!day || !text(row.notes)) continue
    const week = thursdayWeekOf(day)
    const found = weeks.get(week)

    if (found) {
      found.notes = lines(...found.notes.split('\n'), row.notes) as string
      found.rows.push(row)
    } else weeks.set(week, { week_of: week, notes: text(row.notes), created_at: isoOf(row.created_at), author: authorOf(row), rows: [row] })
  }

  return [...weeks.values()]
}

const WC_FORM_KEY_FROM: Record<string, string> = { INJURY_GUIDELINES_ACK: 'injury_guidelines_ack', HIPAA_AUTHORIZATION: 'hipaa_authorization' }

/**
 * A 1.0 signed form. 2.0 prints the day of signed_at, in the company's time zone, as the date signed; when 1.0's form
 * shows another day, it is signed at noon that day so the printed form still reads as it was signed.
 */
export const mapWcForm = (row: Row, timeZone: string) => {
  const notes: string[] = []
  const key = WC_FORM_KEY_FROM[text(row.form_key).toUpperCase()]

  if (!key) return { error: `2.0 has no form "${text(row.form_key)}"` }
  const data = unwrapPayload(row.form_data)
  const initials = record(data.initials) || {}
  const signature = decodePhotoDataUrl(row.signature_data_url)

  if ('error' in signature) return { error: `its signature can't be read (${signature.error})` }
  if (signature.contentType !== 'image/png' && signature.contentType !== 'image/jpeg') return { error: 'its signature is a kind of image 2.0 can\'t print' }
  const signer = cleanName(row.signer_name) || cleanName(data.signerName) || cleanName(data.patientName) || cleanName(data.employeeName)

  if (!signer) return { error: "it doesn't say who signed it" }
  if (signer.length > 120) notes.push("Its signer's name was longer than 2.0's 120 characters; the rest is cut.")
  let signedAt = new Date(String(row.signed_at || row.created_at))
  const shown = asDate(data.signedDate)

  if (shown && shown !== calendarDayOf(signedAt, timeZone)) {
    notes.push(`It was submitted ${calendarDayOf(signedAt, timeZone)} with ${shown} as the date signed; it is copied as signed ${shown}.`)
    signedAt = new Date(calendarStartOfDay(shown, timeZone).getTime() + 43_200_000)
  }

  const kept = (fields: Record<string, unknown>) => Object.fromEntries(Object.entries(fields).map(([name, value]) => [name, cleanName(value).slice(0, 120)]).filter(([, value]) => value))
  const voided = Boolean(row.voided_at) || ['VOID', 'VOIDED'].includes(text(row.status).toUpperCase())
  const reason = text(row.void_reason)

  return {
    form: {
      form_key: key,
      field_data:
        key === 'injury_guidelines_ack'
          ? kept({ employee_name: data.employeeName || signer })
          : kept({
              patient_name: data.patientName,
              date_of_birth: asDate(data.dateOfBirth),
              provider_name: data.providerName,
              initial_release_records: initials.releaseRecords,
              initial_sensitive_info: initials.sensitiveInformation,
              initial_mail_fax: initials.postalOrFax,
              initial_unencrypted_email: initials.unencryptedEmail
            }),
      signer_name: signer.slice(0, 120).trim(),
      signer_relationship: key === 'hipaa_authorization' ? cleanName(row.signer_relationship || data.signerRelationship).slice(0, 60) || 'Self' : null,
      signed_at: signedAt.toISOString(),
      created_at: isoOf(row.created_at)
    },
    signature,
    voided: voided ? { at: isoOf(row.voided_at || row.updated_at || row.signed_at || row.created_at), reason: reason.length >= 3 ? reason.slice(0, 500) : 'Voided in Forge 1.0.' } : null,
    // Each time 1.0 emailed it, as 2.0's form history records one.
    emails: jsonList(row.email_log)
      .map(entry => record(entry) || {})
      .filter(entry => asDate(entry.at))
      .map(entry => ({
        at: isoOf(entry.at),
        by: text(entry.byUserId),
        recipients: jsonList(entry.to).map(item => ({ to: text((record(item) || {}).email), ok: (record(item) || {}).accepted === true }))
      })),
    notes
  }
}

/** 2.0's case numbers (WC-2026-0007) in use, so its counter for each year carries on after them. */
export const wcCaseCounters = (numbers: string[]) => {
  const high = new Map<number, number>()

  for (const value of numbers) {
    const match = /^WC-(\d{4})-(\d{1,9})$/.exec(text(value))

    if (match) high.set(Number(match[1]), Math.max(high.get(Number(match[1])) || 0, Number(match[2])))
  }

  return high
}

// ---------------------------------------------------------------------------
// Inspections (port slice 35a)
// ---------------------------------------------------------------------------

/** A Firestore value kept wrapped by the Firebase import ({ type: 'timestamp', value }), unwrapped. */
export const firestoreValue = (value: unknown): unknown => {
  const wrapped = record(value)

  return wrapped && typeof wrapped.type === 'string' && 'value' in wrapped && Object.keys(wrapped).length <= 3 ? wrapped.value : value
}

/** 1.0 kept its own templates as industrial_inspections rows (inspectionTemplates, type or status TEMPLATE, isTemplate). */
export const isInspectionTemplate = (row: Row, payload: Row = unwrapPayload(row.source_payload)) =>
  text(row.source_collection) === 'inspectionTemplates' || word(row.inspection_type) === 'TEMPLATE' || word(row.status) === 'TEMPLATE' || asBool(payload.isTemplate) === true

const ITEM_LISTS = ['items', 'questions', 'checks', 'checklist', 'fields', 'templateItems', 'inspectionItems'] as const
const ITEM_LABELS = ['label', 'text', 'question', 'prompt', 'title', 'name', 'description'] as const
const ITEM_IDS = ['id', 'key', 'code'] as const

export type InspectionItem = {
  item_key: string
  section_key: string
  section_label: string
  prompt: string
  is_required: boolean
  sort_order: number
  answer: Row | null
}

const slugOf = (value: unknown, fallback: string) =>
  text(value)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 60) || fallback

/**
 * A 1.0 checklist as 1.0's inspection-helpers read it: items under any of its list names (or in sections, or a
 * schemaJson / templateJson), labels and ids from the first field that has one. Keys are made unique.
 */
export const inspectionChecklist = (source: Row): InspectionItem[] => {
  const found: { item: Row; section: string }[] = []
  const walk = (value: unknown, section: string, depth: number) => {
    if (depth > 6) return
    if (Array.isArray(value)) {
      for (const entry of value) {
        const item = record(entry)

        if (typeof entry === 'string' && entry.trim()) found.push({ item: { label: entry }, section })
        else if (item) {
          const nested = ITEM_LISTS.find(key => Array.isArray(item[key]))

          if (nested && !firstText(item, ['question', 'prompt'])) walk(item[nested], firstText(item, ['section', 'title', 'name', 'label']) || section, depth + 1)
          else found.push({ item, section: text(item.section) || section })
        }
      }

      return
    }

    const object = record(value)

    if (!object) return
    const list = ITEM_LISTS.find(key => Array.isArray(object[key]))

    if (list) walk(object[list], section, depth + 1)
    else if (Array.isArray(object.sections)) walk(object.sections, section, depth + 1)
    else for (const key of ['schemaJson', 'templateJson', 'schema_json', 'template_json']) if (object[key]) walk(unwrapPayload(object[key]), section, depth + 1)
  }

  walk(source, '', 0)
  const keys = new Set<string>()

  return found
    .map(({ item, section }, index) => {
      const prompt = cleanName(firstText(item, ITEM_LABELS)).slice(0, 500)

      if (!prompt) return null
      let key = slugOf(firstText(item, ITEM_IDS) || item.id, `q_${slugOf(prompt, 'item')}_${index + 1}`).slice(0, 80)

      for (let n = 2; keys.has(key); n += 1) key = `${key.slice(0, 74)}_${n}`
      keys.add(key)
      const sectionLabel = cleanName(section).slice(0, 120) || 'General'

      return {
        item_key: key,
        section_key: section ? slugOf(section, 'general') : 'general',
        section_label: sectionLabel,
        prompt,
        is_required: asBool(item.required) !== false,
        sort_order: (index + 1) * 10,
        answer: 'answer' in item || 'notes' in item || 'photos' in item ? item : null
      }
    })
    .filter((item): item is InspectionItem => item !== null)
}

/** 2.0 asks every copied question as yes / no / N/A, as 1.0 did; a "no" is a finding. */
export const INSPECTION_RESPONSE_TYPE = 'yes_no_na'

const ANSWERS: Record<string, string> = { YES: 'yes', Y: 'yes', PASS: 'yes', OK: 'yes', TRUE: 'yes', NO: 'no', N: 'no', FAIL: 'no', FALSE: 'no', NA: 'na', N_A: 'na', NOT_APPLICABLE: 'na' }

export const inspectionAnswer = (value: unknown) => {
  const key = word(value).replace(/_+$/, '')

  return key ? ANSWERS[key] || null : null
}

/** A 1.0 template (one of its own rows, or an EHS audit template) as a 2.0 template with its questions. */
export const mapInspectionTemplate = (name: unknown, json: Row, active: boolean) => {
  const title = cleanName(name).slice(0, 200)

  if (!title) return { error: 'it has no name' }
  const items = inspectionChecklist(json)

  if (!items.length) return { error: 'it has no questions' }

  return {
    template: { name: title, description: clip(json.description, 2000), inspection_type: 'general', version: 1, is_active: active, settings: { source: 'forge_1x' } },
    items: items.map(({ answer: _answer, ...item }) => ({ ...item, response_type: INSPECTION_RESPONSE_TYPE, finding_on: ['no'], guidance: null }))
  }
}

const INSPECTION_STATUS: Record<string, string> = {
  IN_PROGRESS: 'in_progress',
  INPROGRESS: 'in_progress',
  OPEN: 'in_progress',
  ACTIVE: 'in_progress',
  DUE: 'in_progress',
  DRAFT: 'draft',
  SUBMITTED: 'submitted',
  APPROVED: 'approved',
  COMPLETED: 'closed',
  COMPLETE: 'closed',
  CLOSED: 'closed',
  ACKNOWLEDGED: 'closed'
}

/**
 * A 1.0 inspection: its 2.0 record, its checklist with the answers, and a finding for each "no". 1.0 completed an
 * inspection in one step, so a completed one is closed in 2.0; its result is worked out as 2.0's submit does.
 */
export const mapInspection = (row: Row, timeZone: string) => {
  const payload = unwrapPayload(row.source_payload)
  const status = word(row.status) || word(payload.status)

  if (row.archived_at || ['DELETED', 'ARCHIVED'].includes(status)) return { skip: 'deleted in 1.0' }
  if (text(payload.parentEntityType).toUpperCase() === 'FLEET_ASSET') return { skip: "it's a fleet vehicle inspection; it is copied to its vehicle's activity with fleet" }
  const notes: string[] = []
  const mapped = INSPECTION_STATUS[status]

  if (!mapped) notes.push(`Its status "${text(row.status)}" isn't one 2.0 has; it is copied as in progress.`)
  const done = ['submitted', 'approved', 'closed'].includes(mapped || '') || Boolean(row.completed_at)
  const completedRaw = row.completed_at || firestoreValue(payload.completedAt)
  const completedAt = done ? isoOf(completedRaw || row.updated_at || row.created_at) : null
  const dated = asDate(firestoreValue(payload.inspectionDate)) || (completedAt ? calendarDayOf(new Date(completedAt), timeZone) : null) || calendarDayOf(new Date(String(row.created_at)), timeZone)
  const items = inspectionChecklist(payload).map(({ answer: raw, ...item }) => {
    const answer = raw || {}
    const value = inspectionAnswer(answer.answer)

    if (text(answer.answer) && !value) notes.push(`"${item.prompt}" was answered "${text(answer.answer)}", which isn't yes, no or N/A; it is copied unanswered, with the answer in its notes.`)

    return {
      ...item,
      value,
      notes: clip(lines(text(answer.answer) && !value ? `Answered in 1.0: ${text(answer.answer)}` : '', answer.notes), 4000),
      photos: Array.isArray(answer.photos) ? answer.photos : [],
      correctiveActionId: text(answer.correctiveActionId) || null
    }
  })

  if (!items.length) notes.push('1.0 kept no checklist for it; it is copied without questions.')
  const failed = items.filter(item => item.value === 'no')
  const signature = text(payload.signature)
  const typedSignature = signature.toLowerCase().startsWith('typed:') ? cleanName(signature.slice(6)) : ''
  const frequency = text(payload.inspectionFrequency).toLowerCase()

  return {
    year: Number(dated.slice(0, 4)),
    status: done ? mapped && mapped !== 'in_progress' && mapped !== 'draft' ? mapped : 'closed' : mapped || 'in_progress',
    inspection: {
      inspection_date: dated,
      template_name_snapshot: clip(payload.templateName, 200),
      result: done ? (failed.length ? 'fail' : 'pass') : null,
      started_at: isoOf(row.created_at),
      completed_at: completedAt,
      submitted_at: completedAt,
      closed_at: done && (mapped || 'closed') === 'closed' ? completedAt : null,
      inspection_frequency: ['daily', 'weekly', 'monthly', 'quarterly', 'annual'].includes(frequency) ? frequency : null,
      notes: clip(lines(text(payload.title) && text(payload.title) !== text(row.title) ? text(payload.title) : '', payload.assetOutOfService === true ? `Took the asset out of service in 1.0${text(payload.outOfServiceReason) ? `: ${text(payload.outOfServiceReason)}` : '.'}` : ''), 4000),
      created_at: isoOf(row.created_at),
      updated_at: isoOf(row.updated_at || row.created_at)
    },
    title: cleanName(row.title || payload.title).slice(0, 300) || null,
    items,
    findings: failed.map(item => ({
      itemKey: item.item_key,
      title: item.prompt.slice(0, 300),
      description: item.notes,
      correctiveActionId: item.correctiveActionId
    })),
    people: { performer: text(payload.performerPersonnelId) || null, responsible: text(payload.responsiblePersonnelId) || null, signer: cleanName(payload.signatureName) || typedSignature || cleanName(payload.performerName) || null },
    signature: signature && !typedSignature ? signature : null,
    templateId: text(row.template_id || payload.templateId) || null,
    target: { type: text(payload.targetType).toUpperCase() || null, id: text(payload.targetId) || null, qrLinkId: text(payload.qrLinkId) || null },
    custom: {
      ...(typedSignature || text(payload.signatureName) ? { signed_by_name: cleanName(payload.signatureName) || typedSignature } : {}),
      ...(text(payload.responsibleName) ? { responsible_name: cleanName(payload.responsibleName) } : {}),
      ...(text(payload.performerName) ? { performed_by_name: cleanName(payload.performerName) } : {}),
      ...(payload.assetOutOfService === true ? { asset_out_of_service: true } : {})
    },
    notes
  }
}

/**
 * The 1.0 inspection a link keeps: everything but its photos and signature (copied as evidence) and the close-out
 * links on its items, which carry a token that signs anyone in to close the corrective action.
 */
export const inspectionSnapshot = (row: Row) => {
  const payload = unwrapPayload(row.source_payload)
  const strip = (item: unknown) => {
    const object = record(item)

    if (!object) return item
    const { photos, closeoutToken: _token, closeoutUrl: _url, ...rest } = object

    return { ...rest, ...(Array.isArray(photos) ? { photos: `${photos.length} photo(s), copied as evidence` } : {}) }
  }
  const { signature, items, closeoutToken: _token, ...rest } = payload

  return {
    ...row,
    source_payload: { ...rest, ...(signature ? { signature: text(signature).startsWith('typed:') ? signature : 'drawn, copied as evidence' } : {}), ...(Array.isArray(items) ? { items: items.map(strip) } : {}) }
  }
}

// ---------------------------------------------------------------------------
// Observations and the risk register (port slice 35b)
// ---------------------------------------------------------------------------

/**
 * 1.0's risk register has no table of its own: "Add risk" saves an observation with a title, an owner and empty
 * details, and no observation type. Those rows become 2.0 risks; every other row is an observation.
 */
export const isRiskRegisterRow = (row: Row, payload: Row) =>
  !text(payload.observationType) && !text(row.observation_type) && ('details' in payload || 'ownerName' in payload) && !text(payload.description)

const OBSERVATION_TYPE_ALIASES: Record<string, string> = { SAFE: 'SAFE_BEHAVIOR', UNSAFE: 'UNSAFE_BEHAVIOR', POSITIVE: 'GOOD_CATCH' }
const OBSERVATION_TYPES_1X = ['SAFE_BEHAVIOR', 'UNSAFE_BEHAVIOR', 'UNSAFE_CONDITION', 'HAZARD', 'NEAR_MISS', 'GOOD_CATCH', 'ENVIRONMENTAL']

/** 1.0's observation type as 1.0 reads it (its aliases, spaces and dashes), or ''. */
export const observationType1x = (raw: unknown) => {
  const key = text(raw).toUpperCase().replace(/[\s/-]+/g, '_')
  const mapped = OBSERVATION_TYPE_ALIASES[key] || key

  return OBSERVATION_TYPES_1X.includes(mapped) ? mapped : key === 'GOOD_CATCH_POSITIVE_OBSERVATION' ? 'GOOD_CATCH' : ''
}

/** 2.0's four types: safe behavior and good catches are safe, near misses stay near misses, the rest are unsafe. */
export const OBSERVATION_TYPE_2X: Record<string, string> = {
  SAFE_BEHAVIOR: 'SAFE',
  GOOD_CATCH: 'SAFE',
  NEAR_MISS: 'NEAR_MISS',
  UNSAFE_BEHAVIOR: 'UNSAFE',
  UNSAFE_CONDITION: 'UNSAFE',
  HAZARD: 'UNSAFE',
  ENVIRONMENTAL: 'UNSAFE'
}

/** 2.0's core observation categories, by the 1.0 words that mean them. */
const OBSERVATION_CATEGORY_WORDS: Record<string, string> = {
  ppe: 'ppe',
  'personal protective equipment': 'ppe',
  housekeeping: 'housekeeping',
  environmental: 'environmental',
  'environmental / housekeeping': 'housekeeping',
  'process safety': 'process_safety',
  'unsafe act': 'unsafe_act',
  'unsafe behavior': 'unsafe_act',
  'unsafe condition': 'unsafe_condition',
  'near miss': 'near_miss',
  'positive recognition': 'positive_recognition',
  other: 'other'
}
const OBSERVATION_CATEGORY_BY_TYPE: Record<string, string> = {
  UNSAFE_BEHAVIOR: 'unsafe_act',
  UNSAFE_CONDITION: 'unsafe_condition',
  HAZARD: 'unsafe_condition',
  NEAR_MISS: 'near_miss',
  SAFE_BEHAVIOR: 'positive_recognition',
  GOOD_CATCH: 'positive_recognition',
  ENVIRONMENTAL: 'environmental'
}

/**
 * 2.0's category for a 1.0 observation: the one its 1.0 category names (PPE, Housekeeping, ...), else the one its type
 * means. `kept`: 1.0's own word when 2.0 has no category of that name (Ergonomics, LOTO, ...), kept on the record.
 */
export const observationCategory = (category: unknown, type1x: string) => {
  const word = cleanName(category)
  const named = OBSERVATION_CATEGORY_WORDS[nameKey(word)]

  return { key: named || OBSERVATION_CATEGORY_BY_TYPE[type1x] || 'other', kept: word && !named ? word : null }
}

/** 1.0's risk levels are 2.0's risk bands (2.0 says moderate for medium). */
export const observationRiskBand = (raw: unknown) => {
  const key = text(raw).toLowerCase()
  const level = key === 'moderate' ? 'medium' : key === 'severe' || key === 'extreme' ? 'critical' : key

  return ({ low: 'low', medium: 'moderate', high: 'high', critical: 'critical' } as Record<string, string>)[level] || null
}

const OBSERVATION_STATUS_1X: Record<string, string> = { ACTIVE: 'OPEN', AT_RISK: 'OPEN', NEW: 'OPEN', INPROGRESS: 'IN_PROGRESS', COMPLETED: 'CLOSED', RESOLVED: 'CLOSED' }

/** 1.0's status as 1.0 reads it: OPEN, IN_PROGRESS, CLOSED or ARCHIVED (anything else is open). */
export const observationStatus1x = (raw: unknown) => {
  const key = text(raw).toUpperCase().replace(/[\s-]+/g, '_')
  const mapped = OBSERVATION_STATUS_1X[key] || key

  return ['OPEN', 'IN_PROGRESS', 'CLOSED', 'ARCHIVED'].includes(mapped) ? mapped : 'OPEN'
}

const COACHED: Record<string, string> = { yes: 'Yes', no: 'No', na: 'N/A' }

/** 1.0's follow-up (the supervisor's close-out) as 2.0's closure summary, and what it keeps of it. */
export const observationFollowUp = (raw: unknown) => {
  const followUp = record(raw) || {}
  const line = (label: string, value: unknown) => (text(value) ? `${label}: ${text(value)}` : null)
  const rootCause = text(followUp.rootCause)
  const lines = [
    line('Root cause', rootCause),
    line('Root cause detail', followUp.rootCauseDetail),
    line('Corrective action', followUp.correctiveAction),
    line('Preventive action', followUp.preventiveAction),
    line('Employee coached', COACHED[text(followUp.employeeCoached).toLowerCase()]),
    line('Notes', followUp.notes),
    line('Completed by', followUp.completedByName),
    line('Completed', followUp.completedDate)
  ].filter(Boolean)
  const signature = text(followUp.signatureDataUrl)

  return {
    summary: lines.length ? lines.join('\n').slice(0, 8000) : null,
    completedAt: text(followUp.completedAt) || null,
    completedByName: cleanName(followUp.completedByName) || null,
    completedVia: text(followUp.completedVia) || null,
    afterPhotos: Array.isArray(followUp.afterPhotos) ? followUp.afterPhotos : [],
    signature: signature.startsWith('data:image/') ? signature : null
  }
}

/** The people 1.0 named on an observation, and whether each was at fault (1.0: unsafe behavior means yes). */
export const observedPeople = (raw: unknown, type1x: string) =>
  (Array.isArray(raw) ? raw : [])
    .map(item => {
      const person = record(item) || { name: item }
      const name = cleanName(person.name || person.displayName)

      if (!name && !text(person.personnelId)) return null
      const atFault = type1x === 'SAFE_BEHAVIOR' || type1x === 'GOOD_CATCH' ? false : typeof person.atFault === 'boolean' ? person.atFault : type1x === 'UNSAFE_BEHAVIOR'

      return { name: name || null, personnelId: text(person.personnelId) || null, atFault }
    })
    .filter((person): person is { name: string | null; personnelId: string | null; atFault: boolean } => Boolean(person))

/**
 * A 1.0 observation as 2.0's. Deleted ones (archived in 1.0) aren't copied. 1.0's ARCHIVED status (closed and put
 * away) is closed and archived. Open is submitted, in progress is action required.
 */
export const mapObservation = (row: Row, timeZone: string) => {
  const payload = unwrapPayload(row.source_payload)

  if (row.archived_at) return { skip: 'deleted in 1.0' }
  const notes: string[] = []
  const rawType = text(payload.observationType) || text(row.observation_type)
  const type1x = observationType1x(rawType)

  if (!type1x) notes.push(rawType ? `1.0's type "${rawType}" isn't one 2.0 has; it is copied as unsafe.` : '1.0 kept no type for it; it is copied as unsafe.')
  const status1x = observationStatus1x(payload.status || row.status)
  const followUp = observationFollowUp(payload.followUp)
  const category = observationCategory(payload.category, type1x)
  const band = observationRiskBand(payload.riskLevel)

  if (text(payload.riskLevel) && !band) notes.push(`1.0's risk level "${text(payload.riskLevel)}" isn't one 2.0 has; it is copied without one.`)
  const observedRaw = text(payload.observedAt) || text(row.observed_at)
  const observed = observedRaw && /[zZ]|[+-]\d{2}:?\d{2}$/.test(observedRaw) ? isoOf(observedRaw) : observedRaw ? toInstant(parseDateTime(observedRaw), timeZone) : null
  const closed = status1x === 'CLOSED' || status1x === 'ARCHIVED'
  const closedAt = closed ? isoOf(followUp.completedAt || text(payload.closedAt) || row.updated_at) : null
  const title = cleanName(row.title) || cleanName(payload.title) || [category.kept, cleanName(payload.description).split('\n')[0]].filter(Boolean).join(': ') || 'Observation'
  const people = observedPeople(payload.peopleObserved, type1x)
  const photos = Array.isArray(payload.photos) ? payload.photos : []

  return {
    year: Number((observed || isoOf(row.created_at) || '').slice(0, 4)),
    observation: {
      status: closed ? 'closed' : status1x === 'IN_PROGRESS' ? 'action_required' : 'submitted',
      observation_type: OBSERVATION_TYPE_2X[type1x] || 'UNSAFE',
      category_key: category.key,
      work_area: cleanName(payload.area) || null,
      title: title.slice(0, 500),
      description: text(payload.description) || title,
      occurred_at: observed || isoOf(row.created_at),
      submitted_at: isoOf(row.created_at),
      reporting_mode: payload.anonymous === true ? 'anonymous' : 'named',
      immediate_action: text(payload.immediateActions) || null,
      initial_risk_band_key: band,
      closure_summary: closed ? followUp.summary || 'Closed in Forge 1.0.' : followUp.summary,
      closed_at: closedAt,
      archived_at: status1x === 'ARCHIVED' ? isoOf(row.updated_at) : null,
      created_at: isoOf(row.created_at),
      updated_at: isoOf(row.updated_at || row.created_at)
    },
    anonymous: payload.anonymous === true,
    reporterUserId: text(payload.createdByUserId) || null,
    reporterPersonnelId: text(row.observer_personnel_id) || text(payload.reportedByPersonnelId) || text(payload.observerPersonnelId) || null,
    assigneePersonnelId: text(payload.assignedToPersonnelId) || null,
    custom: {
      source: 'forge_1x',
      ...(type1x ? { type_in_1x: type1x } : {}),
      ...(category.kept ? { category_in_1x: category.kept } : {}),
      ...(payload.anonymous === true ? {} : cleanName(payload.reportedBy) ? { reported_by_name: cleanName(payload.reportedBy) } : {}),
      ...(cleanName(payload.assignedToName) ? { assigned_to_name: cleanName(payload.assignedToName) } : {}),
      ...(people.length ? { people_observed: people.map(person => ({ name: person.name, at_fault: person.atFault })) } : {}),
      ...(cleanName(payload.siteName || payload.location) ? { place_in_1x: cleanName(payload.siteName || payload.location) } : {}),
      ...(followUp.completedByName ? { follow_up_by: followUp.completedByName } : {}),
      ...(followUp.completedVia ? { follow_up_via: followUp.completedVia } : {})
    },
    people,
    photos,
    afterPhotos: followUp.afterPhotos,
    signature: followUp.signature,
    signer: followUp.completedByName,
    notes
  }
}

/** A 1.0 risk register row as a 2.0 risk. Open is active; closed keeps its date; a draft stays a draft. */
export const mapRisk = (row: Row) => {
  const payload = unwrapPayload(row.source_payload)

  if (row.archived_at) return { skip: 'deleted in 1.0' }
  const status = text(payload.status || row.status).toUpperCase()
  const closed = ['CLOSED', 'COMPLETED', 'RESOLVED', 'ARCHIVED'].includes(status)
  const title = cleanName(row.title) || cleanName(payload.title) || 'Risk'
  const details = record(payload.details)
  const described = details ? Object.entries(details).filter(([, value]) => text(value)).map(([key, value]) => `${key}: ${text(value)}`) : []

  return {
    year: Number((isoOf(row.created_at) || '').slice(0, 4)),
    risk: {
      title: title.slice(0, 500),
      description: described.length ? described.join('\n') : title,
      status: closed ? 'closed' : status === 'DRAFT' ? 'draft' : 'active',
      source_type: 'forge_1x',
      source_reference: 'Risk register in Forge 1.0',
      closed_at: closed ? isoOf(row.updated_at) : null,
      closure_summary: closed ? 'Closed in Forge 1.0.' : null,
      created_at: isoOf(row.created_at),
      updated_at: isoOf(row.updated_at || row.created_at)
    },
    ownerName: cleanName(payload.ownerName) || null
  }
}

/** The 1.0 observation a link keeps: without its photos and signature (copied as evidence) or follow-up link hashes. */
export const observationSnapshot = (row: Row) => {
  const payload = unwrapPayload(row.source_payload)
  const { photos, followUp, followUpTokens: _tokens, ...rest } = payload
  const follow = record(followUp)
  const count = (list: unknown) => (Array.isArray(list) && list.length ? `${list.length} photo(s), copied as evidence` : undefined)
  const { afterPhotos, signatureDataUrl, ...followRest } = follow || {}

  return {
    ...row,
    source_payload: {
      ...rest,
      ...(count(photos) ? { photos: count(photos) } : {}),
      ...(follow ? { followUp: { ...followRest, ...(count(afterPhotos) ? { afterPhotos: count(afterPhotos) } : {}), ...(text(signatureDataUrl) ? { signatureDataUrl: 'drawn, copied as evidence' } : {}) } } : {})
    }
  }
}

// ---------------------------------------------------------------------------
// JSAs (port slice 35c)
// ---------------------------------------------------------------------------

/**
 * One of 1.0's JSA lists (steps, hazards, controls, PPE): an array of strings or `{label|text|step|name}` objects, or a
 * newline- or semicolon-separated string, as 1.0's Field app reads them.
 */
export const jsaList = (raw: unknown): string[] => {
  const items = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(/\r?\n|;/) : []

  return items
    .map(item => {
      const object = record(item)

      return cleanName(object ? object.label || object.text || object.step || object.name || object.title || object.description : item)
    })
    .filter(Boolean)
}

/** 1.0's crew sign-offs: who, when, and how they signed (a drawn signature is copied as evidence, a typed one is a name). */
export const jsaSignOffs = (raw: unknown) =>
  (Array.isArray(raw) ? raw : [])
    .map(item => {
      const sign = record(item)

      if (!sign) return null
      const signature = text(sign.signature)
      const name = cleanName(sign.name) || (signature.startsWith('typed:') ? cleanName(signature.slice(6)) : '')

      if (!name && !text(sign.personnelId)) return null

      return {
        name: name || null,
        personnelId: text(sign.personnelId) || null,
        at: text(firestoreValue(sign.acknowledgedAt)) ? isoOf(firestoreValue(sign.acknowledgedAt)) : null,
        signedBy: signature.startsWith('data:image/') ? 'drawn' : signature.startsWith('typed:') ? 'typed' : 'confirmed',
        drawing: signature.startsWith('data:image/') ? signature : null
      }
    })
    .filter((sign): sign is { name: string | null; personnelId: string | null; at: string | null; signedBy: string; drawing: string | null } => Boolean(sign))

/** Where a hazard 1.0 didn't tie to a step goes: one step for the reviewer to share out. */
export const JSA_UNASSIGNED_STEP = 'Hazards and controls from Forge 1.0 (move each to its step)'

/**
 * A 1.0 JSA as a 2.0 draft for review. 1.0 kept steps, hazards, controls and PPE as four separate lists, while 2.0 puts
 * each hazard under a step and each control under a hazard. So 1.0's steps become steps; its hazards go under one more
 * step for the reviewer to share out; and its controls go under the first hazard, each saying 1.0 didn't say which
 * hazard it controls. Hazards come unscored (1.0 had no ratings). Whatever 1.0's status, the copy is a draft: it goes
 * through 2.0's review and approval before anyone works to it. Crew sign-offs are kept as a record of who signed the
 * 1.0 JSA; they aren't 2.0 acknowledgments, which are of the approved 2.0 revision.
 */
export const mapJsa = (row: Row) => {
  const payload = unwrapPayload(row.source_payload)

  if (row.archived_at) return { skip: 'deleted in 1.0' }
  const status = text(payload.status || row.status).toUpperCase() || 'ACTIVE'
  const title = cleanName(row.title) || cleanName(payload.title) || cleanName(payload.task) || 'Job safety analysis'
  const steps = jsaList(payload.steps)
  const hazards = jsaList(payload.hazards)
  const controls = jsaList(payload.controls)
  const ppe = jsaList(payload.ppe)
  const signOffs = jsaSignOffs(payload.acknowledgments)
  const task = cleanName(payload.task) || null
  const place = cleanName(payload.location || payload.locationName) || null
  const notes: string[] = []

  if (!steps.length && !hazards.length) notes.push('1.0 kept no steps or hazards for it; it is copied as a draft to fill in.')
  if (controls.length && hazards.length > 1) notes.push(`1.0 didn't say which hazard each of its ${controls.length} control(s) is for; they are under the first hazard for the reviewer to move.`)
  const hazardRows = hazards.length ? hazards : controls.length ? ['Hazards not listed in Forge 1.0 (1.0 listed only controls)'] : []

  return {
    year: Number((isoOf(row.created_at) || '').slice(0, 4)),
    jsa: {
      title: title.slice(0, 500),
      description: cleanName(payload.description) || task,
      task_name: task,
      job_title: cleanName(row.job_title || payload.jobTitle) || null,
      work_area: place,
      status: 'draft',
      version: 1,
      source_type: 'custom',
      is_template: false,
      archived_at: status === 'ARCHIVED' ? isoOf(row.updated_at) : null,
      created_at: isoOf(row.created_at),
      updated_at: isoOf(row.updated_at || row.created_at)
    },
    steps: [...steps, ...(hazardRows.length ? [JSA_UNASSIGNED_STEP] : [])].map((stepTitle, index) => ({ step_number: index + 1, title: stepTitle.slice(0, 500), sort_order: (index + 1) * 10 })),
    hazards: hazardRows.map((hazard, index) => ({ hazard_description: hazard, sort_order: (index + 1) * 10 })),
    controls: controls.map((control, index) => ({
      title: control.slice(0, 500),
      description: hazards.length <= 1 ? null : "Forge 1.0 didn't say which hazard this controls; move it to the right one.",
      sort_order: (index + 1) * 10
    })),
    ppe: ppe.map((label, index) => ({ label: label.slice(0, 200), required: true, sort_order: (index + 1) * 10 })),
    signOffs,
    custom: {
      source: 'forge_1x',
      status_in_1x: status,
      ...(place ? { location_in_1x: place } : {}),
      ...(cleanName(payload.departmentName || payload.department) ? { department_in_1x: cleanName(payload.departmentName || payload.department) } : {}),
      ...(signOffs.length ? { crew_sign_offs_1x: signOffs.map(sign => ({ name: sign.name, at: sign.at, signed: sign.signedBy })) } : {})
    },
    notes
  }
}

/** The 1.0 JSA a link keeps: without drawn signatures (copied as evidence). */
export const jsaSnapshot = (row: Row) => {
  const payload = unwrapPayload(row.source_payload)
  const strip = (item: unknown) => {
    const sign = record(item)

    return sign && text(sign.signature).startsWith('data:image/') ? { ...sign, signature: 'drawn, copied as evidence' } : item
  }

  return {
    ...row,
    source_payload: {
      ...payload,
      ...(Array.isArray(payload.acknowledgments) ? { acknowledgments: payload.acknowledgments.map(strip) } : {}),
      ...(record(payload.acknowledgment) ? { acknowledgment: strip(payload.acknowledgment) } : {})
    }
  }
}

// ---------------------------------------------------------------------------
// Fleet: vehicles and their history (port slice 37a)
// ---------------------------------------------------------------------------
//
// 1.0 (legacy/forge-platform/apps/platform-api/src/modules/industrial/industrial-fleet.service.ts): vehicles in
// industrial_fleet_vehicles, insurance details only in the vehicle's payload, mileage and engine-hour readings, driver
// assignments, a completed-work maintenance log and documents kept inline (payload.dataUrl). 1.0 has no status history:
// only the latest out-of-service or return-to-service note survives, in the payload. Archive is its only delete.

const FLEET_VEHICLE_TYPES = ['passenger_vehicle', 'fleet_vehicle', 'bob_truck', 'trash_truck', 'tractor_truck', 'dump_truck', 'construction_equipment', 'trailer', 'other']
const FLEET_STATUSES: Row = { ACTIVE: 'active', INACTIVE: 'inactive', OUT_OF_SERVICE: 'out_of_service', REMOVED: 'removed', SOLD: 'sold', DISPOSED: 'disposed' }
const FLEET_INSURANCE = ['unknown', 'insured', 'not_insured', 'pending', 'lapsed']
const FLEET_ASSESSMENT = ['unknown', 'assessed', 'not_assessed', 'exempt', 'pending']
const FLEET_COMMUTE = ['unknown', 'yes', 'no', 'occasional']
const FLEET_FILING = ['unknown', 'required', 'filed', 'not_required', 'overdue']
const FLEET_MAINTENANCE_TYPES = ['pm', 'repair', 'recall', 'tires', 'inspection_followup', 'annual_inspection', 'other']
const FLEET_DOCUMENT_TYPES = ['title', 'registration', 'insurance_card', 'insurance_policy', 'inspection', 'maintenance', 'other']
export const FLEET_DOCUMENT_MAX_BYTES = 12582912

const fleetKey = (value: unknown) => text(value).toLowerCase().replace(/[\s-]+/g, '_')
const fleetDate = (value: unknown) => {
  const raw = text(firestoreValue(value))

  return /^\d{4}-\d{2}-\d{2}/.test(raw) ? raw.slice(0, 10) : null
}
const fleetYesNo = (value: unknown) => (value === true || /^(true|yes|y)$/i.test(text(value)) ? true : value === false || /^(false|no|n)$/i.test(text(value)) ? false : null)

/** One of 2.0's values for a 1.0 option, else `fallback` with a note naming 1.0's value. */
const fleetOption = (value: unknown, allowed: string[], fallback: string, label: string, notes: string[]) => {
  const key = fleetKey(value)

  if (!key) return fallback
  if (allowed.includes(key)) return key
  notes.push(`1.0's ${label} "${text(value)}" isn't one 2.0 has; it is copied as ${fallback.replace(/_/g, ' ')}.`)

  return fallback
}

/** A 1.0 vehicle's 2.0 status: 1.0's status, out of service when 1.0's flag says so. Null when it was deleted (archived). */
export const vehicleStatus = (row: Row) => {
  const status = text(row.status).toUpperCase()

  if (row.archived_at || status === 'ARCHIVED') return null
  if (row.out_of_service === true && (!status || status === 'ACTIVE')) return 'out_of_service'

  return FLEET_STATUSES[status] || 'active'
}

/**
 * A 1.0 vehicle as a 2.0 vehicle. The number is 2.0's (the copy gives it); 1.0's asset number is the unit number.
 * Insurance comes from the payload, where 1.0 kept it. What 2.0 has no field for (1.0's location text, a driver known
 * only by name, the fringe social security flag) goes into the vehicle's notes under "From Forge 1.0". Mileage and
 * engine hours aren't set here: the copy replays 1.0's readings (vehicleMeterReadings), which set them.
 */
export const mapVehicle = (row: Row) => {
  const status = vehicleStatus(row)

  if (!status) return { skip: 'deleted (archived) in 1.0' }
  const payload = unwrapPayload(row.source_payload)
  const notes: string[] = []
  const fromForge1x: string[] = []
  const typeKey = fleetKey(row.asset_type) || 'fleet_vehicle'
  const vehicleType = FLEET_VEHICLE_TYPES.includes(typeKey) ? typeKey : 'other'
  const year = Number(row.year)
  const state = text(row.license_state).toUpperCase()
  const month = Number(row.registration_renewal_month)
  const insured = fleetYesNo(row.insured)
  const insuranceStatus = text(row.insurance_status) ? fleetOption(row.insurance_status, FLEET_INSURANCE, 'unknown', 'insurance status', notes) : insured === true ? 'insured' : insured === false ? 'not_insured' : 'unknown'
  const driverName = cleanName(row.assigned_driver_name)
  const outOfService = status === 'out_of_service'
  const outReason = cleanName(row.out_of_service_reason || payload.outOfServiceReason || payload.out_of_service_reason) || null

  if (text(row.year) && !(Number.isInteger(year) && year >= 1900 && year <= 2100)) notes.push(`Its year "${text(row.year)}" isn't a year 2.0 accepts; it is left blank.`)
  if (state && !/^[A-Z]{2}$/.test(state)) notes.push(`Its plate state "${text(row.license_state)}" isn't a two-letter state; it is left blank.`)
  if (text(row.location_name)) fromForge1x.push(`Location: ${cleanName(row.location_name)}`)
  if (driverName && !text(row.assigned_driver_personnel_id)) fromForge1x.push(`Driver: ${driverName}`)
  if (row.not_on_vehicle_fringe_ss === true) fromForge1x.push('Not on the vehicle fringe social security list')
  if (vehicleType === 'other' && typeKey !== 'other' && !text(row.custom_asset_type_label)) notes.push(`1.0's type "${text(row.asset_type)}" isn't one 2.0 has; it is copied as other, named "${text(row.asset_type)}".`)

  return {
    vin: text(row.vin).replace(/\s/g, '').toUpperCase() || null,
    unit: cleanName(row.asset_number) || null,
    driverPersonnelId: text(row.assigned_driver_personnel_id) || null,
    vehicle: {
      unit_number: cleanName(row.asset_number) || null,
      vehicle_type: vehicleType,
      custom_type_label: vehicleType === 'other' ? cleanName(row.custom_asset_type_label) || (typeKey !== 'other' ? text(row.asset_type) : null) : null,
      year: Number.isInteger(year) && year >= 1900 && year <= 2100 ? year : null,
      make: cleanName(row.make) || null,
      model: cleanName(row.model) || null,
      trim: cleanName(row.trim) || null,
      color: cleanName(row.color) || null,
      vin: text(row.vin).replace(/\s/g, '').toUpperCase() || null,
      serial_number: cleanName(row.serial_number) || null,
      license_plate: cleanName(row.license_plate) || null,
      license_state: /^[A-Z]{2}$/.test(state) ? state : null,
      registration_renewal_date: fleetDate(row.renewal_date),
      registration_renewal_month: Number.isInteger(month) && month >= 1 && month <= 12 ? month : null,
      dot_regulated: row.dot_regulated === true,
      status,
      out_of_service_reason: outOfService ? outReason || 'Out of service in Forge 1.0' : null,
      insurance_status: insuranceStatus,
      insurance_company: cleanName(payload.insuranceCompany) || null,
      insurance_policy_number: cleanName(payload.insurancePolicyNumber) || null,
      insurance_phone: cleanName(payload.insurancePhone) || null,
      insurance_agent_name: cleanName(payload.insuranceAgentName) || null,
      insurance_agent_phone: cleanName(payload.insuranceAgentPhone) || null,
      insurance_agent_email: cleanName(payload.insuranceAgentEmail) || null,
      insurance_effective_on: fleetDate(payload.insuranceEffectiveDate),
      insurance_expires_on: fleetDate(payload.insuranceExpirationDate),
      county_assessment_status: fleetOption(row.county_assessment_status, FLEET_ASSESSMENT, 'unknown', 'county assessment status', notes),
      county_assessment_notes: [text(row.county_assessed) ? `Assessed: ${text(row.county_assessed)}` : '', text(row.county_assessment_notes)].filter(Boolean).join('\n') || null,
      commute_use_status: fleetOption(row.commute_use_status, FLEET_COMMUTE, 'unknown', 'commute use', notes),
      commute_use_notes: text(row.commute_use_notes) || null,
      vehicle_fringe: row.vehicle_fringe === true,
      form_2290_status: fleetOption(row.form_2290_status, FLEET_FILING, 'unknown', 'Form 2290 status', notes),
      form_2290_notes: text(row.form_2290_notes) || null,
      irp_status: fleetOption(row.irp_status, FLEET_FILING, 'unknown', 'IRP status', notes),
      irp_notes: text(row.irp_notes) || null,
      disposition_date: fleetDate(row.disposition_date),
      disposition_notes: text(row.disposition_notes) || null,
      notes: [text(row.notes), fromForge1x.length ? `From Forge 1.0:\n${fromForge1x.join('\n')}` : ''].filter(Boolean).join('\n\n') || null,
      source_system: 'forge_1x',
      source_id: String(row.id),
      created_at: isoOf(row.created_at)
    },
    // 1.0's last out-of-service or return-to-service, the only status history it kept.
    statusEvents: [
      ...(outOfService
        ? [{ from_status: null, to_status: 'out_of_service', reason: outReason, actor_name: cleanName(payload.outOfServiceByName) || null, changed_at: isoOf(text(payload.outOfServiceAt) || null) || isoOf(row.updated_at) }]
        : []),
      ...(!outOfService && text(payload.returnedToServiceAt)
        ? [{ from_status: 'out_of_service', to_status: 'active', reason: cleanName(payload.returnedToServiceNotes) || null, actor_name: cleanName(payload.returnedToServiceByName) || null, changed_at: isoOf(payload.returnedToServiceAt) }]
        : [])
    ],
    mileage: row.mileage == null || text(row.mileage) === '' ? null : { value: Math.trunc(Number(row.mileage)), at: isoOf(row.mileage_updated_at) || isoOf(row.updated_at) || isoOf(row.created_at) },
    engineHours: row.engine_hours == null || text(row.engine_hours) === '' ? null : { value: Number(row.engine_hours), at: isoOf(row.engine_hours_updated_at) || isoOf(row.updated_at) || isoOf(row.created_at) },
    notes
  }
}

/**
 * 1.0's readings of one meter, oldest first, for 2.0's meter log: a reading lower than the one before is a correction
 * (2.0 refuses a lower reading otherwise), and the vehicle's own figure in 1.0 ends the list when it isn't the last
 * reading (1.0 changed it without a reading when it was typed on the vehicle or imported).
 */
export const vehicleMeterReadings = (history: Row[], current: { value: number; at: string | null } | null, column: 'mileage' | 'engine_hours') => {
  const readings = history
    .map(row => ({ sourceId: text(row.id) || null, value: Number(row[column]), at: isoOf(row.recorded_at), notes: text(row.notes) || null }))
    .filter(reading => Number.isFinite(reading.value) && reading.value >= 0 && reading.at)
    .sort((a, b) => String(a.at).localeCompare(String(b.at)))
  const out: { sourceId: string | null; value: number; at: string; is_correction: boolean; notes: string | null }[] = []
  let last: number | null = null

  for (const reading of readings) {
    out.push({ sourceId: reading.sourceId, value: reading.value, at: reading.at as string, is_correction: last != null && reading.value < last, notes: reading.notes })
    last = reading.value
  }
  if (current && Number.isFinite(current.value) && current.value >= 0 && current.value !== last) {
    const currentAt = isoOf(current.at)
    const at = currentAt && (!out.length || currentAt >= out[out.length - 1].at) ? currentAt : out.length ? out[out.length - 1].at : currentAt

    out.push({ sourceId: null, value: current.value, at: at as string, is_correction: last != null && current.value < last, notes: "The vehicle's figure in Forge 1.0" })
  }

  return out
}

/** 1.0's driver assignment log, oldest first. */
export const vehicleAssignments = (rows: Row[]) =>
  rows
    .map(row => ({
      sourceId: text(row.id) || null,
      action: text(row.action).toUpperCase() === 'UNASSIGN' ? 'unassign' : 'assign',
      personnelId: text(row.personnel_id) || null,
      name: cleanName(row.driver_name) || null,
      at: isoOf(row.effective_at || row.created_at),
      notes: text(row.notes) || null
    }))
    .filter(row => row.at)
    .sort((a, b) => String(a.at).localeCompare(String(b.at)))

/** A 1.0 maintenance entry as a 2.0 one (1.0's web form logged completed work). */
export const mapFleetMaintenance = (row: Row, timeZone: string) => {
  if (row.archived_at) return { skip: 'deleted in 1.0' }
  const notes: string[] = []
  const status = /^CANCEL/i.test(text(row.status)) ? 'canceled' : /^COMPLETE/i.test(text(row.status)) || (!text(row.status) && row.completed_at) ? 'completed' : 'open'
  const completedOn = status === 'completed' ? localDate(row.completed_at || row.updated_at || row.created_at, timeZone) : null
  const cost = row.cost_cents == null || row.cost_cents === '' ? NaN : Number(row.cost_cents)

  return {
    year: Number(String(completedOn || localDate(row.created_at, timeZone) || '').slice(0, 4)),
    maintenance: {
      title: (cleanName(row.title) || 'Maintenance').slice(0, 200),
      maintenance_type: fleetOption(row.maintenance_type || 'REPAIR', FLEET_MAINTENANCE_TYPES, 'other', 'maintenance type', notes),
      status,
      due_on: fleetDate(row.due_date),
      completed_on: completedOn,
      cost_cents: Number.isInteger(cost) && cost >= 0 ? cost : null,
      notes: text(row.notes) || null,
      source_system: 'forge_1x',
      source_id: String(row.id),
      created_at: isoOf(row.created_at)
    },
    notes
  }
}

/** What a file's bytes are, as 2.0's own vehicle document upload checks: a PDF or a JPG, PNG or WebP photo. */
export const sniffFleetDocument = (bytes: Uint8Array) => {
  const head = String.fromCharCode(...bytes.slice(0, 12))

  if (head.startsWith('%PDF')) return 'application/pdf'
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg'
  if (bytes[0] === 0x89 && head.slice(1, 4) === 'PNG') return 'image/png'
  if (head.startsWith('RIFF') && head.slice(8, 12) === 'WEBP') return 'image/webp'

  return null
}

/**
 * A 1.0 vehicle document as a 2.0 one, with its file from the payload's data URL, or why it can't be copied: 1.0 had no
 * file for it (only a storage key nothing stored), or the file isn't one 2.0 keeps.
 */
export const mapFleetDocument = (row: Row) => {
  if (row.archived_at) return { skip: 'deleted in 1.0' }
  const payload = unwrapPayload(row.source_payload)
  const notes: string[] = []
  const documentType = fleetOption(row.document_type || payload.documentType || 'OTHER', FLEET_DOCUMENT_TYPES, 'other', 'document type', notes)
  const fileName = (text(payload.fileName).replace(/[^a-zA-Z0-9._ -]/g, '_').slice(0, 200) || cleanName(row.title).replace(/[^a-zA-Z0-9._ -]/g, '_').slice(0, 200) || 'document')
  const match = /^data:[^,]*;base64,(.*)$/is.exec(text(payload.dataUrl))
  let file: { contentType: string; bytes: Uint8Array } | null = null
  let why: string | null = null

  if (!match) why = text(row.storage_key) && !text(row.storage_key).startsWith('inline:') ? `1.0 kept only a reference to it ("${text(row.storage_key)}"), not the file` : '1.0 kept no file for it'
  else {
    const bytes = new Uint8Array(Buffer.from(match[1].replace(/\s+/g, ''), 'base64'))
    const contentType = bytes.length ? sniffFleetDocument(bytes) : null

    if (!bytes.length) why = 'its file is empty'
    else if (bytes.length > FLEET_DOCUMENT_MAX_BYTES) why = `its file is ${bytes.length} bytes, over 2.0's 12 MB`
    else if (!contentType) why = "its file isn't a PDF or a JPG, PNG or WebP photo"
    else file = { contentType, bytes }
  }

  return {
    document: { document_type: documentType, title: (cleanName(row.title) || null)?.slice(0, 200) || null, file_name: fileName, uploaded_at: isoOf(row.created_at) },
    file,
    why,
    notes
  }
}

/** A 1.0 vehicle inspection (an inspection on a fleet asset: a title and notes) as an entry in the vehicle's activity. */
export const fleetInspectionActivity = (row: Row) => {
  const payload = unwrapPayload(row.source_payload)

  if (text(payload.parentEntityType).toUpperCase() !== 'FLEET_ASSET') return null
  const defect = cleanName(payload.defect)
  const lines = [
    `Inspection in Forge 1.0: ${cleanName(row.title || payload.title) || 'Vehicle inspection'}${text(row.status) ? ` (${text(row.status).toLowerCase().replace(/_/g, ' ')})` : ''}`,
    text(payload.notes),
    defect ? `Defect reported: ${defect}` : ''
  ].filter(Boolean)

  return { vehicleId: text(payload.parentEntityId || payload.vehicleId) || null, message: lines.join('\n'), at: isoOf(row.created_at), deleted: Boolean(row.archived_at) }
}

/** The 1.0 vehicle a link keeps: without the DVIR sticker's token (a credential) or its hash. */
export const vehicleSnapshot = (row: Row) => {
  const { dvirPublicToken, ...payload } = unwrapPayload(row.source_payload)
  const { dvir_public_token_hash, ...rest } = row

  void dvirPublicToken
  void dvir_public_token_hash

  return { ...rest, source_payload: payload }
}

/**
 * The sha256 of the token on a 1.0 vehicle's DVIR sticker (<1.0 app>/dvir/<token>), as 2.0 keeps it on the QR code it
 * becomes. 1.0 keeps the hash itself, and takes the sticker only while the vehicle isn't deleted. `problem` says why a
 * live sticker's hash can't be used.
 */
export const dvirStickerHash = (row: Row): { hash: string | null; problem?: string } => {
  const stored = text(row.dvir_public_token_hash).toLowerCase()

  if (!stored || row.archived_at) return { hash: null }

  return /^[0-9a-f]{64}$/.test(stored) ? { hash: stored } : { hash: null, problem: "what 1.0 keeps of its token isn't a sha256" }
}

/** A label token as 1.0 makes them (24 random bytes, base64url). 2.0's scanner takes a bare code only in this form. */
const SANITATION_LABEL_TOKEN = /^[A-Za-z0-9_-]{32}$/

/**
 * The sha256 of the token on a 1.0 sanitation location's or pest device's label. The label's QR code holds the bare
 * token, and 1.0 keeps the token itself (qr_token). A token typed in through 1.0's API can be any text, and the same in
 * two companies, so only one 1.0 made is copied.
 */
export const sanitationLabelHash = (row: Row): { hash: string | null; problem?: string } => {
  const token = text(row.qr_token)

  if (!token || row.archived_at) return { hash: null }

  return SANITATION_LABEL_TOKEN.test(token) ? { hash: createHash('sha256').update(token).digest('hex') } : { hash: null, problem: "its code isn't one 1.0 made, so 2.0 can't tell it from other text" }
}

/** The 1.0 sanitation location or pest device a link keeps: without its label's token (a credential). */
export const sanitationLabelSnapshot = (row: Row) => {
  const { qr_token, ...rest } = row

  void qr_token

  return rest
}

/** The 1.0 document a link keeps: without its file (copied to 2.0's storage). */
export const fleetDocumentSnapshot = (row: Row) => {
  const { dataUrl, ...payload } = unwrapPayload(row.source_payload)

  return { ...row, source_payload: { ...payload, ...(dataUrl ? { dataUrl: 'copied to 2.0 storage' } : {}) } }
}

// ---------------------------------------------------------------------------
// Fleet: company drivers and DVIRs (port slice 37b)
// ---------------------------------------------------------------------------

const DRIVER_STATUSES = ['on_insurance', 'pending_mvr', 'suspended', 'removed']
export const DOT_FILE_TYPES = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif']
export const DOT_FILE_MAX_BYTES = 12582912
const safeIso = (value: unknown) => {
  const raw = text(firestoreValue(value))
  const date = raw ? new Date(raw) : null

  return date && !Number.isNaN(date.getTime()) ? date.toISOString() : null
}

/** The last part of a web address's path, decoded when it can be. */
const lastPathPart = (ref: string) => {
  const part = ref.split(/[?#]/)[0].split('/').pop() || ''

  try {
    return decodeURIComponent(part)
  } catch {
    return part
  }
}

/**
 * Where 1.0's import put the file a Firebase Storage link points at: the same path in the company's own 1.0 storage, with
 * the company's Firebase id replaced by its 1.0 id. Null for any other address.
 */
export const firebaseFile = (address: unknown, tenantId: string) => {
  const match = /^https:\/\/firebasestorage\.googleapis\.com\/v0\/b\/[^/?#]+\/o\/([^/?#]+)/i.exec(text(address))

  if (!match) return null
  let parts: string[]

  try {
    parts = decodeURIComponent(match[1]).split('/')
  } catch {
    return null
  }
  const business = parts.find(part => /^business-\w+$/.test(part))

  if (!business || parts.some(part => !part || part === '.' || part === '..')) return null

  return { business, key: `tenants/${tenantId}/${parts.map(part => (part === business ? tenantId : part)).join('/')}` }
}

export type DriverFile = { slot: 'mvr_report' | 'mvr_consent' | 'license'; label: string; documentId: string | null; dataUrl: string | null; url: string | null; fileName: string; contentType: string; uploadedAt: string | null }

/** The files 1.0 kept on a company driver: MVR reports, MVR consents, and the license's two sides. */
export const companyDriverFiles = (payload: Row): DriverFile[] => {
  const files: DriverFile[] = []
  const add = (slot: DriverFile['slot'], label: string, value: unknown) => {
    if (!value) return
    const entry: Row = typeof value === 'string' ? { url: value } : (value as Row)
    const ref = text(entry.documentId) || text(entry.url) || text(entry.dataUrl) || text(entry.downloadURL) || text(entry.downloadUrl) || text(entry.src) || text(entry.href)

    if (!ref) return
    files.push({
      slot,
      label,
      documentId: UUID_PATTERN.test(ref) ? ref : null,
      dataUrl: ref.startsWith('data:') ? ref : null,
      url: !UUID_PATTERN.test(ref) && !ref.startsWith('data:') ? ref : null,
      fileName:
        text(entry.fileName || entry.name || entry.originalFilename) ||
        (!ref.startsWith('data:') ? lastPathPart(ref) : '') ||
        label.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
      contentType: text(entry.contentType || entry.mimeType).toLowerCase().replace('image/jpg', 'image/jpeg'),
      uploadedAt: safeIso(entry.uploadedAt)
    })
  }

  for (const entry of Array.isArray(payload.mvrUploads) ? payload.mvrUploads : []) add('mvr_report', 'MVR report', entry)
  for (const entry of Array.isArray(payload.mvrReleaseUploads) ? payload.mvrReleaseUploads : []) add('mvr_consent', 'MVR consent', entry)
  add('license', 'License front', payload.licenseFrontUpload || payload.licenseFrontUrl)
  add('license', 'License back', payload.licenseBackUpload || payload.licenseBackUrl)

  return files
}

/**
 * A 1.0 company driver (the insurance MVR roster) as a 2.0 roster entry. 1.0's roster shows the payload's status, dates
 * and notes over the columns, and the columns' name, employee number and license; this reads them the same way. A
 * driver 1.0 removed (archived) stays removed. Notes never repeat the license number or date of birth.
 */
export const mapCompanyDriver = (row: Row) => {
  const payload = unwrapPayload(row.source_payload)
  const notes: string[] = []
  const name = cleanName(row.personnel_name || payload.personnelName || payload.driverName || payload.name)

  if (!name) return { skip: 'it has no driver name' }
  const date = (key: string, column?: string) => fleetDate(payload[key]) || (column ? fleetDate(row[column]) : null)
  const insuranceEffective = date('insuranceEffectiveDate', 'insurance_effective_date')
  const insuranceRemoved = date('insuranceRemovedDate', 'insurance_removed_date')
  const rawStatus = text(payload.status || row.status)
  const key = fleetKey(rawStatus)
  let status = DRIVER_STATUSES.includes(key) ? key : insuranceEffective && !insuranceRemoved ? 'on_insurance' : 'pending_mvr'

  if (row.archived_at) status = 'removed'
  else if (!DRIVER_STATUSES.includes(key)) notes.push(`1.0's status "${rawStatus || 'none'}" isn't one 2.0 has; it is copied as ${status.replace(/_/g, ' ')}.`)
  const rawState = text(row.license_state || payload.licenseState).toUpperCase()
  const state = /^[A-Z]{2}$/.test(rawState) ? rawState : null

  if (rawState && !state) notes.push(`1.0's license state "${rawState}" isn't a two-letter state; it is left off.`)
  const sampleYear = Number(payload.sampleYear)
  const audits = (Array.isArray(payload.mvrAuditHistory) ? payload.mvrAuditHistory : []).flatMap((entry: Row) => {
    const on = fleetDate(entry?.auditedAt)

    if (!on) return []
    const by = cleanName(entry.auditedByName)

    return [{ occurred_on: on, note: [`MVR sample${entry.year ? ` ${text(entry.year)}` : ''} completed in Forge 1.0${by ? ` by ${by}` : ''}.`, text(entry.notes)].filter(Boolean).join(' ') }]
  })

  return {
    personnelId: text(row.personnel_id) || null,
    driver: {
      driver_name: name.slice(0, 200),
      employee_number: text(row.employee_number || payload.employeeNumber) || null,
      license_number: text(row.license_number || payload.licenseNumber) || null,
      license_state: state,
      license_expires_on: date('licenseExpiryDate') || date('licenseExpiry') || date('license_expiry_date', 'license_expiry_date'),
      date_of_birth: date('dateOfBirth', 'date_of_birth'),
      status,
      mvr_consent_on: date('mvrReleaseDate'),
      initial_mvr_on: date('initialMvrDate', 'initial_mvr_date'),
      last_mvr_on: date('lastMvrDate', 'last_mvr_date'),
      next_mvr_due_on: date('nextMvrDueDate', 'next_mvr_due_date'),
      insurance_effective_on: insuranceEffective,
      insurance_removed_on: insuranceRemoved,
      sample_year: Number.isInteger(sampleYear) && sampleYear > 1990 ? sampleYear : null,
      sample_selected_at: safeIso(payload.sampleSelectedAt),
      sample_completed_at: safeIso(payload.sampleCompletedAt),
      notes: text(payload.notes || row.notes) || null,
      created_at: isoOf(row.created_at)
    },
    events: audits,
    files: companyDriverFiles(payload),
    notes
  }
}

/** The 1.0 company driver a link keeps: no license number, date of birth, license images, MVR files or medical details. */
export const companyDriverSnapshot = (row: Row) => {
  const payload = unwrapPayload(row.source_payload)
  const kept = Object.fromEntries(
    Object.entries(payload).filter(([key]) => !/license(number|front|back)|dateofbirth|^dob$|mvr(release)?uploads|medical|ssn|social/i.test(key))
  )
  const { license_number, date_of_birth, ...rest } = row

  void license_number
  void date_of_birth

  return { ...rest, source_payload: kept }
}

const DVIR_ITEM_BY_ID = new Map(DVIR_ITEMS.map(entry => [entry.id, entry]))

/** A 1.0 DOT record that is a DVIR (1.0's own test: its collection, or the record type it saves). */
export const isDvirRecord = (row: Row) => text(row.source_collection) === 'dvirs' || text(unwrapPayload(row.source_payload).recordType).toUpperCase() === 'DVIR'

/** A DVIR seeded by 1.0's import from an inspection: the inspection itself is what's copied. */
export const isDvirFromInspection = (row: Row) => text(row.source_collection) === 'dotDvirsFromInspections'

const dvirSignature = (image: unknown, at: unknown, name: string) => {
  const value = text(image)

  return /^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+$/.test(value)
    ? { image: value, signedAt: safeIso(at), signedByName: name, signedByUserId: null, signedByPersonnelId: null, method: 'drawn' }
    : null
}

/**
 * A 1.0 DVIR as a 2.0 one: the same 54-item checklist (answers lowercased), each "no" a defect, the driver's, mechanic's
 * and next driver's signatures as 1.0 drew them, and its follow-up status from what was signed. An older 1.0 DVIR with
 * only defect lists gets its items from them, as 1.0 shows it. The vehicle is 1.0's id, or its truck number.
 */
export const mapDvir = (row: Row) => {
  const payload = unwrapPayload(row.source_payload)
  const notes: string[] = []
  const tripRaw = text(payload.tripType).toUpperCase()
  const tripType = tripRaw === 'POST_TRIP' || (!tripRaw && /post/i.test(text(row.title))) ? 'post_trip' : 'pre_trip'

  if (tripRaw && tripRaw !== 'PRE_TRIP' && tripRaw !== 'POST_TRIP') notes.push(`1.0's trip type "${tripRaw}" isn't pre- or post-trip; it is copied as pre-trip.`)
  const inspectionDate = fleetDate(payload.inspectionDate) || fleetDate(row.record_date) || fleetDate(isoOf(row.created_at))
  const given = new Map<string, Row>()

  for (const entry of Array.isArray(payload.items) ? payload.items : []) {
    if (entry && DVIR_ITEM_BY_ID.has(text(entry.id))) given.set(text(entry.id), entry)
  }
  const remarks = text(payload.remarks) || null

  if (!given.size) {
    for (const id of [...(Array.isArray(payload.truckDefects) ? payload.truckDefects : []), ...(Array.isArray(payload.trailerDefects) ? payload.trailerDefects : [])]) {
      if (DVIR_ITEM_BY_ID.has(text(id))) given.set(text(id), { id: text(id), answer: 'NO', notes: remarks || 'Defect reported in Forge 1.0' })
    }
  }
  const items = DVIR_ITEMS.flatMap(entry => {
    const answer = text(given.get(entry.id)?.answer).toLowerCase()

    return answer === 'yes' || answer === 'no' || answer === 'na' ? [{ id: entry.id, answer, notes: text(given.get(entry.id)?.notes).slice(0, 1000) || null }] : []
  })
  const defects = items.filter(entry => entry.answer === 'no').map(entry => {
    const item = DVIR_ITEM_BY_ID.get(entry.id)!

    return { item_id: entry.id, item_label: item.label, section: item.section, notes: entry.notes || 'Defect reported in Forge 1.0' }
  })

  if (items.length < DVIR_ITEMS.length) notes.push(`${DVIR_ITEMS.length - items.length} of the ${DVIR_ITEMS.length} checklist items weren't answered in 1.0.`)
  const driverName = (cleanName(payload.driverName || payload.workerName) || 'Driver not named in Forge 1.0').slice(0, 200)
  const driverSignature = dvirSignature(payload.driverSignatureDataUrl, payload.driverSignedAt || row.created_at, driverName)

  if (!driverSignature) notes.push("1.0 kept no driver's signature for it.")
  const mechanicName = cleanName(payload.mechanicName) || null
  const mechanicSignature = dvirSignature(payload.mechanicSignatureDataUrl, payload.mechanicSignedAt, mechanicName || 'Mechanic')
  const mechanicAction = !mechanicSignature ? null : payload.defectsCorrected === true ? 'corrected' : payload.defectsNeedNotBeCorrected === true ? 'not_needed' : null
  const reviewSignature = mechanicSignature ? dvirSignature(payload.driverReviewSignatureDataUrl, payload.driverReviewSignedAt, driverName) : null
  const status = !defects.length ? 'closed' : !mechanicSignature ? 'open' : reviewSignature ? 'closed' : 'needs_review'

  return {
    vehicleId: text(payload.vehicleId) || null,
    truckNumber: text(payload.truckNumber || payload.locationText) || null,
    year: Number((inspectionDate || '').slice(0, 4)) || new Date().getUTCFullYear(),
    dvir: {
      trip_type: tripType,
      inspection_date: inspectionDate,
      trailer_numbers: text(payload.trailerNumbers) || null,
      items,
      remarks,
      condition_satisfactory: !defects.length && payload.conditionSatisfactory !== false,
      status,
      driver_name: driverName,
      driver_signature: driverSignature || { image: null, signedAt: safeIso(payload.driverSignedAt || row.created_at), signedByName: driverName, signedByUserId: null, signedByPersonnelId: null, method: 'none' },
      mechanic_action: mechanicAction,
      mechanic_name: mechanicSignature ? mechanicName : null,
      mechanic_signature: mechanicSignature,
      mechanic_signed_at: mechanicSignature ? mechanicSignature.signedAt : null,
      review_signature: reviewSignature,
      reviewed_at: reviewSignature ? reviewSignature.signedAt : null,
      submitted_via: 'import',
      source_system: 'forge_1x',
      source_id: text(row.id),
      archived_at: isoOf(row.archived_at),
      created_at: isoOf(row.created_at)
    },
    defects: defects.map(defect => ({
      ...defect,
      status: mechanicAction === 'corrected' ? 'corrected' : mechanicAction === 'not_needed' ? 'not_needed' : 'open',
      resolved_at: mechanicAction ? mechanicSignature!.signedAt : null
    })),
    notes
  }
}

/** The 1.0 DVIR a link keeps: without its drawn signatures (they are on the 2.0 DVIR). */
export const dvirSnapshot = (row: Row) => {
  const payload = unwrapPayload(row.source_payload)
  const kept = Object.fromEntries(Object.entries(payload).filter(([key]) => !/SignatureDataUrl$/.test(key)))

  return { ...row, source_payload: kept }
}

// ---------------------------------------------------------------------------
// DOT: driver qualification files and other DOT records (port slice 38)
// ---------------------------------------------------------------------------

/** 1.0's DQF worksheet dates (when a document was placed in the file) and the 2.0 document each is. */
const DQF_DOCUMENTS: Record<string, string> = {
  driversApplicationForEmployment: 'application',
  employmentEligibilityI9: 'employment_eligibility_i9',
  safetyPerformanceHistoryRequest: 'previous_employer_request',
  previousEmployerSafetyPerformance: 'previous_employer_safety',
  certificationOfRoadTest: 'road_test',
  mvrReleaseForm: 'mvr_consent',
  cdlSelfCertificationAffidavitAr: 'cdl_affidavit_ar',
  cdlSelfCertificationAffidavitMs: 'cdl_affidavit_ms',
  medicalExaminationReportMer: 'mer_form',
  medicalExaminerNationalRegistryVerification: 'registry_verification',
  consentDrugAlcoholTest: 'pre_employment_drug_consent',
  drugScreenCompleted: 'pre_employment_drug_completed',
  drugAlcoholClearinghouseConsent: 'clearinghouse_consent',
  drugAlcoholClearinghouseCompleted: 'clearinghouse_completed',
  drugAlcoholTestConsentForm: 'drug_alcohol_consent',
  preEmploymentDrugAlcoholStatement: 'previous_da_statement',
  drugAlcoholRecordsRequest: 'da_records_request',
  drugAlcoholEmployeeCertifiedReceipt: 'da_certified_receipt',
  drugAlcoholRecordkeepingLog: 'drug_alcohol_log',
  documentationRefusalToTest: 'refusal_to_test',
  observedBehaviorReasonableSuspicion: 'reasonable_suspicion',
  documentationActualKnowledgeViolation: 'actual_knowledge',
  driverStatementOnDutyHours: 'on_duty_hours',
  certificationComplianceDriverLicense: 'dqf_review'
}

/** 1.0's upload fields and the 2.0 slot each goes in. */
const DQF_FILE_SLOTS: Record<string, string> = {
  ...Object.fromEntries(Object.entries(DQF_DOCUMENTS).map(([field, slot]) => [`${field}Copy`, slot])),
  driversApplicationCopy: 'application',
  driversLicenseCopy: 'license',
  licenseFrontUpload: 'license',
  licenseFrontUrl: 'license',
  licenseBackUpload: 'license',
  licenseBackUrl: 'license',
  driversLicenseFront: 'license',
  driversLicenseBack: 'license',
  medicalCertCopy: 'medical_certificate',
  medicalCard: 'medical_certificate',
  mvrAnnualCopy: 'mvr',
  mvrCompletedCopy: 'mvr',
  diabeticEyeExamCopy: 'diabetic_eye_exam'
}

/** What 1.0 calls the documents a note or the file's own notes name. */
const dqfSlotLabel = (slot: string) => DOT_DOCUMENTS.find(item => item.key === slot)?.label || DOT_CREDENTIAL_LABELS[slot as DotCredentialSlot] || slot

/** 1.0 hides these from Producers Rice Mill's worksheet, on top of the ones it hides from everyone. */
export const PRODUCERS_HIDDEN_DOT_DOCUMENTS = ['on_duty_hours', 'previous_da_statement', 'da_records_request', 'da_certified_receipt', 'actual_knowledge']

/** 1.0's own test (its tenant key) for the DOT rules it hard-codes for Producers Rice Mill. */
export const isProducersTenant = (tenant: Row) => [tenant.tenant_key, tenant.slug].some(value => text(value).toLowerCase() === 'producers-rice-mill')

/** 2.0's DOT settings saying what 1.0 hard-codes for Producers: over 2.0's default hidden list only, never one the company chose. */
export const producersDotSettingsSql = (organizationId: string) => {
  const list = (keys: string[]) => `array[${keys.map(key => `'${key}'`).join(', ')}]::text[]`
  const defaults = list(DOT_DEFAULT_HIDDEN_DOCUMENTS)
  const current = 'public.forge_dot_settings.hidden_document_types'

  return (
    `insert into public.forge_dot_settings (organization_id, hidden_document_types, dot_drivers_are_company_drivers) values ('${organizationId}', ${list([...DOT_DEFAULT_HIDDEN_DOCUMENTS, ...PRODUCERS_HIDDEN_DOT_DOCUMENTS])}, true)` +
    ` on conflict (organization_id) do update set hidden_document_types = case when ${current} <@ ${defaults} and ${current} @> ${defaults} then excluded.hidden_document_types else ${current} end, dot_drivers_are_company_drivers = true;`
  )
}

export type DotKind = 'dvir' | 'roster' | 'fleet_vehicle' | 'dqf' | 'roadside_inspection' | 'accident' | 'drug_alcohol' | 'company' | 'other'

const DOT_CATEGORY_KINDS: Record<string, DotKind> = { roadside: 'roadside_inspection', accidents: 'accident', accident: 'accident', drug_alcohol: 'drug_alcohol', company: 'company' }

/**
 * What a row of 1.0's one DOT table is. The category 1.0 saved decides; without a telling one, the same words 1.0's
 * screens look for do. Rows 1.0 seeded by mistake from its roster, and copies of fleet vehicles, are those records.
 */
export const dotKind = (row: Row): DotKind => {
  const payload = unwrapPayload(row.source_payload)

  if (isDvirRecord(row) || isDvirFromInspection(row)) return 'dvir'
  const seeded = text(payload.seededFrom).toLowerCase()
  const collection = text(row.source_collection).toLowerCase()
  const path = text(row.source_path).toLowerCase()

  if (/industrial_fleet_drivers|is_company_driver/.test(seeded) || ['companyvehicledrivers', 'personneldriverqualification'].includes(collection) || path.includes('companyvehicledrivers')) return 'roster'
  if (seeded.includes('industrial_fleet_vehicles')) return 'fleet_vehicle'
  if (collection === 'dotaccidentsfromincidents' || seeded.includes('industrial_incidents')) return 'accident'
  const category = fleetKey(payload.category).replace(/_*&_*|_and_/g, '_')

  if (DOT_CATEGORY_KINDS[category]) return DOT_CATEGORY_KINDS[category]
  const hay = [row.source_document_id, row.source_path, row.source_collection, row.title, payload.sourceDocumentId, payload.recordNumber, payload.category, payload.createdByName, payload.seededFrom].map(text).join(' ').toLowerCase()

  // 1.0's server rule for a DQF, which is what sets a person as a DOT driver there.
  if (/\bdrv-\d{4}-\d+\b|dqf\s*import/.test(hay) || collection.includes('dqf') || category.includes('dqf') || payload.dqf === true || category.includes('driver')) return 'dqf'
  const words = `${hay} ${text(payload.recordType)} ${text(payload.type)}`.toLowerCase()

  if (/\broadside\b|out[-\s]?of[-\s]?service|\boos\b|level (i|ii|iii) inspection/.test(words)) return 'roadside_inspection'
  if (/\baccidents?\b|\bcrash(es)?\b|\bcollisions?\b/.test(words)) return 'accident'
  if (/drug[\s-]*(&|and)?[\s-]*alcohol|\bdapm\b|\bda\b testing|\bclearinghouse\b/.test(words)) return 'drug_alcohol'
  if (collection.includes('company')) return 'company'

  return 'other'
}

/** The 1.0 ids and employee number that can name a DOT record's person, in the order 1.0 tries them. */
export const dotPersonKeys = (row: Row) => {
  const payload = unwrapPayload(row.source_payload)
  const details = unwrapPayload(payload.details)

  return {
    ids: [...new Set([row.personnel_id, payload.personnelId, payload.id, payload._id, payload.firebaseId, payload.docId].map(text).filter(Boolean))],
    employeeNumber: text(payload.employeeNumber || details.employeeNumber || payload.employee_number) || null,
    name: cleanName(payload.driverName || payload.workerName || payload.personnelName || [payload.firstName, payload.lastName].map(text).filter(Boolean).join(' ')) || null
  }
}

/** An employee number as 1.0 compares them: with or without "EMP-". */
export const employeeKey = (value: unknown) => text(value).toLowerCase().replace(/^emp-?/, '')

const filled = (value: unknown) => !(value === null || value === undefined || (typeof value === 'string' && !value.trim()) || (Array.isArray(value) && !value.length))

/** A 1.0 DQF row as its worksheet reads it: `details`, then the top level over it, then the older field names. */
const dqfSheet = (row: Row): Row => {
  const payload = unwrapPayload(row.source_payload)
  const sheet: Row = {}

  for (const source of [unwrapPayload(payload.details), payload]) {
    for (const [key, value] of Object.entries(source)) if (key !== 'details' && filled(value)) sheet[key] = value
  }
  const fallbacks: [string, string][] = [
    ['cdlNumber', 'licenseNumber'],
    ['cdlIssuingState', 'licenseState'],
    ['cdlExpiry', 'licenseExpiryDate'],
    ['medicalCertExpiry', 'medicalCardExpiry'],
    ['mvrAnnual', 'nextMvrDueDate'],
    ['mvrReleaseForm', 'mvrReleaseDate']
  ]

  // The spreadsheet import saved the MVR's expiry as its last pull date too, so there that one isn't a pull date.
  if (!/dqf_xlsx/i.test(text(row.source_system)) && !/dqfworkbookimport/i.test(text(row.source_collection))) fallbacks.push(['mvrCompleted', 'lastMvrDate'])
  for (const [key, older] of fallbacks) if (!filled(sheet[key]) && filled(sheet[older])) sheet[key] = sheet[older]

  return sheet
}

export type DqfFile = { slot: string; label: string; field: string; documentId: string | null; dataUrl: string | null; gone: boolean; url: string | null; fileName: string; contentType: string; uploadedAt: string | null }

/** Every file on a 1.0 DQF row, once: 1.0 repeats a file at the top level, under `details` and in older fields. */
export const dqfFiles = (row: Row): DqfFile[] => {
  const payload = unwrapPayload(row.source_payload)
  const files: DqfFile[] = []
  const seen = new Set<string>()

  for (const source of [payload, unwrapPayload(payload.details)]) {
    for (const [field, slot] of Object.entries(DQF_FILE_SLOTS)) {
      let value: unknown = source[field]

      if (typeof value === 'string' && /^\s*[[{"]/.test(value)) {
        try {
          value = JSON.parse(value)
        } catch {
          continue
        }
      }

      for (const item of Array.isArray(value) ? value : [value]) {
        if (!item || (typeof item !== 'string' && typeof item !== 'object')) continue
        const entry: Row = typeof item === 'string' ? { url: item } : (item as Row)
        const refs = [entry.documentId, entry.url, entry.dataUrl, entry.downloadURL, entry.downloadUrl, entry.src, entry.href].map(text).filter(Boolean)
        const ref = refs.find(value => UUID_PATTERN.test(value)) || refs.find(value => value.startsWith('data:') && value !== 'data:omitted') || refs[0]

        // A word such as "Yes" in an upload field isn't a file.
        if (!ref || (typeof item === 'string' && !UUID_PATTERN.test(ref) && !/^(data:|https?:|gs:|\/|tenants\/)/i.test(ref))) continue
        const id = `${slot}|${UUID_PATTERN.test(ref) ? ref.toLowerCase() : ref === 'data:omitted' ? `${ref}|${text(entry.name)}` : ref}`

        if (seen.has(id)) continue
        seen.add(id)
        const isData = ref.startsWith('data:')

        files.push({
          slot,
          label: dqfSlotLabel(slot),
          field,
          documentId: UUID_PATTERN.test(ref) ? ref.toLowerCase() : null,
          dataUrl: isData && ref !== 'data:omitted' ? ref : null,
          gone: ref === 'data:omitted',
          url: !isData && !UUID_PATTERN.test(ref) ? ref : null,
          fileName: text(entry.fileName || entry.name || entry.originalFilename) || (!isData && !UUID_PATTERN.test(ref) ? lastPathPart(ref) : '') || slot.replace(/_/g, '-'),
          contentType: text(entry.contentType || entry.mimeType).toLowerCase().replace('image/jpg', 'image/jpeg'),
          uploadedAt: safeIso(entry.uploadedAt)
        })
      }
    }
  }

  return files
}

/** The number 1.0 gave a DQF in Firebase (DRV-2024-0012), wherever the row still has it. */
const drvNumber = (row: Row) => {
  const payload = unwrapPayload(row.source_payload)

  return /\bDRV-\d{4}-\d+/i.exec([payload.recordNumber, row.source_document_id, payload.sourceDocumentId, row.source_path, row.title].map(text).join(' '))?.[0].toUpperCase() || null
}

/**
 * One person's 1.0 DQF rows as one 2.0 DQF. 1.0 shows several rows for a person as one profile, the latest saved value
 * winning, so they are merged that way here. Credentials become the file's columns; each worksheet date becomes when
 * that document was placed in the file. 1.0's yearly MVR date is when it runs out. Text 1.0 has where a date belongs
 * counts as on file, as it does in 1.0, and is kept in the file's notes.
 */
export const mapDqf = (rows: Row[]) => {
  const newest = [...rows].sort((a, b) => Date.parse(text(b.updated_at) || '0') - Date.parse(text(a.updated_at) || '0'))
  const sheet: Row = Object.assign({}, ...[...newest].reverse().map(dqfSheet))
  const notes: string[] = []
  const kept: string[] = []
  const value = (key: string) => (typeof sheet[key] === 'object' ? firestoreValue(sheet[key]) : sheet[key])
  const day = (key: string) => {
    const raw = text(value(key))

    return raw ? asDate(raw) : null
  }
  const credential = (key: string, label: string) => {
    const on = day(key)

    if (!on && text(value(key))) {
      kept.push(`${label} in Forge 1.0: ${text(value(key))}`)
      notes.push(`its ${label.toLowerCase()} isn't a date in 1.0; it is kept in the file's notes. Set the date in 2.0.`)
    }

    return on
  }
  const yesNo = (key: string) => {
    const raw = value(key)

    return raw === true || /^(yes|y|true)$/i.test(text(raw)) ? 'yes' : raw === false || /^(no|n|false)$/i.test(text(raw)) ? 'no' : /^n\/?a$/i.test(text(raw)) ? 'na' : null
  }
  const rawState = text(value('cdlIssuingState')).toUpperCase()
  const state = /^[A-Z]{2}$/.test(rawState) ? rawState : null

  if (rawState && !state) {
    kept.push(`License state in Forge 1.0: ${rawState}`)
    notes.push("its license state isn't a two-letter state; it is kept in the file's notes.")
  }
  const archived = newest.every(row => row.archived_at)
  const reason = text(unwrapPayload(newest[0].source_payload).archivedReason)
  const file = {
    license_class: /non[\s_-]*cdl/i.test(text(value('driverLicenseClass'))) ? 'non_cdl' : 'cdl',
    license_number: text(value('cdlNumber')) || null,
    license_state: state,
    license_expires_on: credential('cdlExpiry', 'License expiration'),
    driver_restrictions: text(value('driverRestrictions')) || null,
    medical_certificate_expires_on: credential('medicalCertExpiry', 'Medical certificate expiration'),
    national_registry_number: text(value('nationalRegistryNumber')) || null,
    registry_verified: yesNo('medicalExaminerNationalRegistryVerificationStatus') === 'yes',
    diabetic_eye_exam_expires_on: credential('diabeticEyeExamExpiry', 'Diabetic eye exam expiration'),
    mvr_completed_on: credential('mvrCompleted', 'MVR completed'),
    mvr_expires_on: credential('mvrAnnual', 'Annual MVR')
  }
  const texts: Record<string, Row> = {
    road_test: { driver_signature: text(value('certificationOfRoadTestDriverSignature')), examiner: text(value('certificationOfRoadTestPreceptorSignature')) },
    registry_verification: { examiner_registration_number: text(value('medicalExaminerRegistrationNumber')) },
    dqf_review: { evaluator: text(value('certificationComplianceEvaluatorName')), notes: text(value('dqfReviews')) }
  }
  const documents = Object.entries(DQF_DOCUMENTS).flatMap(([field, type]) => {
    const raw = text(value(field))
    const placed = day(field)
    let onFile = type === 'dqf_review' ? yesNo('certificationComplianceOnFile') : type === 'registry_verification' ? yesNo('medicalExaminerNationalRegistryVerificationStatus') : null

    if (raw && !placed) {
      onFile = yesNo(field) || 'yes'
      if (!yesNo(field)) {
        kept.push(`${dqfSlotLabel(type)} in Forge 1.0: ${raw}`)
        notes.push(`its ${dqfSlotLabel(type)} has text instead of a date in 1.0; it is marked on file, as in 1.0, and the text is kept in the file's notes.`)
      }
    }
    const values = Object.fromEntries(Object.entries(texts[type] || {}).filter(([, item]) => item))

    return placed || onFile || Object.keys(values).length ? [{ document_type: type, placed_on: placed, on_file: onFile, text_values: values }] : []
  })

  // What 1.0 kept on the worksheet that 2.0 has no field for.
  for (const [key, label] of [
    ['cdlClass', 'CDL class'],
    ['endorsements', 'Endorsements'],
    ['medicalExaminer', 'Medical examiner'],
    ['terminalCode', 'Terminal'],
    ['drugAlcoholTestRandom', 'Random drug and alcohol test'],
    ['drugAlcoholTestNotification', 'Drug and alcohol test notification']
  ]) {
    const raw = text(value(key))

    if (raw) kept.push(`${label} in Forge 1.0: ${raw}`)
  }
  const numbers = [...new Set(newest.map(drvNumber).filter(Boolean))]

  if (numbers.length) kept.unshift(`Forge 1.0 file ${numbers.join(', ')}.`)
  const files: DqfFile[] = []
  const seen = new Set<string>()

  for (const entry of newest.flatMap(dqfFiles)) {
    const id = `${entry.slot}|${entry.documentId || entry.dataUrl || entry.url || `gone|${entry.fileName}`}`

    if (!seen.has(id)) files.push(entry)
    seen.add(id)
  }

  return {
    file: { ...file, notes: [text(value('notes')), kept.join('\n')].filter(Boolean).join('\n\n') || null, created_at: rows.map(row => isoOf(row.created_at)).filter(Boolean).sort()[0] || null },
    archivedAt: archived ? isoOf(newest[0].archived_at) : null,
    archivedReason: !archived ? null : reason === 'personnel_is_dot_driver_off' ? 'dot_driver_off' : reason === 'personnel_terminated_or_archived' ? 'personnel_inactive' : 'manual',
    workerClassification: text(value('workerClassification')) || null,
    documents,
    files,
    notes
  }
}

const DOT_OWN_KEYS = new Set(
  'id _id docId firebaseId title name category dqf status recordDate dueDate notes details personnelId employeeNumber employee_number workerName driverName personnelName firstName middleName middleInitial lastName displayName reportedBy createdByName siteId siteName locationText location departmentId departmentName companyName divisionName recordType type seededFrom incidentId fleetVehicleId recordNumber dqfSeedVersion dqfSourceFile createdAt updatedAt archivedReason archivedFromStatus closedAt completedAt'.split(' ')
)
const DOT_PRIVATE = /licen[cs]e(number|state|expiry|class|front|back|copy)|^cdl|dateofbirth|birthdate|^dob$|ssn|social|medical|diabet|restriction/i
const DOT_INTERNAL = /^(firebase|tenant|source|created|updated)|upload|dataurl|signature|copy$|count$|url$/i
const spaced = (key: string) => {
  const words = key.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/_/g, ' ').toLowerCase()

  return words === 'vin' ? 'VIN' : words.charAt(0).toUpperCase() + words.slice(1)
}

/**
 * A 1.0 DOT record that isn't a DQF or DVIR (roadside, accident, drug and alcohol, company, other) as a 2.0 one. 1.0 had
 * no fields of its own for these, so its notes and whatever else was typed go in the description. License, birth date
 * and medical details are left out. An accident 1.0 made from an incident is a short entry that names the incident,
 * whose details are on the copied incident.
 */
export const mapDotRecord = (row: Row, kind: DotKind) => {
  const payload = unwrapPayload(row.source_payload)
  const notes: string[] = []
  const status = text(row.status).toLowerCase()
  const closed = Boolean(row.archived_at) || /closed|complet|archiv|resolv/.test(status)
  const recordDate = fleetDate(row.record_date) || asDate(text(firestoreValue(payload.recordDate)))
  const fromIncident = text(row.source_collection) === 'dotAccidentsFromIncidents' || /industrial_incidents/i.test(text(payload.seededFrom))
  let dueOn = fromIncident ? null : asDate(text(firestoreValue(payload.dueDate)))

  if (dueOn && recordDate && dueOn < recordDate) {
    notes.push(`its due date (${dueOn}) is before its date (${recordDate}); the due date is left off.`)
    dueOn = null
  }
  const person = dotPersonKeys(row).name
  const lines: string[] = []

  if (fromIncident) lines.push(`Added in Forge 1.0 from the incident "${text(row.title) || 'untitled'}". The details are on the incident.`)
  else {
    if (text(payload.notes)) lines.push(text(payload.notes))
    const extra: string[] = []
    let left = false

    for (const [key, raw] of Object.entries({ ...unwrapPayload(payload.details), ...payload })) {
      const value = text(typeof raw === 'object' ? '' : raw)

      if (!value || value.length > 2000 || DOT_OWN_KEYS.has(key) || DOT_INTERNAL.test(key) || UUID_PATTERN.test(value)) continue
      if (DOT_PRIVATE.test(key)) left = true
      else extra.push(`${spaced(key)}: ${raw === true ? 'Yes' : raw === false ? 'No' : value}`)
    }
    if (extra.length) lines.push(extra.join('\n'))
    if (left) notes.push("license, birth date or medical details typed on it aren't copied; 2.0 keeps those on the driver's qualification file.")
  }
  if (row.archived_at) lines.push(`Archived in Forge 1.0 on ${text(isoOf(row.archived_at)).slice(0, 10)}.`)
  const title = cleanName(row.title) || cleanName(payload.title) || person || 'DOT record'

  return {
    personName: person,
    place: text(payload.locationText || payload.location || payload.siteName) || null,
    siteId: text(row.site_id || payload.siteId) || null,
    record: { category: kind, title: title.slice(0, 300), record_date: recordDate, due_on: dueOn, status: closed ? 'closed' : 'open', created_at: isoOf(row.created_at) },
    closedAt: closed ? safeIso(payload.closedAt) || safeIso(payload.completedAt) || isoOf(row.archived_at || row.updated_at || row.created_at) : null,
    lines,
    notes
  }
}

/** What a link keeps of a 1.0 DOT row: what it was and where it came from, never license, medical, drug-test or file details. */
export const dotSnapshot = (row: Row) => {
  const payload = unwrapPayload(row.source_payload)
  const keep = ['category', 'recordType', 'seededFrom', 'recordNumber', 'incidentId', 'fleetVehicleId', 'workerClassification', 'employmentStatus', 'hireDate', 'terminalCode', 'reportedBy', 'archivedReason', 'archivedFromStatus', 'dqf']
  // The spreadsheet import used the license number as the record's own id.
  const isLicense = /cdl:/i.test(`${text(row.source_document_id)} ${text(row.source_path)}`)

  return {
    id: row.id,
    title: row.title,
    status: row.status,
    record_date: row.record_date,
    personnel_id: row.personnel_id,
    site_id: row.site_id,
    source_system: row.source_system,
    source_collection: row.source_collection,
    source_document_id: isLicense ? null : row.source_document_id,
    created_at: row.created_at,
    updated_at: row.updated_at,
    archived_at: row.archived_at,
    source_payload: Object.fromEntries(keep.filter(key => filled(payload[key]) && typeof payload[key] !== 'object').map(key => [key, payload[key]]))
  }
}

// ---------------------------------------------------------------------------
// Document Control (port slice 40)
// ---------------------------------------------------------------------------

/** 1.0's largest controlled document (industrial-document-control.service.ts). */
export const MAX_CONTROLLED_DOCUMENT_BYTES = 50_000_000

/** 1.0's document status as its app reads it (document-control-workflow.ts, normalizeDocWorkflow). */
export const documentWorkflow = (raw: unknown): 'draft' | 'in_review' | 'published' | 'obsolete' => {
  const value = text(raw).toUpperCase()

  if (value === 'IN_REVIEW') return 'in_review'
  if (['PUBLISHED', 'ACTIVE', 'APPROVED'].includes(value)) return 'published'
  if (['OBSOLETE', 'ARCHIVED'].includes(value)) return 'obsolete'

  return 'draft'
}

/** Why a version's file can't be recorded in 2.0, or null. 1.0 serves only files in the company's own folder. */
export const documentVersionProblem = (row: Row, tenantPrefix: string) => {
  const size = Number(row.content_length)

  if (row.archived_at) return 'deleted in 1.0'
  if (text(row.status).toUpperCase() === 'PENDING_UPLOAD') return 'its upload never finished in 1.0'
  if (!text(row.storage_key)) return '1.0 has no stored file for it'
  if (!text(row.storage_key).startsWith(tenantPrefix)) return "its file isn't in this company's 1.0 storage"
  if (!(size >= 1 && size <= MAX_CONTROLLED_DOCUMENT_BYTES)) return `its size (${row.content_length} bytes) isn't between 1 byte and 50 MB`

  return null
}

export type PlannedDocument = {
  /** The versions 2.0 can keep, in 1.0's order. */
  versions: { row: Row; status: 'draft' | 'in_review' | 'approved' | 'superseded' }[]

  /** Approved and superseded versions in the order they were published; the approved one, if any, is last. */
  published: Row[]
  currentId: string | null
  status: 'draft' | 'in_review' | 'published' | 'obsolete'
  notes: string[]
}

/**
 * How a 1.0 document stands in 2.0, given the versions that can be copied. 2.0 allows one approved version and one in
 * review, a published document always has an approved version, and an archived document keeps its status beside the
 * archive date (1.0 made every archived document obsolete, even a draft).
 */
export const planDocument = (document: Row, usable: Row[]): PlannedDocument => {
  const notes: string[] = []
  const rows = [...usable].sort((a, b) => Number(a.version_number) - Number(b.version_number))
  const statusOf = (row: Row) => text(row.workflow_status).toUpperCase()
  const wanted = documentWorkflow(document.workflow_status)
  const publishedAt = (row: Row) => Date.parse(text(row.approved_at)) || 0
  const approved = rows.filter(row => statusOf(row) === 'APPROVED')
  const pointer = document.current_approved_version_id ? String(document.current_approved_version_id) : null
  const current = rows.find(row => pointer && String(row.id) === pointer) || (pointer ? null : [...approved].sort((a, b) => publishedAt(a) - publishedAt(b)).pop()) || null

  if (pointer && !current) notes.push("its current version's file couldn't be copied")
  const inReview = wanted === 'obsolete' || document.archived_at ? [] : rows.filter(row => statusOf(row) === 'IN_REVIEW' && row !== current)
  // 2.0 reviews one version at a time: the newest submitted one.
  const reviewing = inReview[inReview.length - 1] || null

  if (inReview.length > 1) notes.push(`${inReview.length} versions were in review at once; 2.0 reviews one at a time, so only version ${reviewing!.version_number} still is and the others are drafts`)
  const versions = rows.map(row => ({
    row,
    status: row === current ? ('approved' as const) : ['APPROVED', 'SUPERSEDED'].includes(statusOf(row)) ? ('superseded' as const) : row === reviewing ? ('in_review' as const) : ('draft' as const)
  }))
  const published = [
    ...versions
      .filter(item => item.status === 'superseded')
      .map(item => item.row)
      .sort((a, b) => publishedAt(a) - publishedAt(b) || Number(a.version_number) - Number(b.version_number)),
    ...(current ? [current] : [])
  ]
  const obsolete = wanted === 'obsolete' && (Boolean(current || pointer) || !document.archived_at)

  if (wanted === 'published' && !current) notes.push('1.0 shows it as published, but it has no approved version in 2.0; it is a draft')

  return {
    versions,
    published,
    currentId: current ? String(current.id) : null,
    status: obsolete ? 'obsolete' : reviewing ? 'in_review' : current ? 'published' : 'draft',
    notes
  }
}

/**
 * Whether 2.0 asks people to acknowledge a document. 1.0 asked for the versions approved with a requirement; a document
 * not approved yet gets 2.0's default, as 1.0 would have asked on approval.
 */
export const documentNeedsAcknowledgment = (currentId: string | null, requirements: Row[]) =>
  !currentId || requirements.some(row => String(row.version_id) === currentId && row.required !== false && !row.archived_at)

/** 1.0's distribution scope as 2.0's, or null when it isn't one 1.0 used. */
export const documentScope = (raw: unknown): 'organization' | 'location' | 'department' | 'role' | null =>
  (({ TENANT: 'organization', SITE: 'location', DEPARTMENT: 'department', ROLE: 'role' }) as const)[text(raw).toUpperCase() as 'TENANT'] || null

/** A folder name as 2.0 keeps it. */
export const documentFolderName = (raw: unknown) => text(raw).replace(/\s+/g, ' ').slice(0, 120).trim() || null

// ---------------------------------------------------------------------------
// Emergency alerts (port slice 41)
// ---------------------------------------------------------------------------

/** What to do with 1.0's address for digital signs, which 2.0 doesn't have: hold the switch, or leave it behind. */
export const ALERT_SIGN_CHOICES = ['wait', 'leave'] as const

/** 2.0's limits for an alert somebody writes (forgeEmergencyRules.ts cleanAlertMessage). */
const ALERT_LIMITS = { headline: 120, message: 1000, instructions: 2000 }

const ALERT_TYPE: Record<string, string> = {
  GENERAL: 'general',
  FIRE: 'fire',
  WEATHER: 'severe_weather',
  SEVERE_WEATHER: 'severe_weather',
  SHELTER_IN_PLACE: 'shelter_in_place',
  EVACUATION: 'evacuation',
  MEDICAL: 'medical',
  SECURITY: 'security',
  HAZMAT: 'chemical_release',
  CHEMICAL_RELEASE: 'chemical_release',
  UTILITY_FAILURE: 'utility_failure',
  ALL_CLEAR: 'general'
}

/** 1.0's alert type and severity as 2.0's. 1.0 took any text; one it didn't offer is general, or severe (1.0's default). */
export const alertKind = (row: Row) => {
  const type = text(row.alert_type).toUpperCase()
  const severity = text(row.severity).toLowerCase()
  const notes: string[] = []

  if (!ALERT_TYPE[type]) notes.push(`its type "${text(row.alert_type)}" isn't one 2.0 has; it is General`)
  const known = ['extreme', 'severe', 'moderate', 'minor'].includes(severity)

  if (!known) notes.push(`its severity "${text(row.severity)}" isn't one 2.0 has; it is Severe`)

  return { alert_type: ALERT_TYPE[type] || 'general', severity: known ? severity : 'severe', notes }
}

/**
 * 1.0's short message, detailed message and instructions as 2.0's message and instructions, nothing cut. `fits`: within
 * what 2.0 lets somebody send, so a template can be offered.
 */
export const alertWords = (row: Row) => {
  const headline = text(row.headline).replace(/\s+/g, ' ')
  const short = text(row.short_message)
  const detailed = text(row.detailed_message) === short ? '' : text(row.detailed_message)
  const together = [short, detailed].filter(Boolean).join('\n\n')
  const joined = together.length <= ALERT_LIMITS.message
  const instructions = [joined ? '' : detailed, text(row.instructions)].filter(Boolean).join('\n\n')

  return {
    headline: headline || short.slice(0, 120) || 'Emergency alert',
    message: (joined ? together : short.slice(0, ALERT_LIMITS.message)) || headline || 'Emergency alert',
    instructions: instructions || null,
    fits: headline.length <= ALERT_LIMITS.headline && instructions.length <= ALERT_LIMITS.instructions
  }
}

/** Where a 1.0 alert stands: still going, over, written but never sent, or canceled before it was sent. */
export const alertState = (row: Row): 'active' | 'finished' | 'unsent' | 'canceled' => {
  const status = text(row.status).toUpperCase()

  if (['ACTIVE', 'UPDATING'].includes(status)) return 'active'
  if (['CANCELLED', 'CANCELED'].includes(status)) return 'canceled'
  if (['DRAFT', 'PENDING_APPROVAL', 'APPROVED'].includes(status) || !row.issued_at) return 'unsent'

  return 'finished'
}

/** A step of an alert as 2.0's timeline keeps it. 1.0 repeated the all-clear's message as its instructions. */
export const alertStep = (row: Row) => {
  const change = text(row.change_type).toUpperCase()

  if (change === 'ALL_CLEAR') {
    const message = text(row.short_message) || 'All clear.'
    const instructions = text(row.instructions)

    return { kind: 'all_clear' as const, headline: text(row.headline) || 'ALL CLEAR', message, instructions: instructions && instructions !== message ? instructions : null }
  }
  const { headline, message, instructions } = alertWords(row)

  return { kind: change === 'ISSUE' || change === 'DRILL' ? ('issued' as const) : ('update' as const), headline, message, instructions }
}

const NO_TEXT: Record<string, string> = {
  NO_MOBILE_NUMBER: 'No phone number',
  INVALID_PHONE: 'Phone number not valid',
  INVALID_DESTINATION: 'Phone number not valid',
  OPTED_OUT: 'Opted out of texts',
  SMS_NOT_AUTHORIZED: "Hadn't agreed to texts",
  DUPLICATE_NUMBER: 'Number shared with someone else who was texted',
  TERMINATED: 'No longer employed',
  INACTIVE: 'Not an active employee',
  INACTIVE_EMPLOYEE: 'Not an active employee',
  SELF_ACK_FIELD: "Wasn't on the list; acknowledged it in the app",
  PROVIDER_NOT_CONFIGURED: "1.0's texting wasn't set up",
  DEMO_TENANT_BLOCKED: 'Demo company: no texts go out'
}

/** How 1.0's text to one person went. Null status: the alert didn't use texts. Never the phone number. */
export const alertText = (usedTexts: boolean, recipient: Row, delivery: Row | null) => {
  if (!usedTexts) return { text_status: null, text_note: null }
  const status = text(delivery?.status).toUpperCase()
  const code = text(delivery ? delivery.failure_code : recipient.exclusion_reason).toUpperCase()
  const reason = NO_TEXT[code] || null

  if (status === 'DELIVERED') return { text_status: 'delivered' as const, text_note: null }
  if (status === 'SENT') return { text_status: 'sent' as const, text_note: null }
  if (status === 'FAILED') return { text_status: 'failed' as const, text_note: reason }
  // 1.0's test mode was accepted by the carrier service but never sent on.
  if (status === 'ACCEPTED') return { text_status: 'not_sent' as const, text_note: "1.0's texting was in test mode" }

  return { text_status: 'not_sent' as const, text_note: reason }
}

export type PlannedAlertGroup = { locationIds: string[]; departmentIds: string[]; personnelIds: string[]; archived: boolean; notes: string[]; skip: string | null }

/**
 * A 1.0 alert group as a 2.0 saved group, in 1.0's own ids. 1.0's rule groups took people at any of the sites AND in any
 * of the departments; a 2.0 group is everyone in either. Departments that belong to one of those sites say the same
 * alone; otherwise the people who match today are listed by name.
 */
export const planAlertGroup = (group: Row, members: Row[], personnel: Row[], departments: Row[], now: Date): PlannedAlertGroup => {
  const list = (value: unknown) => (Array.isArray(value) ? value : []).map(text).filter(Boolean)
  const notes: string[] = []
  const archived = group.enabled === false || Boolean(group.expires_at && Date.parse(String(group.expires_at)) < now.getTime())
  const plan = { locationIds: [] as string[], departmentIds: [] as string[], personnelIds: [] as string[], archived, notes, skip: null as string | null }

  if (!group.dynamic && text(group.group_type).toUpperCase() !== 'DYNAMIC') {
    plan.personnelIds = [...new Set(members.map(row => text(row.personnel_id)))]
    if (!plan.personnelIds.length) plan.skip = 'it has no members'

    return plan
  }
  const rules = record(group.rule_json) || {}
  const sites = [...new Set([...list(rules.locationIds ?? rules.location_ids), ...list([group.location_id])])]
  const wanted = [...new Set([...list(rules.departmentIds ?? rules.department_ids), ...list([group.department_id])])]

  if (!sites.length && !wanted.length) plan.skip = 'it was everyone in the company; choose "Everyone in the company" in 2.0 instead'
  else if (!wanted.length) plan.locationIds = sites
  else if (!sites.length) plan.departmentIds = wanted
  else {
    const siteOf = new Map(departments.map(row => [text(row.id), text(row.site_id)]))

    if (wanted.every(id => sites.includes(siteOf.get(id) || ''))) plan.departmentIds = wanted
    else {
      plan.personnelIds = personnel
        .filter(row => !row.archived_at && text(row.status).toUpperCase() === 'ACTIVE' && sites.includes(text(row.site_id)) && wanted.includes(text(row.department_id)))
        .map(row => text(row.id))
      if (plan.personnelIds.length) notes.push('1.0 worked out its members by site and department together, which 2.0 groups can\'t; the people in it now are listed by name, so keep it up to date in 2.0')
      else plan.skip = 'nobody is at its sites and in its departments'
    }
  }

  return plan
}

// ---------------------------------------------------------------------------
// Messaging (port slice 42)
// ---------------------------------------------------------------------------

export type PlannedConversation = {
  type: 'direct' | 'group'
  title: string | null
  description: string | null

  /** For a direct conversation between two people with a 2.0 login: their 1.0 ids. 2.0 keeps one conversation per pair. */
  pair: [string, string] | null
  ownerId: string | null

  /** Its name or description is longer than 2.0 keeps. */
  cut: boolean
}

/**
 * A 1.0 conversation as 2.0 keeps it. 1.0's channels work as its groups do. A group with no name is called after its
 * people, as 1.0 showed it. A direct conversation with somebody who has no 2.0 login is named after them, because 2.0
 * has nobody to name it after.
 */
export const planConversation = (thread: Row, members: Row[], nameOf: (userId: string) => string, hasLogin: (userId: string) => boolean): PlannedConversation => {
  const ordered = [...members].sort((a, b) => Date.parse(String(a.joined_at)) - Date.parse(String(b.joined_at)) || text(a.user_id).localeCompare(text(b.user_id)))
  const ids = [...new Set(ordered.map(row => text(row.user_id)))]
  const names = (list: string[]) => list.map(nameOf)

  if (text(thread.thread_type).toUpperCase() === 'DIRECT') {
    const both = ids.length === 2 && ids.every(hasLogin)

    return {
      type: 'direct',
      title: both ? null : names(ids.filter(id => !hasLogin(id))).join(', ').slice(0, 120).trim() || null,
      description: null,
      pair: both ? ([...ids].sort() as [string, string]) : null,
      ownerId: null,
      cut: false
    }
  }
  const title = text(thread.title).replace(/\s+/g, ' ') || names(ids.slice(0, 3)).join(', ') + (ids.length > 3 ? ` +${ids.length - 3}` : '') || 'Group conversation'
  const description = text(thread.description)
  const owner = ordered.find(row => text(row.role).toUpperCase() === 'OWNER' && hasLogin(text(row.user_id)))

  return {
    type: 'group',
    title: title.slice(0, 120).trim(),
    description: description.slice(0, 1000).trim() || null,
    pair: null,
    ownerId: owner ? text(owner.user_id) : null,
    cut: title.length > 120 || description.length > 1000
  }
}

/** Messages in the order they were sent. */
export const inSendOrder = (messages: Row[]) => [...messages].sort((a, b) => Date.parse(String(a.created_at)) - Date.parse(String(b.created_at)) || text(a.id).localeCompare(text(b.id)))

/**
 * How many of these messages, from the first, somebody has read: up to the first that somebody else wrote after the
 * person last read its conversation. `readAt`: when they last read each 1.0 conversation.
 */
export const readUpTo = (messages: Row[], userId: string, readAt: Map<string, unknown>) => {
  const unread = messages.findIndex(row => {
    const at = readAt.get(text(row.thread_id))

    return text(row.sender_user_id) !== userId && !row.deleted_at && (!at || Date.parse(String(row.created_at)) > Date.parse(String(at)))
  })

  return unread < 0 ? messages.length : unread
}

/** A message's links: web addresses only, each once. 2.0 shows the address; `titles` are the ones 1.0 showed instead. */
export const messageLinks = (attachments: Row[]) => {
  const links: string[] = []
  const titles: { url: string; title: string; description: string }[] = []

  for (const row of attachments) {
    const url = text(row.link_url)

    if (text(row.attachment_type).toUpperCase() !== 'LINK' || !/^https?:\/\/\S+$/i.test(url) || links.includes(url)) continue
    links.push(url)
    if ((text(row.link_title) && text(row.link_title) !== url) || text(row.link_description)) titles.push({ url, title: text(row.link_title), description: text(row.link_description) })
  }

  return { links, titles }
}

/** The 1.0 message a message answers. */
export const repliedTo = (row: Row) => text(record(record(row.metadata_json)?.replyTo)?.messageId) || null

// ---------------------------------------------------------------------------
// Tasks (port slice 43)
// ---------------------------------------------------------------------------

/** 1.0 wrote a task's status in either case, and as whatever a change said. Assigned and acknowledged work is open. */
const TASK_STATUSES: Record<string, 'open' | 'in_progress' | 'blocked' | 'completed' | 'canceled'> = {
  '': 'open', ACTIVE: 'open', OPEN: 'open', NEW: 'open', PENDING: 'open', ASSIGNED: 'open', ACKNOWLEDGED: 'open', SUBMITTED: 'open', APPROVED: 'open',
  IN_PROGRESS: 'in_progress', STARTED: 'in_progress', BLOCKED: 'blocked', ON_HOLD: 'blocked',
  COMPLETED: 'completed', COMPLETE: 'completed', DONE: 'completed', CLOSED: 'completed', CANCELLED: 'canceled', CANCELED: 'canceled'
}

const TASK_PRIORITIES: Record<string, 'low' | 'normal' | 'high' | 'critical'> = { '': 'normal', LOW: 'low', MEDIUM: 'normal', NORMAL: 'normal', HIGH: 'high', URGENT: 'critical', CRITICAL: 'critical' }

export type TaskContext = {
  timeZone: string
  assigneeCopied: boolean
  departmentName: string | null

  /** The payload's division is one 2.0 has. */
  divisionCopied: boolean
}

/** A 1.0 task in 2.0's terms. 1.0's due date was a day, late once the day was over. */
export const mapTask = (row: Row, context: TaskContext) => {
  const payload = unwrapPayload(row.source_payload)
  const notes: string[] = []
  const rawStatus = text(row.status)
  const rawPriority = text(payload.priority)
  let status = TASK_STATUSES[rawStatus.toUpperCase().replace(/[\s-]+/g, '_')]
  let priority = TASK_PRIORITIES[rawPriority.toUpperCase()]

  if (!status) {
    status = 'open'
    notes.push(`Status "${rawStatus}" isn't a 2.0 status; copied as Open. Review it.`)
  }
  if (!priority) {
    priority = 'normal'
    notes.push(`Priority "${rawPriority}" isn't one 2.0 has; set to Normal. Review it.`)
  }

  const day = asDate(row.due_date) || asDate(payload.dueDate) || asDate(payload.deadlineDate)
  const updatedAt = isoOf(row.updated_at || row.created_at)
  const assignee = cleanName(payload.assigneeName)
  const description = [
    text(payload.description),
    text(payload.notes) !== text(payload.description) ? text(payload.notes) : '',
    !context.assigneeCopied && assignee ? `Assigned in 1.0 to: ${assignee}` : '',
    context.departmentName ? `Department in 1.0: ${context.departmentName}` : '',
    !context.divisionCopied && cleanName(payload.divisionName) ? `Division in 1.0: ${cleanName(payload.divisionName)}` : ''
  ].filter(Boolean)

  if (!context.assigneeCopied && (row.assignee_personnel_id || assignee)) notes.push("Its assignee isn't in 2.0's Personnel; it is copied unassigned.")

  return {
    task: {
      title: cleanName(row.title) || cleanName(payload.title) || 'Task from Forge 1.0',
      description: description.join('\n\n') || null,
      status,
      priority,
      due_at: day ? toInstant({ date: day, time: '23:59', offsetMinutes: null }, context.timeZone) : null,
      completed_at: status === 'completed' ? isoOf(row.completed_at) || updatedAt : null,
      created_at: isoOf(row.created_at),
      updated_at: updatedAt
    },
    acknowledged: rawStatus.toUpperCase() === 'ACKNOWLEDGED',
    createdBy: text(payload.createdByUserId) || null,
    notes
  }
}

const TASK_ACTIVITY: Record<string, [string, string]> = {
  'task.created': ['created', 'Task created'],
  'task.assigned': ['assignment_changed', 'Assignment changed'],
  'task.assign': ['assignment_changed', 'Assignment changed'],
  'task.updated': ['updated', 'Task details updated'],
  'task.acknowledge': ['acknowledged', 'Acknowledged'],
  'task.start': ['started', 'Started'],
  'task.complete': ['completed', 'Task completed'],
  'task.cancel': ['canceled', 'Task canceled'],
  'task.reopen': ['reopened', 'Task reopened'],
  'subtask.created': ['subtask_added', 'Subtask added'],
  'subtask.done': ['subtask_done', 'Subtask done'],
  'subtask.undone': ['subtask_reopened', 'Subtask no longer done'],
  'subtask.archived': ['subtask_removed', 'Subtask removed'],
  'checklist.created': ['checklist_added', 'Checklist item added'],
  'checklist.done': ['checklist_done', 'Checklist item done'],
  'checklist.undone': ['checklist_reopened', 'Checklist item no longer done'],
  'checklist.archived': ['checklist_removed', 'Checklist item removed'],
  'reminder.created': ['reminder_added', 'Reminder set']
}

/** The subtask or checklist item an entry in a task's history is about. */
export const taskActivityItem = (row: Row) => text(record(row.detail_json)?.subtaskId) || text(record(row.detail_json)?.itemId) || null

/** An entry in a task's history. `itemTitle`: the title of the item it is about. */
export const mapTaskActivity = (row: Row, itemTitle: string | null) => {
  const action = text(row.action)
  const [type, message] = TASK_ACTIVITY[action] || ['updated', `In 1.0: ${action.replace(/[._]+/g, ' ')}`]

  return { activity_type: type, message: `${message}${itemTitle ? `: ${itemTitle}` : ''}.`, created_at: isoOf(row.created_at) }
}

// ---------------------------------------------------------------------------
// Safety program records (port slice 44)
// ---------------------------------------------------------------------------

/** Shown elsewhere on the record, or only 1.0's own ids. */
const RECORD_OWN_KEYS = new Set(
  ['id', 'uid', 'docId', 'documentId', 'tenantId', 'organizationId', 'businessId', 'companyId', 'siteId', 'facilityId', 'locationId', 'departmentId', 'personnelId', 'employeeId', 'title', 'displayName', 'category', 'status', 'locationText', 'workerName', 'createdAt', 'updatedAt'].map(key => key.toLowerCase())
)
const RECORD_SECRET = /password|passcode|secret|token|api_?key|credential|(^|_)pin(_|$|code|hash)/i
const RECORD_PRIVATE = /ssn|social_?security|birth|(^|_)dob(_|$)|licen[cs]e_?(number|no|num)(_|$)|medical|medication|diagnos|patient|injured|casualt|hospitali[sz]|drug|alcohol|tax_?id|(^|_)ein(_|$)|(^|_)bank|routing_?(number|no)|(^|_)sensitive(_|$)/i
const RECORD_FILE = /^data:|^gs:\/\/|firebasestorage\.|storage\.googleapis\.com|[?&](token|x-amz-signature|signature)=/i
const RECORD_MAX_DETAILS = 300
const RECORD_MAX_VALUE = 4000

const snakeKey = (key: string) => key.replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/[\s-]+/g, '_')

const keyLabel = (key: string) => {
  const words = snakeKey(key).replace(/_+/g, ' ').trim().toLowerCase()

  return words.charAt(0).toUpperCase() + words.slice(1)
}

/** 1.0's codes ("IN_PROGRESS", "liftPlans", "equipment") as words. Text somebody wrote stays as it is. */
const codeWords = (value: unknown, max: number) => {
  const raw = cleanName(value)

  return (/^[A-Z0-9_-]+$/.test(raw) || /^[a-z]+([A-Z]\w*)?$/.test(raw) ? keyLabel(raw) : raw).slice(0, max) || null
}

/** A Firestore timestamp as an instant. */
const firestoreTime = (value: Row) => {
  const seconds = value._seconds ?? value.seconds

  return typeof seconds === 'number' && Object.keys(value).every(key => /^_?(nano)?seconds$/.test(key)) ? new Date(seconds * 1000).toISOString() : null
}

/** A file on a record: where it was on it, and 1.0's entry for it (readInlinePhoto reads one). */
export type RecordFile = { label: string; entry: unknown }

/** Where a file entry keeps its file, and what else says only which file it is. */
const RECORD_FILE_AT = ['dataUrl', 'dataURL', 'url', 'src', 'uri', 'downloadUrl', 'downloadURL', 'fileUrl']
const RECORD_FILE_KEYS = [...RECORD_FILE_AT, ...OBJECT_KEY_FIELDS, 'documentId', 'id', 'fileName', 'originalFilename', 'name', 'contentType', 'mimeType', 'type', 'size', 'sizeBytes', 'fileSizeBytes']

/** Whether an object in a payload is a file: one kept in it, linked to, or stored in 1.0's own storage. */
const isFileEntry = (item: Row) =>
  RECORD_FILE_AT.some(key => RECORD_FILE.test(text(item[key]))) ||
  OBJECT_KEY_FIELDS.some(key => /^tenants\//.test(text(item[key]))) ||
  (UUID_PATTERN.test(text(item.documentId)) && Boolean(firstText(item, ['fileName', 'originalFilename', 'contentType', 'mimeType'])))

/** The web address of a file entry that only links to one. A gs:// address is written as Firebase's own link to it. */
export const recordFileAddress = (entry: unknown) => {
  const item = record(entry)
  const address = (item ? RECORD_FILE_AT.map(key => text(item[key])) : [text(entry)]).find(value => /^(https?|gs):\/\//i.test(value)) || ''
  const stored = /^gs:\/\/([^/]+)\/(.+)$/i.exec(address)

  return stored ? `https://firebasestorage.googleapis.com/v0/b/${stored[1]}/o/${encodeURIComponent(stored[2])}` : address
}

/**
 * A 1.0 payload's fields as labelled lines, and the files among them. What is secret or private is left out and only
 * counted, files with it: the page is open to everyone who can see the module.
 */
export const recordDetails = (payload: Row) => {
  const details: { label: string; value: string }[] = []
  const files: RecordFile[] = []
  const left = { private: 0, cut: 0 }
  const isPrivate = (name: string) => RECORD_SECRET.test(snakeKey(name)) || RECORD_PRIVATE.test(snakeKey(name))

  const add = (label: string, value: unknown, depth: number) => {
    if (value === null || value === undefined || value === '') return
    if (typeof value === 'object') {
      const time = record(value) ? firestoreTime(value as Row) : null

      if (time) return add(label, time, depth)
      if (depth >= 6) {
        left.cut += 1

        return
      }
      if (Array.isArray(value) && value.every(item => item === null || typeof item !== 'object')) {
        for (const item of value) if (typeof item === 'string' && RECORD_FILE.test(item.trim())) files.push({ label, entry: item.trim() })

        return add(label, value.filter(item => text(item) && !RECORD_FILE.test(text(item))).map(text).join(', '), depth)
      }
      if (depth && !Array.isArray(value) && isFileEntry(value as Row)) {
        if (isPrivate(firstText(value as Row, ['fileName', 'originalFilename', 'name']))) {
          left.private += 1

          return
        }
        files.push({ label, entry: value })
        value = Object.fromEntries(Object.entries(value).filter(([key]) => !RECORD_FILE_KEYS.includes(key)))
      }
      // By name: 1.0's database didn't keep the order the fields were in.
      const entries: [string, unknown][] = Array.isArray(value) ? Object.entries(value) : Object.entries(value as Row).sort(([a], [b]) => (keyLabel(a) < keyLabel(b) ? -1 : 1))

      for (const [key, item] of entries) {
        if (!Array.isArray(value) && isPrivate(key)) {
          if (item !== null && item !== '' && JSON.stringify(item) !== '{}' && JSON.stringify(item) !== '[]') left.private += 1
          continue
        }
        if (!depth && RECORD_OWN_KEYS.has(key.toLowerCase())) continue
        const part = Array.isArray(value) ? String(Number(key) + 1) : keyLabel(key)

        add(label ? `${label}${Array.isArray(value) ? ' ' : ': '}${part}` : part, item, depth + 1)
      }

      return
    }
    const words = typeof value === 'boolean' ? (value ? 'Yes' : 'No') : text(value)

    if (!words) return
    if (RECORD_FILE.test(words)) {
      files.push({ label, entry: words })

      return
    }
    if (details.length >= RECORD_MAX_DETAILS) {
      left.cut += 1

      return
    }
    if (words.length > RECORD_MAX_VALUE) left.cut += 1
    details.push({ label: label.slice(0, 300), value: words.slice(0, RECORD_MAX_VALUE).replace(/[\uD800-\uDBFF]$/, '') })
  }

  add('', payload, 0)

  return { details, files, left }
}

const leftOutNotes = (left: { private: number; cut: number }) =>
  [
    left.private ? `${left.private} private field(s) or file(s) aren't copied (such as medical details, birth dates, licence, tax and bank numbers, and passwords).` : '',
    left.cut ? `${left.cut} detail(s) were too long or too many to copy whole.` : ''
  ].filter(Boolean)

const recordSearchText = (fields: Row, details: { value: string }[]) =>
  [fields.title, fields.category, fields.status, fields.location_text, fields.person_name, ...details.map(item => item.value)].filter(Boolean).join(' ').toLowerCase().slice(0, 20000)

/**
 * Whether a titled record is one of 1.0's starter job safety analyses, loaded in bulk ("JSA Library Seed", "Seed v1")
 * and marked compliant though nobody did the work. One the company has since changed, or that has a place or a person,
 * is its own.
 */
export const isStarterRecord = (row: Row) => {
  const payload = unwrapPayload(row.source_payload)
  const used = [row.site_id, row.personnel_id, payload.siteId, payload.locationText, payload.personnelId, payload.workerName].some(value => text(value))
  const changed = Date.parse(text(row.updated_at)) > Date.parse(text(row.created_at))

  return !used && !changed && text(payload.reportedBy) === 'JSA Library Seed' && text(payload.notes) === 'Seed v1'
}

/**
 * A 1.0 module's titled record as 2.0 shows it. Deleted ones aren't copied. Emergency response records have a type and
 * the time it was activated where the others have a date.
 */
export const mapSafetyRecord = (row: Row, timeZone: string) => {
  const payload = unwrapPayload(row.source_payload)
  const { details, files, left } = recordDetails(payload)
  const type = codeWords(row.response_type, 200)
  const category = codeWords(payload.category, 200) || type

  if (type && type !== category && !details.some(item => item.label === 'Response type')) details.unshift({ label: 'Response type', value: type })
  const title = (cleanName(row.title) || firstText(payload, ['title', 'name', 'displayName', 'equipmentNumber', 'unitNumber']) || 'Record from Forge 1.0').slice(0, 500)
  const fields = {
    title,
    category,
    status: codeWords(row.status, 100),
    record_date: text(row.record_date).slice(0, 10) || localDate(row.activated_at, timeZone),
    location_text: cleanName(payload.locationText).slice(0, 500) || null,
    person_name: cleanName(payload.workerName).slice(0, 300) || null,
    created_at: isoOf(row.created_at),
    updated_at: isoOf(row.updated_at)
  }

  return {
    deleted: Boolean(row.archived_at) || text(row.status).toUpperCase() === 'ARCHIVED',
    fields,
    details,
    files,
    notes: leftOutNotes(left),
    searchText: recordSearchText(fields, details)
  }
}

/** A copied file's name: its own, or for one 1.0 kept without a name, "File" (or the stored file's name) with its type. */
export const recordFileName = (photo: InlinePhoto, stored: { path: string; contentType: string; bucket: string }) => {
  const extension = photoExtension(stored.contentType) || (stored.contentType === 'application/pdf' ? 'pdf' : '')

  if (!/^photo\.\w+$/.test(photo.fileName)) return photo.fileName
  if (stored.bucket === 'forge-1x-documents') return evidenceFileName(stored.path)

  return `${stored.contentType.startsWith('image/') ? 'photo' : 'file'}${extension ? `.${extension}` : ''}`
}

/**
 * The bytes of a file kept inside a record: a photo as decodePhotoDataUrl reads one, or a PDF.
 */
export const decodeRecordFile = (value: unknown): { contentType: string; bytes: Uint8Array } | { error: string } => {
  const match = /^data:application\/pdf(?:;[^;,]*)*;base64,(.*)$/is.exec(text(value))

  if (!match) return decodePhotoDataUrl(value)
  const bytes = new Uint8Array(Buffer.from(match[1].replace(/\s+/g, ''), 'base64'))

  if (bytes.length > MAX_INLINE_PHOTO_BYTES) return { error: `it is ${bytes.length} bytes, over 2.0's 10 MB` }
  if (sniffFleetDocument(bytes) !== 'application/pdf') return { error: "its bytes aren't a PDF" }

  return { contentType: 'application/pdf', bytes }
}

// ---------------------------------------------------------------------------
// 1.0's attachments table (port slice 47)
// ---------------------------------------------------------------------------
//
// industrial_attachments holds files 1.0's Firebase import brought in (files of workers' comp cases, certificate
// images), which 1.0 never showed, and photos its field app also keeps on the inspection itself.

const ATTACHMENT_CASE_KEYS = ['caseId', 'workersCompCaseId', 'workersCompId', 'claimId', 'parentEntityId', 'parentId', 'entityId', 'sourceId']

export const attachmentGone = (row: Row) => Boolean(row.archived_at) || /^(ARCHIVED|DELETED)$/i.test(text(row.status))
export const attachmentInline = (row: Row) => text(row.storage_bucket) === 'inline' || /^inline:/.test(text(row.storage_key))

/** What a file belongs to, in words. */
export const attachmentKind = (row: Row) => keyLabel(text(row.source_collection) || text(row.entity_type) || 'attachment')

/** Whether it came from 1.0's workers' comp files. */
export const isCaseAttachment = (row: Row) => /workers_?comp/i.test(`${text(row.source_collection)} ${text(row.entity_type)} ${text(row.source_path)}`)

/** The 1.0 case each id means: its own, and the ones it had in Firebase. An id two cases share means neither. */
export const caseReferences = (cases: Row[]) => {
  const found = new Map<string, string | null>()

  for (const row of cases) {
    for (const id of new Set([row.id, row.source_document_id, unwrapPayload(row.source_payload).id].map(text).filter(Boolean))) {
      found.set(id, found.has(id) && found.get(id) !== String(row.id) ? null : String(row.id))
    }
  }

  return found
}

/** The 1.0 case a file is on: named on it, or a folder of where it was kept. */
export const attachmentCase = (row: Row, references: Map<string, string | null>) => {
  const payload = unwrapPayload(row.source_payload)
  const named = [row.entity_id, ...ATTACHMENT_CASE_KEYS.map(key => payload[key])].map(text)
  const folders = [row.source_path, row.storage_key].flatMap(path => text(path).split('/').slice(0, -1))

  for (const id of [...named, ...folders]) {
    const found = id ? references.get(id) : null

    if (found) return found
  }

  return null
}

const FILE_EXTENSION_TYPES: Record<string, string> = { pdf: 'application/pdf', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', heic: 'image/heic', heif: 'image/heif' }

/** A stored file: its key, name, type and size (null when 1.0 recorded none), or what the mapping file lists for it. */
export const attachmentFile = (row: Row, listed?: { size: number; contentType: string } | null) => {
  const payload = unwrapPayload(row.source_payload)
  const key = text(row.storage_key)
  const fileName = evidenceFileName(text(row.original_filename) || firstText(payload, ['fileName', 'originalFilename', 'name']) || key.split('/').pop())
  const type = [row.content_type, listed?.contentType, payload.contentType, payload.mimeType].map(value => text(value).toLowerCase()).find(value => /^[\w.+-]+\/[\w.+-]+$/.test(value) && value !== 'application/octet-stream')
  const size = [row.size_bytes, listed?.size, payload.sizeBytes, payload.byteSize, payload.fileSize, payload.size].map(Number).find(value => Number.isInteger(value) && value >= 1)

  return { key, fileName, contentType: type || FILE_EXTENSION_TYPES[fileName.split('.').pop()!.toLowerCase()] || 'application/octet-stream', size: size ?? null }
}

/** What the link keeps of the row: not its name or payload, which can say what the claim is about. */
export const attachmentSnapshot = (row: Row) => ({ id: row.id, entity_type: row.entity_type, entity_id: row.entity_id, source_collection: row.source_collection, storage_key: row.storage_key, created_at: row.created_at, left_out: "The file's name and details are only in the 2.0 record." })

/** What the link keeps of the row: not its payload, which may hold what was left out. */
export const safetyRecordSnapshot = ({ source_payload: _payload, ...row }: Row) => row

// ---------------------------------------------------------------------------
// Lockout records (port slice 46)
// ---------------------------------------------------------------------------

/** Issued and not closed: 1.0's lockout screen can close these two. Statuses from imports it can't. */
export const lockoutOpen = (row: Row) => ['ISSUED', 'VERIFIED'].includes(text(row.status).toUpperCase())
const LOCKOUT_LEFT_OPEN = ['OPEN', 'ACTIVE', 'IN_PROGRESS']

/** A lockout's lists, when they hold only what 1.0 itself puts there (an import's others are read field by field). */
const LOCKOUT_LISTS: [string, string, string[], (item: Row) => string][] = [
  ['energySources', 'Energy sources', ['id', 'energyType', 'magnitude', 'sortOrder'], item => [item.energyType, item.magnitude].map(text).filter(Boolean).join(', ')],
  ['isolationPoints', 'Isolation points', ['id', 'label', 'locationDescription', 'isolationMethod', 'sortOrder'], item => [item.label, item.locationDescription, item.isolationMethod].map(text).filter(Boolean).join(', ')],
  ['steps', 'Steps', ['id', 'stepNumber', 'stepPhase', 'instruction', 'isVerification'], item => [item.stepPhase ? codeWords(item.stepPhase, 100) : '', text(item.instruction)].filter(Boolean).join(': ')]
]

/**
 * One of 1.0's lockouts as 2.0 shows it, to read: who locked what out, when it was issued, verified and closed and by
 * whom, and the energy sources, isolation points and steps it was issued with. `procedure` and `equipment` are the 1.0
 * rows it was on; `userName` names a 1.0 user.
 */
export const mapLotoLockout = (row: Row, { timeZone, procedure, equipment, userName }: { timeZone: string; procedure?: Row | null; equipment?: Row | null; userName: (id: string) => string | null | undefined }) => {
  const payload = { ...unwrapPayload(row.source_payload) }
  const inner = record(payload.details) ? { ...(payload.details as Row) } : {}
  const details: { label: string; value: string }[] = []
  const files: RecordFile[] = []
  const left = { private: 0, cut: 0 }

  if (record(payload.details)) payload.details = inner

  /** The first of `keys` that has a value, on the lockout or its details; it isn't shown again below. */
  const take = (...keys: string[]) => {
    let found: unknown = null

    for (const source of [payload, inner]) {
      for (const key of keys) {
        const value = source[key]

        if (value === null || value === undefined || value === '' || typeof value === 'object') continue
        if (found === null) found = value
        if (text(value) === text(found)) delete source[key]
      }
    }

    return found
  }

  /** Read as any other field is, so a file or link in it is left out here too. */
  const add = (label: string, value: unknown) => {
    const read = recordDetails({ value: value === 'true' ? true : value === 'false' ? false : value })

    for (const key of ['private', 'cut'] as const) left[key] += read.left[key]
    for (const file of read.files) files.push({ label, entry: file.entry })
    for (const item of read.details) details.push({ label, value: item.value })
  }

  const when = (at: unknown, userId: unknown) => {
    const time = text(at) && !Number.isNaN(Date.parse(text(at))) ? new Date(text(at)) : null
    const who = text(userId) ? cleanName(userName(text(userId))) : ''
    const shown = time ? new Intl.DateTimeFormat('en-US', { timeZone, dateStyle: 'medium', timeStyle: 'short' }).format(time).replace(/\u202f/g, ' ') : text(at)

    return [shown, who ? `by ${who}` : ''].filter(Boolean).join(' ')
  }

  const issuedAt = take('issuedAt')
  const worker = cleanName(take('authorizedEmployee', 'workerName')) || cleanName(row.worker_name)
  const procedureName = [text(procedure?.procedure_number) || text(take('procedureNumber')), cleanName(procedure?.title)].filter(Boolean).join(' · ')

  if (procedure) take('procedureNumber')
  add('Procedure', procedureName)
  add('Equipment', take('equipmentName', 'equipmentUnit') || cleanName(equipment?.name))
  add('Authorized employee', worker)
  add('Affected employees', take('affectedEmployees', 'affectedEmployeeNames'))
  add('Lock or tag number', take('lockTagId') || row.lock_tag_id)
  add('Issued', when(issuedAt, take('issuedByUserId')))
  add('Verified', when(take('verifiedAt'), take('verifiedByUserId')))
  add('Zero energy confirmed', take('zeroEnergyConfirmed'))
  add('Try start required', take('tryStartRequired'))
  add('Try start done', take('tryStartCompleted'))
  add('Closed', when(take('closedAt'), take('closedByUserId')))
  add('Restoration complete', take('restorationComplete'))
  add('Due', text(row.due_date).slice(0, 10))
  add('Reported by', row.reported_by)
  add('Notes', take('notes') || row.notes)
  if (text(row.notes) && !details.some(item => item.label === 'Notes' && item.value === text(row.notes))) add('Notes', row.notes)

  for (const [key, label, known, line] of LOCKOUT_LISTS) {
    const list = payload[key]

    if (!Array.isArray(list) || !list.length || !list.every(item => record(item) && Object.keys(item).every(name => known.includes(name)))) continue
    delete payload[key]
    const ordered = key === 'steps' ? [...list].sort((a, b) => (Number(a.stepNumber) || 0) - (Number(b.stepNumber) || 0)) : list
    // In as few fields as a field's length allows.
    let block = ''

    for (const [index, item] of ordered.entries()) {
      const words = `${index + 1}. ${line(item) || 'Not described'}`

      if (block && block.length + words.length >= RECORD_MAX_VALUE) {
        add(label, block)
        block = ''
      }
      block += (block ? '\n' : '') + words
    }
    add(label, block)
  }

  const category = codeWords(take('category'), 200) || codeWords(row.category, 200)
  const place = cleanName(take('locationText')).slice(0, 500) || null

  // 1.0's own ids say nothing to a reader.
  for (const source of [payload, inner]) for (const key of Object.keys(source)) if (/^(user|procedure|equipment|machine)Id$|UserId$/.test(key)) delete source[key]
  const rest = recordDetails(payload)

  for (const key of ['private', 'cut'] as const) left[key] += rest.left[key]
  if (details.length + rest.details.length > RECORD_MAX_DETAILS) left.cut += details.length + rest.details.length - RECORD_MAX_DETAILS
  const all = [...details, ...rest.details].slice(0, RECORD_MAX_DETAILS)

  const fields = {
    title: (cleanName(row.title) || (procedureName ? `${procedureName} lockout` : 'Lockout from Forge 1.0')).slice(0, 500),
    category,
    status: codeWords(row.status, 100),
    record_date: text(row.event_date).slice(0, 10) || localDate(issuedAt, timeZone),
    location_text: place,
    person_name: worker.slice(0, 300) || null,
    created_at: isoOf(row.created_at),
    updated_at: isoOf(row.updated_at)
  }

  return {
    fields,
    details: all,
    files: [...files, ...rest.files],
    notes: [
      LOCKOUT_LEFT_OPEN.includes(text(row.status).toUpperCase()) ? `1.0 still has it as "${codeWords(row.status, 100)}", which 1.0 can't close. It is copied to read, and 2.0 doesn't show the equipment as locked out: check it.` : '',
      ...leftOutNotes(left)
    ].filter(Boolean),
    searchText: recordSearchText(fields, all)
  }
}

// ---------------------------------------------------------------------------
// Help Desk tickets (port slice 48)
// ---------------------------------------------------------------------------

const TICKET_PRODUCTS: Record<string, string> = { FORGE_INDUSTRIAL: 'forge_industrial_safety', FORGE_RMS: 'forge_responder', FORGE_ACADEMY: 'forge_academy' }
const TICKET_STATUSES = ['new', 'triage', 'assigned', 'in_progress', 'waiting_on_customer', 'waiting_on_forge', 'resolved', 'closed', 'reopened']
const TICKET_PRIORITIES = ['p1_critical', 'p2_high', 'p3_normal', 'p4_low']
const TICKET_SOURCES = ['web', 'mobile', 'ask_forge', 'email', 'phone', 'internal', 'api']
const TICKET_DISPOSITIONS = ['duplicate', 'known_issue', 'feature_request', 'cannot_reproduce', 'configuration_issue', 'training_issue', 'third_party_issue', 'bug_confirmed', 'working_as_designed']

const codeIn = (value: unknown, allowed: readonly string[]) => (allowed.includes(text(value).toLowerCase()) ? text(value).toLowerCase() : null)
const timeOf = (value: unknown) => (value && !Number.isNaN(Date.parse(String(value))) ? isoOf(value) : null)

/** The year and sequence of a ticket number both versions could have given ("SUP-2026-000123"), or null. */
export const ticketNumberParts = (value: unknown) => {
  const match = /^SUP-(2\d{3})-(\d{6,12})$/.exec(text(value).toUpperCase())

  return match ? { number: match[0], year: Number(match[1]), sequence: Number(match[2]) } : null
}

/**
 * A 1.0 ticket as 2.0's, except its number, people, places and catalog ids. 2.0's catalog keys are 1.0's codes in lower
 * case. `notes` never repeat what the ticket says.
 */
export const mapTicket = (row: Row) => {
  const notes: string[] = []
  const status = codeIn(row.status, TICKET_STATUSES)
  const done = status === 'resolved' || status === 'closed'
  const disposition = codeIn(row.disposition, TICKET_DISPOSITIONS)
  const subject = text(row.subject)
  const description = text(row.description)

  if (!status) notes.push(`its 1.0 status "${text(row.status)}" isn't one 2.0 has; it is New`)
  if (text(row.disposition) && !disposition) notes.push(`its 1.0 disposition "${text(row.disposition)}" isn't one 2.0 has; left empty`)
  if (text(row.related_entity_type) || row.related_entity_id) notes.push("it pointed at a 1.0 record; 2.0's ticket doesn't")

  return {
    ticket: {
      subject: (subject.length < 3 ? `Ticket ${text(row.ticket_number)}` : subject).slice(0, 300),
      description: (description.length < 10 ? `${description} (copied from Forge 1.0)`.trim() : description).slice(0, 20000),
      priority: codeIn(row.priority, TICKET_PRIORITIES) || 'p3_normal',
      status: status || 'new',
      customer_reported_severity: codeIn(row.customer_reported_severity, TICKET_PRIORITIES),
      source: codeIn(row.source, TICKET_SOURCES) || 'web',
      disposition,
      requester_name: text(row.requester_name) || 'Forge 1.0 user',
      requester_email: text(row.requester_email) || null,
      first_responded_at: timeOf(row.first_response_at),
      resolved_at: done ? timeOf(row.resolved_at) || timeOf(row.closed_at) || timeOf(row.updated_at) : null,
      closed_at: status === 'closed' ? timeOf(row.closed_at) || timeOf(row.updated_at) : null,
      reopened_at: timeOf(row.reopened_at),
      // 2.0 needs one on a finished ticket, and shows it to the customer. 1.0 had none.
      resolution_summary: done ? `${status === 'closed' ? 'Closed' : 'Resolved'} in Forge 1.0. See the conversation for how.` : null,
      sla_state: done ? 'completed' : 'on_track',
      created_at: timeOf(row.created_at),
      updated_at: timeOf(row.updated_at) || timeOf(row.created_at),
      deleted_at: timeOf(row.deleted_at)
    },
    productKey: TICKET_PRODUCTS[text(row.product_code).toUpperCase()] || 'forge_industrial_safety',
    categoryKey: lowerCode(row.request_type) || 'other',
    areaKey: lowerCode(row.product_area),
    notes
  }
}

const lowerCode = (value: unknown) => text(value).toLowerCase() || null

const contextText = (value: unknown, max: number) => text(value).slice(0, max) || null
const contextSize = (value: unknown) => (Number.isInteger(value) && Number(value) >= 0 && Number(value) <= 20000 ? Number(value) : null)
/** An address without its query and fragment, which can carry a sign-in token. */
const plainAddress = (value: unknown, max: number) => contextText(text(value).split(/[?#]/)[0], max)

/** What 1.0 recorded about the browser a ticket was sent from, or null when it recorded nothing. */
export const mapTicketContext = (row: Row) => {
  const context = record(row.technical_context) || {}

  if (!Object.values(context).some(value => value !== null && value !== '')) return null

  const device = text(context.deviceType).toLowerCase()

  return {
    captured: true,
    module_key: contextText(row.product_area, 80)?.toLowerCase() || null,
    route: plainAddress(context.route, 500),
    page_url: plainAddress(context.url, 1000),
    browser_name: contextText(context.browser, 80),
    browser_version: contextText(context.browserVersion, 40),
    os_name: contextText([context.os, context.osVersion].map(text).filter(Boolean).join(' '), 80),
    device_type: device ? (['desktop', 'tablet', 'mobile'].includes(device) ? device : 'unknown') : null,
    viewport_width: contextSize(context.viewportWidth),
    viewport_height: contextSize(context.viewportHeight),
    is_mobile: typeof context.isMobile === 'boolean' ? context.isMobile : null,
    app_version: contextText(context.appVersion, 80),
    build_version: contextText(context.buildVersion, 80),
    client_timezone: contextText(context.timezone, 80),
    client_timestamp: timeOf(context.clientTimestamp),
    correlation_id: contextText(context.correlationId, 120),
    client_error_id: contextText(context.lastErrorId, 120),
    user_agent: contextText(context.userAgent, 500),
    captured_at: timeOf(row.created_at)
  }
}

/**
 * A 1.0 ticket message, or null when it says nothing. What 1.0 kept from the customer (marked internal, an internal note,
 * an AI draft, or a kind it never showed them) stays internal: a doubtful one is a note for Forge staff.
 */
export const mapTicketMessage = (row: Row) => {
  const body = text(row.body)
  const type = text(row.message_type).toUpperCase()
  const author = text(row.author_type).toUpperCase()

  if (!body) return null
  const at = { body: body.slice(0, 20000), created_at: timeOf(row.created_at), updated_at: timeOf(row.updated_at) || timeOf(row.created_at) }

  if (row.is_internal !== true && type === 'CUSTOMER_MESSAGE') return { ...at, author_kind: 'customer', visibility: 'public', message_type: 'customer_message' }
  if (row.is_internal !== true && type === 'SUPPORT_REPLY') return { ...at, author_kind: 'forge', visibility: 'public', message_type: 'support_reply' }

  // 2.0's own system messages are for everyone to read, and 1.0 didn't show its ones to customers.
  return { ...at, body: (author === 'SYSTEM' ? `Forge 1.0: ${body}` : body).slice(0, 20000), author_kind: 'forge', visibility: 'internal', message_type: type === 'AI_DRAFT' ? 'ai_draft' : 'internal_note' }
}

const TICKET_EVENTS: Record<string, string> = { RESOLVED: 'status_changed', CLOSED: 'status_changed', SUPPORT_REPLY: 'forge_reply' }

/** A 1.0 ticket's history entry, and the status or priority change it records (2.0 keeps those in lists of their own too). */
export const mapTicketEvent = (row: Row) => {
  const was = text(row.event_type).toUpperCase()
  const type = TICKET_EVENTS[was] || was.toLowerCase() || 'updated'
  const [from, to] = [text(row.from_value) || null, text(row.to_value) || null]
  const coded = ['created', 'status_changed', 'reopened', 'priority_changed', 'disposition_changed'].includes(type)
  const actor = text(row.actor_type).toUpperCase()

  return {
    event: {
      event_type: type,
      from_value: coded ? from?.toLowerCase() || null : null,
      to_value: coded ? to?.toLowerCase() || null : null,
      // Names, tags and files, which 2.0 shows beside what happened.
      detail: coded ? null : [from, to].filter(Boolean).join(' → ') || null,
      visibility: row.is_internal === true ? 'internal' : 'public',
      created_at: timeOf(row.created_at)
    },
    actorType: actor === 'CUSTOMER' ? 'customer' : actor === 'SYSTEM' ? 'system' : 'staff',
    status: ['created', 'status_changed', 'reopened'].includes(type) && codeIn(to, TICKET_STATUSES) ? { from: codeIn(from, TICKET_STATUSES), to: codeIn(to, TICKET_STATUSES) } : null,
    priority: type === 'priority_changed' && codeIn(to, TICKET_PRIORITIES) ? { from: codeIn(from, TICKET_PRIORITIES), to: codeIn(to, TICKET_PRIORITIES) } : null
  }
}

/** A 1.0 tag as 2.0 holds one, or null when nothing of it is left. */
export const mapTicketTag = (row: Row) => {
  const clean = (value: unknown) => text(value).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/, '')
  const slug = clean(row.slug) || clean(row.label)
  const label = (cleanName(row.label) || slug).slice(0, 60)

  return slug && label.length >= 2 ? { slug, label } : null
}
