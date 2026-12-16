/**
 * Drug & Alcohol Consent and Test: port of 1.0's industrial-web lib/drug-alcohol-incident.ts, wording unchanged.
 * One consent form per employee on an incident, for post-accident or other required testing: the employee's
 * acknowledgments and signature, a witness, and the test's status, collection and results.
 * Stored as forge_incidents.drug_alcohol_consents (an array). No imports, so unit tests can load it.
 */

export const DRUG_ALCOHOL_CONSENT_TITLE = 'Drug & Alcohol Consent and Test'

export const DRUG_ALCOHOL_CONSENT_INTRO = [
  'Following a workplace incident, the company may require drug and/or alcohol testing consistent with company policy and applicable law (including DOT rules when the employee is a covered driver).',
  'I acknowledge that I have been informed of the reason for testing, the type of test requested, and that refusing a required test may result in disciplinary action up to and including termination, subject to applicable policy and law.',
  'I authorize the collection of specimens (urine, breath, saliva, or other methods as directed) and the release of test results to authorized company representatives for safety and compliance purposes.'
] as const

export const DRUG_ALCOHOL_CONSENT_OPTIONS = [
  { id: 'informed', label: 'I have been informed why drug and/or alcohol testing is being requested.' },
  {
    id: 'voluntaryConsent',
    label: 'I voluntarily consent to the testing described above (or acknowledge a required test under company/DOT policy).'
  },
  {
    id: 'understandsRefusal',
    label:
      'I understand that refusing a required test, adulterating a specimen, or failing to cooperate may be treated as a policy violation.'
  },
  {
    id: 'authorizesResults',
    label: 'I authorize release of test results to authorized company safety, HR, and/or DOT compliance representatives.'
  },
  { id: 'mayAskQuestions', label: 'I have had the opportunity to ask questions about the testing process.' }
] as const

export const DRUG_ALCOHOL_REASON_OPTIONS = [
  { id: 'post-accident', label: 'Post-accident' },
  { id: 'reasonable-suspicion', label: 'Reasonable suspicion' },
  { id: 'random', label: 'Random' },
  { id: 'follow-up', label: 'Follow-up' },
  { id: 'return-to-duty', label: 'Return-to-duty' },
  { id: 'other', label: 'Other' }
] as const

export const DRUG_ALCOHOL_TEST_STATUS_OPTIONS = [
  { id: 'not-started', label: 'Not started' },
  { id: 'ordered', label: 'Ordered / scheduled' },
  { id: 'in-progress', label: 'Collection in progress' },
  { id: 'completed', label: 'Completed' },
  { id: 'refused', label: 'Refused' },
  { id: 'cancelled', label: 'Cancelled' }
] as const

export const DRUG_ALCOHOL_SUBSTANCE_OPTIONS = [
  { id: 'drug', label: 'Drug' },
  { id: 'alcohol', label: 'Alcohol' }
] as const

/** At most this many consent forms on one incident (one per employee involved). */
export const MAX_DRUG_ALCOHOL_CONSENTS = 25
const MAX_SHORT_TEXT = 200
const MAX_LONG_TEXT = 4000
const MAX_SIGNATURE_LENGTH = 400_000

export type DrugAlcoholConsentId = (typeof DRUG_ALCOHOL_CONSENT_OPTIONS)[number]['id']
export type DrugAlcoholReasonId = (typeof DRUG_ALCOHOL_REASON_OPTIONS)[number]['id'] | ''
export type DrugAlcoholTestStatusId = (typeof DRUG_ALCOHOL_TEST_STATUS_OPTIONS)[number]['id']
export type DrugAlcoholSubstanceId = (typeof DRUG_ALCOHOL_SUBSTANCE_OPTIONS)[number]['id']

export type DrugAlcoholConsent = {

  /** Stable id so list edits and removals keep the right form. */
  id: string
  employeeName: string
  personnelId: string
  testingRequired: boolean
  reason: DrugAlcoholReasonId
  reasonOther: string
  consent: Record<DrugAlcoholConsentId, boolean>
  employeeSignature: string
  employeeSignedAt: string
  witnessName: string
  witnessSignature: string
  witnessSignedAt: string
  testStatus: DrugAlcoholTestStatusId
  substances: DrugAlcoholSubstanceId[]
  collectionSite: string
  orderedAt: string
  completedAt: string
  resultNotes: string
  additionalComments: string
}

const CONSENT_IDS = DRUG_ALCOHOL_CONSENT_OPTIONS.map(option => option.id)
const REASON_IDS = DRUG_ALCOHOL_REASON_OPTIONS.map(option => option.id) as readonly string[]
const STATUS_IDS = DRUG_ALCOHOL_TEST_STATUS_OPTIONS.map(option => option.id) as readonly string[]
const SUBSTANCE_IDS = DRUG_ALCOHOL_SUBSTANCE_OPTIONS.map(option => option.id) as readonly string[]
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const emptyConsentFlags = () =>
  Object.fromEntries(CONSENT_IDS.map(id => [id, false])) as Record<DrugAlcoholConsentId, boolean>

const newId = () =>
  typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `da-${Date.now()}-${Math.random().toString(36).slice(2)}`

