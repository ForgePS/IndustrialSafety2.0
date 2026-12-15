/**
 * Medical Evaluation / Treatment Refusal Acknowledgment: port of 1.0's industrial-web
 * lib/medical-refusal-acknowledgment.ts (Incidents -> Medical Refusals), wording unchanged.
 * New in 2.0: a Patient Statement the employee writes in their own words.
 * Stored as forge_incidents.medical_refusal on incidents of type MEDICAL_REFUSAL_INCIDENT_TYPE.
 */

export const MEDICAL_REFUSAL_INCIDENT_TYPE = 'medical_refusal'

export const MEDICAL_REFUSAL_TITLE = 'Medical Evaluation / Treatment Refusal Acknowledgment'

export const MEDICAL_REFUSAL_INTRO = [
  'I acknowledge that following a workplace injury, illness, exposure, or other medical-related event, I was offered the opportunity to receive appropriate medical evaluation, treatment, first aid, and/or transportation to a medical facility.',
  'I voluntarily decline the medical evaluation, treatment, and/or transportation offered to me at this time.',
  'I understand that some injuries or medical conditions may not be immediately apparent and may worsen after the incident. I understand that refusing medical evaluation or treatment could result in delayed diagnosis or treatment of an injury or medical condition.',
  'I have been advised to immediately notify my supervisor, Safety/EHS representative, or other appropriate company representative if my condition changes, symptoms develop or worsen, or I decide that I would like medical evaluation or treatment.',
  'I understand that I may seek medical attention at any time if I believe it is necessary, including contacting emergency medical services for an emergency.'
] as const

export const MEDICAL_REFUSAL_EMERGENCY_NOTICE =
  'Emergency Notice: If the employee experiences worsening pain, difficulty breathing, chest pain, altered mental status, uncontrolled bleeding, loss of consciousness, severe allergic reaction, or other signs of a medical emergency, emergency medical services should be contacted immediately.'

export const MEDICAL_REFUSAL_EMPLOYEE_STATEMENT =
  'I have read, or have had explained to me, the information above. I understand the potential consequences of refusing medical evaluation, treatment, and/or transportation and voluntarily choose to decline the services identified above.'

export const MEDICAL_REFUSAL_WITNESS_STATEMENT =
  "I witnessed the employee's refusal and, to the best of my knowledge, the employee appeared able to understand the information provided and voluntarily made the decision documented above."

/** New in 2.0: the prompt above the patient's own written statement. */
export const MEDICAL_REFUSAL_PATIENT_STATEMENT_PROMPT =
  'In your own words, describe what happened, how you feel, and why you are declining the medical services offered.'

export const MEDICAL_REFUSAL_PATIENT_STATEMENT_MAX = 4000
const MAX_SHORT_TEXT = 200
const MAX_COMMENTS = 4000
const MAX_SIGNATURE_LENGTH = 400_000

export const MEDICAL_REFUSAL_CONFIRMATION_OPTIONS = [
  { id: 'voluntary', label: 'I am making this decision voluntarily and without coercion.' },
  {
    id: 'askedQuestions',
    label: 'I have had the opportunity to ask questions regarding the medical care or evaluation offered.'
  },
  {
    id: 'understandsRisks',
    label: 'I understand the potential risks associated with declining medical evaluation or treatment.'
  },
  {
    id: 'documentsDecision',
    label:
      'I understand that signing this acknowledgment documents my decision to decline the medical services offered at this time.'
  },
  {
    id: 'mayRequestLater',
    label:
      'I understand that this refusal does not prevent me from reporting additional symptoms or requesting medical attention later.'
  },
  {
    id: 'doesNotWaiveRights',
    label:
      "I understand that this acknowledgment does not waive any rights or benefits available to me under applicable workers' compensation, occupational safety, employment, or other applicable laws."
  }
] as const

