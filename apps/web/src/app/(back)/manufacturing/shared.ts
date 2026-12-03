import { CONTROL_LEVELS, ENERGY_CONTROLS, HAZARD_CATEGORIES, isUuid, LIFT_COUPLINGS, LIFT_DURATIONS, LINE_TYPES, MFG_STARTUP_CHECKLIST, numberOrNull, ROOT_CAUSES, STOP_CATEGORIES, todayIn } from '@/lib/forgeManufacturingRules'
import type { Answer } from '@/lib/forgeManufacturingRules'
import { companyTimeZone } from '@/lib/forgeManufacturingServer'

/** Port slice 25: input cleaning shared by the manufacturing actions and the QR scan actions. Only known fields go on. */

export const text = (value: unknown, max: number) => (typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null)

const DATE = /^\d{4}-\d{2}-\d{2}$/

export const dateOrNull = (value: unknown) => (typeof value === 'string' && DATE.test(value) ? value : null)

const pick = <T extends string>(value: unknown, allowed: readonly T[], fallback: T | ''): T | '' => (allowed.includes(value as T) ? (value as T) : fallback)

const flag = (value: unknown) => value === true || value === 'true' || value === 'on'

/** A number field as the database reads it ('' for empty); a value that is not a number is kept so the database refuses it. */
const numberText = (value: unknown) => {
  if (value === null || value === undefined || String(value).trim() === '') return ''
  const number = numberOrNull(value)

  return number === null ? 'not a number' : String(number)
}

const uuids = (value: unknown, max = 200) => [...new Set((Array.isArray(value) ? value : []).filter(isUuid))].slice(0, max)

/** Database check-constraint messages are not for people. */
export const friendly = (message: string) => (/violates check constraint|invalid input syntax|out of range/.test(message) ? 'Some values are out of range. Check the form and try again.' : message)

export type CapaValues = { title?: string; description?: string; dueOn?: string; ownerPersonnelId?: string; severity?: string }

const CAPA_SEVERITIES = ['low', 'moderate', 'high', 'critical']

/** The title, description, due date, owner and severity of a new corrective action, or the first problem. */
export const cleanCapaValues = async (organizationId: string, values: CapaValues) => {
  const title = text(values?.title, 200)

  if (!title) return { error: 'Give the corrective action a title.' }
  const dueOn = dateOrNull(values.dueOn)

  if (!dueOn) return { error: 'Choose when the corrective action is due.' }
  const today = todayIn(await companyTimeZone(organizationId))

  if (dueOn < today) return { error: "The due date can't be in the past." }
  const severity = CAPA_SEVERITIES.includes(String(values.severity)) ? String(values.severity) : 'moderate'
  const owner = values.ownerPersonnelId && isUuid(values.ownerPersonnelId) ? values.ownerPersonnelId : null

  return { title, description: text(values.description, 4000), dueOn, severity, owner }
}

export type LineValues = {
  location_id?: string
  department_id?: string
  name?: string
  line_type?: string
  shifts?: string | number
  products?: string
  supervisor_user_id?: string
  notes?: string
  idle?: boolean
  machines?: { asset_id?: string; station?: string }[]
  course_ids?: string[]
  jsa_ids?: string[]
}

export const cleanLine = (values: LineValues) => {
  const seen = new Set<string>()

  const machines = (Array.isArray(values?.machines) ? values.machines : [])
    .filter(item => isUuid(item?.asset_id) && !seen.has(item.asset_id as string) && seen.add(item.asset_id as string))
    .slice(0, 100)
    .map(item => ({ asset_id: item.asset_id as string, station: text(item.station, 120) || '' }))

  return {
    location_id: isUuid(values?.location_id) ? values.location_id : '',
    department_id: isUuid(values?.department_id) ? values.department_id : '',
    name: text(values?.name, 120) || '',
    line_type: pick(values?.line_type, LINE_TYPES, 'assembly'),
    shifts: numberText(values?.shifts) || '1',
    products: text(values?.products, 1000) || '',
    supervisor_user_id: isUuid(values?.supervisor_user_id) ? values.supervisor_user_id : '',
    notes: text(values?.notes, 4000) || '',
    idle: flag(values?.idle),
    machines,
    course_ids: uuids(values?.course_ids),
    jsa_ids: uuids(values?.jsa_ids)
  }
}

export type HazardValues = Record<string, unknown> & { controls?: { level?: string; text?: string }[] }

