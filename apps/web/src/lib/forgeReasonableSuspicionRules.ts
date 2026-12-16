/**
 * Port of 1.0's Incidents -> Drug/Alcohol (industrial-web reasonable-suspicion.ts): the supervisor's reasonable
 * suspicion observation record, documenting the specific, contemporaneous signs that led to drug and/or alcohol
 * testing, removal from duty and transportation. 1.0's wording, signs and checks are unchanged. Consent and test
 * results live in the drug & alcohol consent forms on the same incident (forgeDrugAlcoholConsentRules.ts).
 *
 * Stored as forge_incidents.reasonable_suspicion on incidents of type DRUG_ALCOHOL_INCIDENT_TYPE.
 */
import { formatDrugAlcoholDateTime, isDrugAlcoholSignature } from './forgeDrugAlcoholConsentRules.ts'

export const DRUG_ALCOHOL_INCIDENT_TYPE = 'drug_alcohol'

export const REASONABLE_SUSPICION_TITLE = 'Reasonable Suspicion Observation'

export const REASONABLE_SUSPICION_INSTRUCTIONS =
  "Record only what you personally saw, heard, or smelled, as it happened. Reasonable suspicion must be based on specific, current observations of the employee's appearance, behavior, speech, or body odor."

export const REASONABLE_SUSPICION_DOT_TRAINING_WARNING =
  'DOT reasonable-suspicion testing must be ordered by a supervisor who has completed reasonable-suspicion training (49 CFR 382.307 and 382.603).'

export const REASONABLE_SUSPICION_INDICATOR_GROUPS = [
  {
    id: 'appearance',
    label: 'Appearance',
    options: [
      { id: 'bloodshot-eyes', label: 'Bloodshot, watery, or glassy eyes' },
      { id: 'pupils', label: 'Dilated or constricted pupils' },
      { id: 'flushed-pale', label: 'Flushed or unusually pale face' },
      { id: 'disheveled', label: 'Disheveled or unkempt appearance' },
      { id: 'sweating', label: 'Excessive sweating' }
    ]
  },
  {
    id: 'behavior',
    label: 'Behavior',
    options: [
      { id: 'drowsy', label: 'Drowsy, sleeping, or difficult to wake' },
      { id: 'confused', label: 'Confused or disoriented' },
      { id: 'aggressive', label: 'Aggressive, combative, or argumentative' },
      { id: 'mood-swings', label: 'Unusual mood swings or agitation' },
      { id: 'paranoid', label: 'Paranoid, anxious, or hyperactive' }
    ]
  },
  {
    id: 'speech',
    label: 'Speech',
    options: [
      { id: 'slurred-speech', label: 'Slurred or incoherent speech' },
      { id: 'rapid-speech', label: 'Unusually rapid or slow speech' }
    ]
  },
  {
    id: 'coordination',
    label: 'Coordination and balance',
    options: [
      { id: 'unsteady-gait', label: 'Unsteady gait, stumbling, or swaying' },
      { id: 'poor-coordination', label: 'Poor coordination or fumbling' },
      { id: 'tremors', label: 'Hand tremors' }
    ]
  },
  {
    id: 'odor',
    label: 'Odor',
    options: [
      { id: 'odor-alcohol', label: 'Odor of alcohol' },
      { id: 'odor-marijuana', label: 'Odor of marijuana' }
    ]
  },
  {
    id: 'conduct',
    label: 'Conduct and evidence',
    options: [
      { id: 'observed-use', label: 'Observed using drugs or alcohol' },
      { id: 'possession', label: 'Possession of drugs, alcohol, or paraphernalia' },
      { id: 'unsafe-work', label: 'Unsafe work practices or near miss' },
      { id: 'performance', label: 'Sudden decline in work performance' }
    ]
  }
] as const

export const REASONABLE_SUSPICION_TRANSPORT_OPTIONS = [
  { id: 'company-escort', label: 'Company representative escorted employee' },
  { id: 'rideshare', label: 'Taxi / rideshare arranged by company' },
  { id: 'family', label: 'Family member or friend picked up employee' },
  { id: 'ems', label: 'Emergency medical services' },
  { id: 'refused', label: 'Employee refused transportation' },
  { id: 'other', label: 'Other' }
] as const

export type ReasonableSuspicionIndicatorId = (typeof REASONABLE_SUSPICION_INDICATOR_GROUPS)[number]['options'][number]['id']
export type ReasonableSuspicionTransportId = (typeof REASONABLE_SUSPICION_TRANSPORT_OPTIONS)[number]['id'] | ''

export type ReasonableSuspicion = {
  observedAt: string
  indicators: ReasonableSuspicionIndicatorId[]
  indicatorsOther: string

  /** Specific, contemporaneous description of what the observer saw, heard, or smelled. */
  observationNarrative: string

  /** Employee is a DOT-covered driver (49 CFR Part 382 rules apply). */
  dotCovered: boolean | null
  observerName: string
  observerTitle: string

  /** Observer completed reasonable-suspicion supervisor training. */
  observerTrained: boolean
  observerSignature: string
  observerSignedAt: string
  secondObserverName: string
  secondObserverTitle: string
  secondObserverSignature: string
  removedFromDuty: boolean
  removedFromDutyAt: string
  transportation: ReasonableSuspicionTransportId
  transportationOther: string
  employeeStatement: string
  followUpNotes: string
}