export const MEDICAL_SERVICES_OFFERED_OPTIONS = [
  { id: 'first-aid', label: 'First Aid' },
  { id: 'on-site', label: 'On-Site Medical Evaluation' },
  { id: 'clinic', label: 'Occupational Health / Clinic Evaluation' },
  { id: 'ems', label: 'EMS Evaluation' },
  { id: 'ambulance', label: 'Ambulance Transportation' },
  { id: 'emergency-department', label: 'Emergency Department Evaluation' },
  { id: 'other', label: 'Other' }
] as const

export const MEDICAL_REFUSAL_DECISION_OPTIONS = [
  { id: 'decline-all', label: 'I decline all medical evaluation and treatment offered at this time.' },
  {
    id: 'accepted-first-aid',
    label: 'I accepted limited first aid but decline additional medical evaluation or treatment.'
  },
  {
    id: 'decline-ambulance',
    label: 'I decline ambulance transportation and intend to seek medical evaluation by another means.'
  },
  { id: 'other', label: 'Other' }
] as const

export type MedicalRefusalConfirmationId = (typeof MEDICAL_REFUSAL_CONFIRMATION_OPTIONS)[number]['id']
export type MedicalServiceOfferedId = (typeof MEDICAL_SERVICES_OFFERED_OPTIONS)[number]['id']
export type MedicalRefusalDecisionId = (typeof MEDICAL_REFUSAL_DECISION_OPTIONS)[number]['id'] | ''

export type MedicalRefusal = {
  confirmations: Record<MedicalRefusalConfirmationId, boolean>
  servicesOffered: MedicalServiceOfferedId[]
  servicesOther: string
  employeeDecision: MedicalRefusalDecisionId
  employeeDecisionOther: string

  /** New in 2.0: the employee's own written statement. */
  patientStatement: string
  employeeStatementAck: boolean
  employeeSignature: string
  employeeSignedAt: string
  witnessName: string
  witnessTitle: string
  witnessSignature: string
  witnessSignedAt: string
  additionalComments: string
}

const CONFIRMATION_IDS = MEDICAL_REFUSAL_CONFIRMATION_OPTIONS.map(option => option.id)
const SERVICE_IDS = MEDICAL_SERVICES_OFFERED_OPTIONS.map(option => option.id)
const DECISION_IDS = MEDICAL_REFUSAL_DECISION_OPTIONS.map(option => option.id)

const emptyConfirmations = () =>
  Object.fromEntries(CONFIRMATION_IDS.map(id => [id, false])) as Record<MedicalRefusalConfirmationId, boolean>

export const emptyMedicalRefusal = (): MedicalRefusal => ({
  confirmations: emptyConfirmations(),
  servicesOffered: [],
  servicesOther: '',
  employeeDecision: '',
  employeeDecisionOther: '',
  patientStatement: '',
  employeeStatementAck: false,
  employeeSignature: '',
  employeeSignedAt: '',
  witnessName: '',
  witnessTitle: '',
  witnessSignature: '',
  witnessSignedAt: '',
  additionalComments: ''
})

const asText = (value: unknown) => (typeof value === 'string' ? value : '')
const asBool = (value: unknown) => value === true || String(value ?? '').toLowerCase() === 'true'

/** A drawn signature: 2.0's pad saves PNG; 1.0's pad saved JPEG, which refusals copied from 1.0 keep. */
export const isMedicalRefusalSignature = (value: unknown): value is string =>
  typeof value === 'string' &&
  /^data:image\/(?:png|jpeg);base64,[A-Za-z0-9+/=]+$/.test(value) &&
  value.length > 200 &&
  value.length <= MAX_SIGNATURE_LENGTH

const pickIds = <T extends string>(value: unknown, allowed: readonly T[]): T[] => {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const out: T[] = []

  for (const entry of value) {
    const id = asText(entry).trim()

    if (!(allowed as readonly string[]).includes(id) || seen.has(id)) continue
    seen.add(id)
    out.push(id as T)
  }

  return out
}