/** A new consent form from the incident editor: testing is implied by adding one (1.0 newDrugAlcoholConsent). */
export const newDrugAlcoholConsent = (
  employee: { employeeName?: string; personnelId?: string } = {},
  reason: DrugAlcoholReasonId = 'post-accident'
): DrugAlcoholConsent => ({
  id: newId(),
  employeeName: employee.employeeName?.trim() ?? '',
  personnelId: employee.personnelId?.trim() ?? '',
  testingRequired: true,
  reason,
  reasonOther: '',
  consent: emptyConsentFlags(),
  employeeSignature: '',
  employeeSignedAt: '',
  witnessName: '',
  witnessSignature: '',
  witnessSignedAt: '',
  testStatus: 'not-started',
  substances: [],
  collectionSite: '',
  orderedAt: '',
  completedAt: '',
  resultNotes: '',
  additionalComments: ''
})

const asText = (value: unknown) => (typeof value === 'string' ? value : '')
const asBool = (value: unknown) => value === true || String(value ?? '').toLowerCase() === 'true'

/** A drawn signature: 2.0's pad saves PNG; 1.0's pad saved JPEG, which consents copied from 1.0 keep. */
export const isDrugAlcoholSignature = (value: unknown): value is string =>
  typeof value === 'string' &&
  /^data:image\/(?:png|jpeg);base64,[A-Za-z0-9+/=]+$/.test(value) &&
  value.length > 200 &&
  value.length <= MAX_SIGNATURE_LENGTH

/** Reads one stored, submitted or 1.0 consent form (1.0 parseDrugAlcoholIncident), dropping unknown keys. */
export const parseDrugAlcoholConsent = (raw: unknown): DrugAlcoholConsent => {
  const row = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  const consentRaw = row.consent && typeof row.consent === 'object' && !Array.isArray(row.consent) ? (row.consent as Record<string, unknown>) : {}
  const consent = emptyConsentFlags()

  for (const id of CONSENT_IDS) consent[id] = asBool(consentRaw[id])

  const reason = asText(row.reason).trim()
  const status = asText(row.testStatus).trim()
  const personnelId = asText(row.personnelId).trim()
  const substances = (Array.isArray(row.substances) ? row.substances : []).map(item => asText(item).trim())
  const id = asText(row.id).trim()

  return {
    id: id && id.length <= 100 ? id : newId(),
    employeeName: asText(row.employeeName).trim(),
    personnelId,
    testingRequired: asBool(row.testingRequired),
    reason: REASON_IDS.includes(reason) ? (reason as DrugAlcoholReasonId) : '',
    reasonOther: asText(row.reasonOther).trim(),
    consent,
    employeeSignature: asText(row.employeeSignature),
    employeeSignedAt: asText(row.employeeSignedAt).trim(),
    witnessName: asText(row.witnessName).trim(),
    witnessSignature: asText(row.witnessSignature),
    witnessSignedAt: asText(row.witnessSignedAt).trim(),
    testStatus: STATUS_IDS.includes(status) ? (status as DrugAlcoholTestStatusId) : 'not-started',
    substances: SUBSTANCE_IDS.filter(item => substances.includes(item)) as DrugAlcoholSubstanceId[],
    collectionSite: asText(row.collectionSite).trim(),
    orderedAt: asText(row.orderedAt).trim(),
    completedAt: asText(row.completedAt).trim(),
    resultNotes: asText(row.resultNotes).trim(),
    additionalComments: asText(row.additionalComments).trim()
  }
}

/** 1.0 drugAlcoholIncidentHasContent: an untouched form is dropped when read. */
export const drugAlcoholConsentHasContent = (value: DrugAlcoholConsent) =>
  Boolean(
    value.testingRequired ||
      value.employeeName ||
      value.reason ||
      value.employeeSignature.trim() ||
      value.witnessSignature.trim() ||
      value.testStatus !== 'not-started' ||
      value.substances.length ||
      value.collectionSite ||
      value.resultNotes ||
      Object.values(value.consent).some(Boolean)
  )

/** The consent forms on an incident (forge_incidents.drug_alcohol_consents), untouched ones dropped. */
export const parseDrugAlcoholConsents = (raw: unknown): DrugAlcoholConsent[] =>
  (Array.isArray(raw) ? raw : []).map(parseDrugAlcoholConsent).filter(drugAlcoholConsentHasContent)

