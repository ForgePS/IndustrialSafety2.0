'use server'

import { createIncident, submitIncident } from '@/app/(back)/incidents/actions'
import { createObservationAction, transitionObservation } from '@/app/(back)/observations/actions'
import { fieldSession } from '@/lib/forgeField'
import { fieldReportAllowed } from '@/lib/forgeFieldReports'
import { DESKTOP_ONLY_INCIDENT_TYPES, fieldReportKind } from '@/lib/forgeFieldRules'

export type FieldReportResult = { ok: true; id: string; resourceType: 'incident' | 'observation'; message: string; submitted: boolean } | { error: string }

/**
 * Field slice F3: file a report. The module's own create action (its permission, scope, form validation, audit),
 * then its own submit step, so the report reaches the people who review it. Presets for the report type are
 * applied here again, so the browser can't change them.
 */
export const submitFieldReport = async ({ slug, values }: { slug: string; values: Record<string, string | boolean | null> }): Promise<FieldReportResult> => {
  const session = await fieldSession()
  const kind = fieldReportKind(slug)

  if (!session?.allowed) return { error: 'You must be signed in to the Field app.' }
  if (!kind || !fieldReportAllowed(session, kind)) return { error: 'You cannot file this report.' }

  const clean: Record<string, string | boolean | null> = {}

  for (const [key, value] of Object.entries(values || {})) clean[key] = typeof value === 'string' ? value.slice(0, 10000) : typeof value === 'boolean' ? value : null

  Object.assign(clean, kind.presets)

  if (kind.module === 'incident') {
    if (DESKTOP_ONLY_INCIDENT_TYPES.includes(String(clean.incident_type || ''))) return { error: 'This type of report needs the full form on the full site.' }

    const occurred = new Date(String(clean.occurred_at || ''))

    if (!Number.isNaN(occurred.getTime())) clean.occurred_at = occurred.toISOString()

    const created = await createIncident(clean as any)

    if ('error' in created && created.error) return { error: created.error }

    const id = (created as { id: string }).id
    const submitted = await submitIncident(id)

    return { ok: true, id, resourceType: 'incident', message: 'Incident reported.', submitted: !('error' in submitted && submitted.error) }
  }

  const created = await createObservationAction(clean as any)

  if (!('ok' in created) || !created.ok) return { error: ('error' in created && created.error) || 'Unable to file the report.' }

  const sent = await transitionObservation({ observationId: created.id, transitionKey: 'submit', expectedRowVersion: created.rowVersion })

  return { ok: true, id: created.id, resourceType: 'observation', message: created.message, submitted: !('error' in sent && sent.error) }
}