export const cleanHazard = (values: HazardValues) => {
  const category = pick(values?.category, HAZARD_CATEGORIES, '')

  const controls = (Array.isArray(values?.controls) ? values.controls : [])
    .filter(item => item && (text(item.text, 500) || item.level))
    .slice(0, 30)
    .map(item => ({ level: pick(item.level, CONTROL_LEVELS, '') || 'unknown', text: text(item.text, 500) || '' }))

  return {
    line_id: isUuid(values?.line_id) ? (values.line_id as string) : '',
    station: text(values?.station, 120) || '',
    asset_id: isUuid(values?.asset_id) ? (values.asset_id as string) : '',
    category,
    description: text(values?.description, 2000) || '',
    severity: numberText(values?.severity),
    likelihood: numberText(values?.likelihood),
    residual_severity: numberText(values?.residual_severity),
    residual_likelihood: numberText(values?.residual_likelihood),
    controls,
    noise_twa_dba: numberText(values?.noise_twa_dba),
    lift_load_lb: numberText(values?.lift_load_lb),
    lift_h_in: numberText(values?.lift_h_in),
    lift_v_in: numberText(values?.lift_v_in),
    lift_d_in: numberText(values?.lift_d_in),
    lift_a_deg: numberText(values?.lift_a_deg),
    lift_per_min: numberText(values?.lift_per_min),
    lift_duration: pick(values?.lift_duration, LIFT_DURATIONS, ''),
    lift_coupling: pick(values?.lift_coupling, LIFT_COUPLINGS, ''),
    reviewed_on: dateOrNull(values?.reviewed_on) || ''
  }
}

export const STARTUP_KEYS = MFG_STARTUP_CHECKLIST.map(item => item.key)

/** Checklist answers for the known keys only. */
export const cleanAnswers = (raw: unknown) => {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  const answers: Record<string, Answer> = {}

  for (const key of STARTUP_KEYS) if (source[key] === 'yes' || source[key] === 'no' || source[key] === 'na') answers[key] = source[key] as Answer

  return answers
}

export type StartupValues = { shift?: string | number; check_date?: string; answers?: Record<string, string>; crew?: string[]; notes?: string }

export const cleanStartup = (values: StartupValues) => ({
  shift: numberText(values?.shift),
  check_date: dateOrNull(values?.check_date) || '',
  answers: cleanAnswers(values?.answers),
  crew: uuids(values?.crew, 100),
  notes: text(values?.notes, 4000) || ''
})

export type StopValues = {
  category?: string
  description?: string
  station?: string
  asset_id?: string
  injury?: boolean
  holds_line?: boolean
  occurred_at?: string
  stopped_by_name?: string
  photo_paths?: string[]
}

export const cleanStop = (values: StopValues) => {
  const at = typeof values?.occurred_at === 'string' && values.occurred_at && Number.isFinite(Date.parse(values.occurred_at)) ? new Date(values.occurred_at).toISOString() : ''

  return {
    category: pick(values?.category, STOP_CATEGORIES, ''),
    description: text(values?.description, 4000) || '',
    station: text(values?.station, 120) || '',
    asset_id: isUuid(values?.asset_id) ? values.asset_id : '',
    injury: flag(values?.injury),
    holds_line: flag(values?.holds_line),
    occurred_at: at,
    stopped_by_name: text(values?.stopped_by_name, 200) || ''
  }
}

export type ReviewValues = { root_cause?: string; review_note?: string }

export const cleanReview = (values: ReviewValues) => ({ root_cause: pick(values?.root_cause, ROOT_CAUSES, ''), review_note: text(values?.review_note, 4000) || '' })

export type ChangeoverValues = {
  changed_on?: string
  from_product?: string
  to_product?: string
  energy_control?: string
  loto_procedure_id?: string
  alternative_protection?: string
  guards_restored?: boolean
  tools_removed?: boolean
  first_piece_ok?: boolean
  notes?: string
}

export const cleanChangeover = (values: ChangeoverValues) => ({
  changed_on: dateOrNull(values?.changed_on) || '',
  from_product: text(values?.from_product, 200) || '',
  to_product: text(values?.to_product, 200) || '',
  energy_control: pick(values?.energy_control, ENERGY_CONTROLS, ''),
  loto_procedure_id: isUuid(values?.loto_procedure_id) ? values.loto_procedure_id : '',
  alternative_protection: text(values?.alternative_protection, 1000) || '',
  guards_restored: flag(values?.guards_restored),
  tools_removed: flag(values?.tools_removed),
  first_piece_ok: flag(values?.first_piece_ok),
  notes: text(values?.notes, 4000) || ''
})