/** One form's first problem (1.0 drugAlcoholValidationMessage, plus 2.0 length and signature checks). */
export const drugAlcoholConsentValidationMessage = (value: DrugAlcoholConsent): string | null => {
  if (
    [value.employeeName, value.reasonOther, value.witnessName, value.collectionSite].some(text => text.length > MAX_SHORT_TEXT)
  ) {
    return `Names, the other reason and the collection site must be ${MAX_SHORT_TEXT} characters or fewer.`
  }

  if ([value.resultNotes, value.additionalComments].some(text => text.length > MAX_LONG_TEXT)) {
    return `Result notes and comments must be ${MAX_LONG_TEXT.toLocaleString('en-US')} characters or fewer.`
  }

  if (value.employeeSignature && !isDrugAlcoholSignature(value.employeeSignature)) {
    return 'The employee signature could not be read. Clear it and sign again.'
  }

  if (value.witnessSignature && !isDrugAlcoholSignature(value.witnessSignature)) {
    return 'The witness signature could not be read. Clear it and sign again.'
  }

  if (!value.testingRequired) return null
  if (!value.reason) return 'Select a reason for drug and/or alcohol testing.'
  if (value.reason === 'other' && !value.reasonOther) return 'Describe the other reason for testing.'

  // A refused test needs no consent or signature, only what was refused.
  if (value.testStatus === 'refused') {
    return value.substances.length ? null : 'Select whether drug, alcohol, or both tests were refused.'
  }

  if (!CONSENT_IDS.every(id => value.consent[id])) return 'Complete all drug & alcohol consent acknowledgments.'
  if (!value.employeeSignature.trim()) return 'Employee signature is required for drug & alcohol consent.'
  if (!value.substances.length) return 'Select whether drug, alcohol, or both tests are required.'

  return null
}

/** Every form's check; messages name the employee so a problem on one of several forms is findable. */
export const drugAlcoholConsentsValidationMessage = (consents: readonly DrugAlcoholConsent[]): string | null => {
  if (consents.length > MAX_DRUG_ALCOHOL_CONSENTS) {
    return `An incident can have at most ${MAX_DRUG_ALCOHOL_CONSENTS} drug & alcohol consent forms.`
  }

  for (const [index, consent] of consents.entries()) {
    if (!consent.employeeName) return `Consent form ${index + 1}: select or enter the employee.`

    const message = drugAlcoholConsentValidationMessage(consent)

    if (message) return `${consent.employeeName}: ${message}`
  }

  return null
}

/**
 * What an incident save stores in forge_incidents.drug_alcohol_consents: the checked forms, with an employee
 * link kept only when it is one of the company's people (personnelIds).
 */
export const drugAlcoholConsentsForSave = (
  raw: unknown,
  personnelIds: ReadonlySet<string>
): { ok: true; value: DrugAlcoholConsent[] } | { ok: false; error: string } => {
  const consents = parseDrugAlcoholConsents(raw).map(consent => ({
    ...consent,
    personnelId: UUID.test(consent.personnelId) && personnelIds.has(consent.personnelId) ? consent.personnelId : ''
  }))

  const error = drugAlcoholConsentsValidationMessage(consents)

  return error ? { ok: false, error } : { ok: true, value: consents }
}

export const drugAlcoholOptionLabel = (options: ReadonlyArray<{ id: string; label: string }>, id: string) =>
  options.find(option => option.id === id)?.label ?? id

export const drugAlcoholReasonLabel = (value: DrugAlcoholConsent) =>
  value.reason === 'other' && value.reasonOther ? `Other: ${value.reasonOther}` : value.reason ? drugAlcoholOptionLabel(DRUG_ALCOHOL_REASON_OPTIONS, value.reason) : ''

/** Formats a datetime-local value ("2026-12-15T09:30") for display without shifting its time zone. */
export const formatDrugAlcoholDateTime = (value: string) => {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(value)

  if (!match) return value
  const [, year, month, day, hour, minute] = match
  const hours = Number(hour)

  return `${Number(month)}/${Number(day)}/${year} ${hours % 12 || 12}:${minute} ${hours < 12 ? 'AM' : 'PM'}`
}

/** Label/value rows for the incident page (1.0 incident-print drugAlcoholConsentPrintBlocks). */
export const drugAlcoholConsentDetailRows = (value: DrugAlcoholConsent): Array<{ label: string; value: string }> =>
  [
    { label: 'Testing required', value: value.testingRequired ? 'Yes' : 'No' },
    { label: 'Reason', value: drugAlcoholReasonLabel(value) },
    { label: 'Tests', value: value.substances.map(id => drugAlcoholOptionLabel(DRUG_ALCOHOL_SUBSTANCE_OPTIONS, id)).join(', ') },
    { label: 'Test status', value: drugAlcoholOptionLabel(DRUG_ALCOHOL_TEST_STATUS_OPTIONS, value.testStatus) },
    { label: 'Consent signed', value: value.employeeSignature ? 'Yes' : 'No' },
    { label: 'Witness', value: value.witnessName },
    { label: 'Collection site', value: value.collectionSite },
    { label: 'Ordered / scheduled', value: formatDrugAlcoholDateTime(value.orderedAt) },
    { label: 'Collection completed', value: formatDrugAlcoholDateTime(value.completedAt) },
    { label: 'Result / MRO notes', value: value.resultNotes },
    { label: 'Additional comments', value: value.additionalComments }
  ].filter(row => row.value !== '')

/**
 * The consent forms a printout shows, each with its number on the incident ("Consent form 2 of 3"): every form, or
 * only the one whose id is consentId (none when the incident has no such form).
 */
export const drugAlcoholConsentsToPrint = (consents: readonly DrugAlcoholConsent[], consentId?: string | null) =>
  consents
    .map((consent, index) => ({ consent, number: index + 1 }))
    .filter(item => !consentId || item.consent.id === consentId)