/** Reads a stored or submitted acknowledgment (1.0 parseMedicalRefusalAcknowledgment), dropping unknown keys. */
export const parseMedicalRefusal = (raw: unknown): MedicalRefusal => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return emptyMedicalRefusal()

  const row = raw as Record<string, unknown>

  const confirmationsRaw =
    row.confirmations && typeof row.confirmations === 'object' && !Array.isArray(row.confirmations)
      ? (row.confirmations as Record<string, unknown>)
      : {}

  const confirmations = emptyConfirmations()

  for (const id of CONFIRMATION_IDS) confirmations[id] = asBool(confirmationsRaw[id])

  const decision = asText(row.employeeDecision).trim()

  return {
    confirmations,
    servicesOffered: pickIds(row.servicesOffered, SERVICE_IDS),
    servicesOther: asText(row.servicesOther).trim(),
    employeeDecision: (DECISION_IDS as readonly string[]).includes(decision) ? (decision as MedicalRefusalDecisionId) : '',
    employeeDecisionOther: asText(row.employeeDecisionOther).trim(),
    patientStatement: asText(row.patientStatement).trim(),
    employeeStatementAck: asBool(row.employeeStatementAck),
    employeeSignature: asText(row.employeeSignature),
    employeeSignedAt: asText(row.employeeSignedAt).trim(),
    witnessName: asText(row.witnessName).trim(),
    witnessTitle: asText(row.witnessTitle).trim(),
    witnessSignature: asText(row.witnessSignature),
    witnessSignedAt: asText(row.witnessSignedAt).trim(),
    additionalComments: asText(row.additionalComments).trim()
  }
}

export const medicalRefusalHasContent = (value: MedicalRefusal) =>
  Boolean(
    Object.values(value.confirmations).some(Boolean) ||
      value.servicesOffered.length ||
      value.servicesOther ||
      value.employeeDecision ||
      value.employeeDecisionOther ||
      value.patientStatement ||
      value.employeeStatementAck ||
      value.employeeSignature.trim() ||
      value.employeeSignedAt ||
      value.witnessName ||
      value.witnessTitle ||
      value.witnessSignature.trim() ||
      value.witnessSignedAt ||
      value.additionalComments
  )

/** The first problem that blocks saving (1.0 medicalRefusalValidationMessage, plus 2.0 length and signature checks). */
export const medicalRefusalValidationMessage = (value: MedicalRefusal): string | null => {
  if (!CONFIRMATION_IDS.every(id => value.confirmations[id])) {
    return 'Confirm each acknowledgment statement under “By signing below, I confirm that”.'
  }

  if (value.servicesOffered.length === 0 && !value.servicesOther.trim()) {
    return 'Select the medical services offered (or enter Other).'
  }

  if (value.servicesOffered.includes('other') && !value.servicesOther.trim()) {
    return 'Describe the Other medical service offered.'
  }

  if (!value.employeeDecision) return 'Select the employee decision.'

  if (value.employeeDecision === 'other' && !value.employeeDecisionOther.trim()) {
    return 'Describe the Other employee decision.'
  }

  if (value.patientStatement.length > MEDICAL_REFUSAL_PATIENT_STATEMENT_MAX) {
    return `The patient statement must be ${MEDICAL_REFUSAL_PATIENT_STATEMENT_MAX.toLocaleString('en-US')} characters or fewer.`
  }

  if (!value.employeeStatementAck) return 'The employee must acknowledge the employee statement.'
  if (!value.employeeSignature.trim()) return 'Employee signature is required.'
  if (!isMedicalRefusalSignature(value.employeeSignature)) return 'The employee signature could not be read. Clear it and sign again.'
  if (!value.witnessName.trim()) return 'Enter the company representative / witness name.'

  if (value.witnessSignature && !isMedicalRefusalSignature(value.witnessSignature)) {
    return 'The witness signature could not be read. Clear it and sign again.'
  }

  if (
    [value.servicesOther, value.employeeDecisionOther, value.witnessName, value.witnessTitle].some(
      text => text.length > MAX_SHORT_TEXT
    )
  ) {
    return `Names, titles and Other descriptions must be ${MAX_SHORT_TEXT} characters or fewer.`
  }

  if (value.additionalComments.length > MAX_COMMENTS) {
    return `Additional comments must be ${MAX_COMMENTS.toLocaleString('en-US')} characters or fewer.`
  }

  return null
}

