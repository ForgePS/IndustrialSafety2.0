/**
 * The incident report printout (/incidents/[id]/print), port of 1.0 platform-api industrial/incident-print.ts
 * (buildIncidentPrintableHtml): the incident's details and narrative, then each form recorded on it. No imports, so
 * unit tests can load it.
 */

export const INCIDENT_PRINT_TITLE = 'Incident Report'

/** The forms a printout can carry after the report; the person printing picks which (the `forms` query parameter). */
export const INCIDENT_PRINT_FORMS = [
  { key: 'medical-refusal', label: 'Medical refusal' },
  { key: 'drug-alcohol', label: 'Drug & alcohol consent' }
] as const

export type IncidentPrintFormKey = (typeof INCIDENT_PRINT_FORMS)[number]['key']

/**
 * Which recorded forms to print. With no `forms` parameter every recorded form prints; with one, only the forms it
 * names (comma-separated or repeated; empty prints none). A form the incident doesn't have never prints.
 */
export const incidentPrintForms = (
  requested: string | string[] | undefined | null,
  recorded: Record<IncidentPrintFormKey, boolean>
): Record<IncidentPrintFormKey, boolean> => {
  const chosen =
    requested === undefined || requested === null
      ? null
      : new Set(
          (Array.isArray(requested) ? requested : [requested])
            .flatMap(value => value.split(','))
            .map(value => value.trim())
            .filter(Boolean)
        )

  return Object.fromEntries(
    INCIDENT_PRINT_FORMS.map(({ key }) => [key, recorded[key] && (chosen === null || chosen.has(key))])
  ) as Record<IncidentPrintFormKey, boolean>
}

/** The `forms` parameter for a set of choices; every form chosen means no parameter (the default). */
export const incidentPrintFormsParam = (chosen: Record<IncidentPrintFormKey, boolean>, recorded: Record<IncidentPrintFormKey, boolean>) => {
  const available = INCIDENT_PRINT_FORMS.filter(({ key }) => recorded[key])

  if (available.every(({ key }) => chosen[key])) return null

  return available
    .filter(({ key }) => chosen[key])
    .map(({ key }) => key)
    .join(',')
}

/** The forge_incidents columns the printout reads (with the location and division joined). */
export type IncidentPrintSource = {
  incident_number: string
  summary: string
  occurred_at: string | null
  status?: string | null
  incident_type?: string | null
  severity?: string | null
  description?: string | null
  immediate_actions?: string | null
  involves_injury?: boolean | null
  involves_vehicle?: boolean | null
  property_damage?: boolean | null
  locations?: { name?: string | null } | null
  divisions?: { name?: string | null } | null
}

const occurredLabel = (value: string | null) => {
  if (!value) return ''
  const date = new Date(value)

  return Number.isNaN(date.getTime()) ? '' : date.toLocaleString('en-US')
}

/** The incident lines at the top of each form a printout carries (consent forms, refusal, observation). */
export const incidentPrintReference = (incident: IncidentPrintSource): Array<[string, string]> => [
  ['Incident', `${incident.incident_number} · ${incident.summary}`],
  ['Occurred', occurredLabel(incident.occurred_at)],
  ['Location', [incident.locations?.name, incident.divisions?.name].filter(Boolean).join(' · ')]
]

export const incidentReviewFlags = (incident: IncidentPrintSource) =>
  [incident.involves_injury ? 'Injury / Illness' : null, incident.involves_vehicle ? 'Vehicle' : null, incident.property_damage ? 'Property Damage' : null]
    .filter(Boolean)
    .join(', ') || 'None'

/** The report's detail lines; type, severity and status show the company's labels for their keys. */
export const incidentPrintDetailRows = ({
  incident,
  typeLabel,
  severityLabel,
  statusLabel,
  reportedBy
}: {
  incident: IncidentPrintSource
  typeLabel: string
  severityLabel: string
  statusLabel: string
  reportedBy: string
}): Array<[string, string]> => [
  ['Incident number', incident.incident_number],
  ['Summary', incident.summary],
  ['Type', typeLabel || incident.incident_type || ''],
  ['Severity', severityLabel || incident.severity || ''],
  ['Status', statusLabel || incident.status || ''],
  ['Occurred', occurredLabel(incident.occurred_at)],
  ['Location', incident.locations?.name || ''],
  ['Division', incident.divisions?.name || ''],
  ['Reported by', reportedBy],
  ['Review flags', incidentReviewFlags(incident)]
]