const SHORT_MAX = 200
const LONG_MAX = 4000

const INDICATOR_OPTIONS: ReadonlyArray<{ id: string; label: string }> = REASONABLE_SUSPICION_INDICATOR_GROUPS.flatMap(group => [...group.options])
const INDICATOR_IDS = new Set(INDICATOR_OPTIONS.map(option => option.id))
const TRANSPORT_IDS = new Set<string>(REASONABLE_SUSPICION_TRANSPORT_OPTIONS.map(option => option.id))

export const emptyReasonableSuspicion = (observedAt = ''): ReasonableSuspicion => ({
  observedAt,
  indicators: [],
  indicatorsOther: '',
  observationNarrative: '',
  dotCovered: null,
  observerName: '',
  observerTitle: '',
  observerTrained: false,
  observerSignature: '',
  observerSignedAt: '',
  secondObserverName: '',
  secondObserverTitle: '',
  secondObserverSignature: '',
  removedFromDuty: false,
  removedFromDutyAt: '',
  transportation: '',
  transportationOther: '',
  employeeStatement: '',
  followUpNotes: ''
})

const asText = (value: unknown) => (typeof value === 'string' ? value : '')
const asFlag = (value: unknown) => value === true || String(value ?? '').toLowerCase() === 'true'

const asYesNo = (value: unknown): boolean | null => {
  if (value === true || value === false) return value
  const text = String(value ?? '').trim().toLowerCase()

  if (text === 'true' || text === 'yes') return true
  if (text === 'false' || text === 'no') return false

  return null
}

export const parseReasonableSuspicion = (raw: unknown): ReasonableSuspicion => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return emptyReasonableSuspicion()
  const row = raw as Record<string, unknown>
  const seen = new Set<string>()

  const indicators = (Array.isArray(row.indicators) ? row.indicators : [])
    .map(item => asText(item).trim())
    .filter((id): id is ReasonableSuspicionIndicatorId => {
      if (!INDICATOR_IDS.has(id) || seen.has(id)) return false
      seen.add(id)

      return true
    })

  const transportation = asText(row.transportation).trim()

  return {
    observedAt: asText(row.observedAt).trim(),
    indicators,
    indicatorsOther: asText(row.indicatorsOther).trim(),
    observationNarrative: asText(row.observationNarrative),
    dotCovered: asYesNo(row.dotCovered),
    observerName: asText(row.observerName).trim(),
    observerTitle: asText(row.observerTitle).trim(),
    observerTrained: asFlag(row.observerTrained),
    observerSignature: asText(row.observerSignature),
    observerSignedAt: asText(row.observerSignedAt).trim(),
    secondObserverName: asText(row.secondObserverName).trim(),
    secondObserverTitle: asText(row.secondObserverTitle).trim(),
    secondObserverSignature: asText(row.secondObserverSignature),
    removedFromDuty: asFlag(row.removedFromDuty),
    removedFromDutyAt: asText(row.removedFromDutyAt).trim(),
    transportation: TRANSPORT_IDS.has(transportation) ? (transportation as ReasonableSuspicionTransportId) : '',
    transportationOther: asText(row.transportationOther).trim(),
    employeeStatement: asText(row.employeeStatement),
    followUpNotes: asText(row.followUpNotes)
  }
}

export const reasonableSuspicionHasContent = (value: ReasonableSuspicion) =>
  Boolean(
    value.observedAt ||
      value.indicators.length ||
      value.indicatorsOther ||
      value.observationNarrative.trim() ||
      value.dotCovered !== null ||
      value.observerName ||
      value.observerTitle ||
      value.observerTrained ||
      value.observerSignature.trim() ||
      value.secondObserverName ||
      value.removedFromDuty ||
      value.transportation ||
      value.employeeStatement.trim() ||
      value.followUpNotes.trim()
  )

/** 1.0's checks, in 1.0's order, after 2.0's own limits on lengths and signatures. */
export const reasonableSuspicionValidationMessage = (value: ReasonableSuspicion): string | null => {
  for (const key of ['indicatorsOther', 'observerName', 'observerTitle', 'secondObserverName', 'secondObserverTitle', 'transportationOther'] as const) {
    if (value[key].length > SHORT_MAX) return `Keep each name, title and short answer under ${SHORT_MAX} characters.`
  }

  for (const key of ['observationNarrative', 'employeeStatement', 'followUpNotes'] as const) {
    if (value[key].length > LONG_MAX) return `Keep the observations, statement and follow-up under ${LONG_MAX} characters each.`
  }

  for (const [key, who] of [
    ['observerSignature', 'supervisor'],
    ['secondObserverSignature', 'second observer']
  ] as const) {
    if (value[key] && !isDrugAlcoholSignature(value[key])) return `The ${who} signature isn't a valid drawn signature. Sign again.`
  }

  if (!value.observedAt.trim()) return 'Enter the date and time the employee was observed.'
  if (value.indicators.length === 0 && !value.indicatorsOther.trim()) return 'Select at least one observed sign (or describe Other signs).'
  if (!value.observationNarrative.trim()) return 'Describe the specific observations that led to reasonable suspicion.'
  if (value.dotCovered === null) return 'Indicate whether the employee is a DOT-covered driver.'
  if (!value.observerName.trim()) return "Enter the observing supervisor's name."
  if (!value.observerSignature.trim()) return 'The observing supervisor must sign the observation.'
  if (value.transportation === 'other' && !value.transportationOther.trim()) return 'Describe the Other transportation arrangement.'

  return null
}