const serviceLabels = (value: MedicalRefusal) =>
  value.servicesOffered
    .map(id =>
      id === 'other' && value.servicesOther
        ? `Other: ${value.servicesOther}`
        : MEDICAL_SERVICES_OFFERED_OPTIONS.find(option => option.id === id)?.label
    )
    .filter((label): label is string => Boolean(label))

export const medicalRefusalDecisionLabel = (value: MedicalRefusal) => {
  if (!value.employeeDecision) return ''
  if (value.employeeDecision === 'other' && value.employeeDecisionOther) return value.employeeDecisionOther

  return MEDICAL_REFUSAL_DECISION_OPTIONS.find(option => option.id === value.employeeDecision)?.label ?? value.employeeDecision
}

/** Formats a datetime-local value ("2026-12-15T09:30") for display without shifting its time zone. */
export const formatMedicalRefusalDateTime = (value: string) => {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(value)

  if (!match) return value
  const [, year, month, day, hour, minute] = match
  const hours = Number(hour)

  return `${Number(month)}/${Number(day)}/${year} ${hours % 12 || 12}:${minute} ${hours < 12 ? 'AM' : 'PM'}`
}

/** Label/value rows for the detail and print views (1.0 formatMedicalRefusalDetailLines, plus the patient statement). */
export const medicalRefusalDetailRows = (value: MedicalRefusal): Array<{ label: string; value: string }> => {
  const rows: Array<{ label: string; value: string }> = []

  const confirmed = MEDICAL_REFUSAL_CONFIRMATION_OPTIONS.filter(option => value.confirmations[option.id]).map(
    option => option.label
  )

  const services = serviceLabels(value)

  if (confirmed.length) rows.push({ label: 'Confirmations', value: confirmed.join(' ') })
  if (services.length) rows.push({ label: 'Medical services offered', value: services.join(', ') })
  if (value.employeeDecision) rows.push({ label: 'Employee decision', value: medicalRefusalDecisionLabel(value) })
  if (value.patientStatement) rows.push({ label: 'Patient statement', value: value.patientStatement })

  if (value.employeeSignedAt) {
    rows.push({ label: 'Employee signed', value: formatMedicalRefusalDateTime(value.employeeSignedAt) })
  }

  if (value.witnessName) {
    rows.push({ label: 'Witness', value: value.witnessTitle ? `${value.witnessName} (${value.witnessTitle})` : value.witnessName })
  }

  if (value.witnessSignedAt) {
    rows.push({ label: 'Witness signed', value: formatMedicalRefusalDateTime(value.witnessSignedAt) })
  }

  if (value.additionalComments) rows.push({ label: 'Additional comments', value: value.additionalComments })

  return rows
}

/**
 * What an incident save stores in forge_incidents.medical_refusal: the checked acknowledgment for a medical
 * refusal incident, null for any other type.
 */
export const medicalRefusalForSave = (
  incidentType: string | null,
  raw: unknown
): { ok: true; value: MedicalRefusal | null } | { ok: false; error: string } => {
  if (incidentType !== MEDICAL_REFUSAL_INCIDENT_TYPE) return { ok: true, value: null }

  const value = parseMedicalRefusal(raw)
  const error = medicalRefusalValidationMessage(value)

  return error ? { ok: false, error } : { ok: true, value }
}
