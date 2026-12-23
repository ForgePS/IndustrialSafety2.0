'use server'

import { createServiceRoleClient } from '@repo/supabase/server'

import { createIncident, submitIncident } from '@/app/(back)/incidents/actions'
import { createObservationAction, transitionObservation } from '@/app/(back)/observations/actions'
import { fieldSession } from '@/lib/forgeField'
import { fieldReportAllowed } from '@/lib/forgeFieldReports'
import { DESKTOP_ONLY_INCIDENT_TYPES, fieldReportKind } from '@/lib/forgeFieldRules'

export type FieldReportResult = { ok: true; id: string; resourceType: 'incident' | 'observation'; message: string; submitted: boolean } | { error: string }

/** The person's own observation with this id, null when there is none, or 'other' when the id is someone else's. */
const ownObservation = async (organizationId: string, userId: string, id: string) => {
  const { data } = await (createServiceRoleClient() as any).from('forge_observations').select('id, organization_id, created_by, status, row_version, observation_number').eq('id', id).maybeSingle()

  if (!data) return null

  return data.organization_id === organizationId && data.created_by === userId ? (data as { id: string; status: string; row_version: number; observation_number: string }) : ('other' as const)
}

/**
 * Field slice F3: file a report. The module's own create action (its permission, scope, form validation, audit),
 * then its own submit step, so the report reaches the people who review it. Presets for the report type are
 * applied here again, so the browser can't change them.
 */
export const submitFieldReport = async ({
  slug,
  values,
  recordId
}: {
  slug: string
  values: Record<string, string | boolean | null>

  /** Observations sent from the offline queue (F7a): the id the phone chose, so a repeat finds the first one. */
  recordId?: string
}): Promise<FieldReportResult> => {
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

  const prior = recordId ? await ownObservation(session.organizationId, session.userId, recordId) : null

  if (prior === 'other') return { error: 'Unable to file the report.' }

  // Filed by an earlier send that lost its answer; it may still need its submit step.
  if (prior) {
    const sent = prior.status === 'draft' ? await transitionObservation({ observationId: prior.id, transitionKey: 'submit', expectedRowVersion: prior.row_version }) : null

    return { ok: true, id: prior.id, resourceType: 'observation', message: `Observation ${prior.observation_number} created.`, submitted: !(sent && 'error' in sent && sent.error) }
  }

  const created = await createObservationAction(clean as any, recordId)

  if (!('ok' in created) || !created.ok) return { error: ('error' in created && created.error) || 'Unable to file the report.' }

  const sent = await transitionObservation({ observationId: created.id, transitionKey: 'submit', expectedRowVersion: created.rowVersion })

  return { ok: true, id: created.id, resourceType: 'observation', message: created.message, submitted: !('error' in sent && sent.error) }
}