/** A drug & alcohol incident documents the test too: 1.0 refused one without a consent form. */
export const DRUG_ALCOHOL_CONSENT_REQUIRED = 'Add a drug & alcohol consent form for the employee being tested.'

/**
 * What an incident save stores in forge_incidents.reasonable_suspicion: the checked observation for a drug & alcohol
 * incident, null for any other type.
 */
export const reasonableSuspicionForSave = (
  incidentType: string | null,
  raw: unknown
): { ok: true; value: ReasonableSuspicion | null } | { ok: false; error: string } => {
  if (incidentType !== DRUG_ALCOHOL_INCIDENT_TYPE) return { ok: true, value: null }

  const value = parseReasonableSuspicion(raw)
  const error = reasonableSuspicionValidationMessage(value)

  return error ? { ok: false, error } : { ok: true, value }
}

const parseLocalDateTime = (value: string) => {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(value.trim())

  if (!match) return null
  const [, year, month, day, hour, minute] = match

  return Date.UTC(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute))
}

const formatLocalDateTime = (time: number) => new Date(time).toISOString().slice(0, 16)

/**
 * Testing windows measured from the observation (DOT 49 CFR 382.307): alcohol within 2 hours, stop attempting after
 * 8 hours; drug within 32 hours. Wall-clock arithmetic on the local time as entered.
 */
export const reasonableSuspicionTestDeadlines = (observedAt: string) => {
  const start = parseLocalDateTime(observedAt)

  if (start === null) return null
  const hours = (n: number) => formatLocalDateTime(start + n * 3_600_000)

  return { alcoholBy: hours(2), alcoholCutoff: hours(8), drugBy: hours(32) }
}

export const reasonableSuspicionIndicatorLabel = (id: string) => INDICATOR_OPTIONS.find(option => option.id === id)?.label ?? id

export const reasonableSuspicionIndicatorLabels = (value: ReasonableSuspicion) => {
  const labels = value.indicators.map(reasonableSuspicionIndicatorLabel)

  if (value.indicatorsOther.trim()) labels.push(`Other: ${value.indicatorsOther.trim()}`)

  return labels
}

export const reasonableSuspicionTransportLabel = (value: ReasonableSuspicion) => {
  if (!value.transportation) return ''
  if (value.transportation === 'other') return value.transportationOther || 'Other'

  return REASONABLE_SUSPICION_TRANSPORT_OPTIONS.find(option => option.id === value.transportation)?.label ?? value.transportation
}

const withTitle = (name: string, title: string) => (title ? `${name} (${title})` : name)

/** Label/value rows for the incident page (1.0 formatReasonableSuspicionDetailLines). */
export const reasonableSuspicionDetailRows = (value: ReasonableSuspicion): Array<{ label: string; value: string }> => {
  const rows: Array<{ label: string; value: string }> = []
  const indicators = reasonableSuspicionIndicatorLabels(value)

  if (value.observedAt) rows.push({ label: 'Observed', value: formatDrugAlcoholDateTime(value.observedAt) })
  if (indicators.length) rows.push({ label: 'Observed signs', value: indicators.join('; ') })
  if (value.observationNarrative.trim()) rows.push({ label: 'Observations', value: value.observationNarrative.trim() })
  if (value.dotCovered !== null) rows.push({ label: 'DOT-covered driver', value: value.dotCovered ? 'Yes' : 'No' })

  if (value.observerName) {
    rows.push({
      label: 'Observing supervisor',
      value: `${withTitle(value.observerName, value.observerTitle)}${value.observerTrained ? ' - reasonable-suspicion trained' : ''}`
    })
  }

  if (value.observerSignedAt) rows.push({ label: 'Supervisor signed', value: formatDrugAlcoholDateTime(value.observerSignedAt) })
  if (value.secondObserverName) rows.push({ label: 'Second observer', value: withTitle(value.secondObserverName, value.secondObserverTitle) })

  if (value.removedFromDuty) {
    rows.push({ label: 'Removed from duty', value: value.removedFromDutyAt ? `Yes - ${formatDrugAlcoholDateTime(value.removedFromDutyAt)}` : 'Yes' })
  }

  if (value.transportation) rows.push({ label: 'Transportation', value: reasonableSuspicionTransportLabel(value) })
  if (value.employeeStatement.trim()) rows.push({ label: 'Employee statement', value: value.employeeStatement.trim() })
  if (value.followUpNotes.trim()) rows.push({ label: 'Follow-up', value: value.followUpNotes.trim() })

  return rows
}
