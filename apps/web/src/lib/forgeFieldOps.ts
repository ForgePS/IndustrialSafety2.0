import { createServiceRoleClient } from '@repo/supabase/server'

import type { FieldSession } from '@/lib/forgeField'
import { moduleRecordSources } from '@/lib/forgeFieldModules'
import type { MyRecord } from '@/lib/forgeFieldOpsRules'
import { sortRecords } from '@/lib/forgeFieldOpsRules'

/**
 * Field slice F6: the server reads behind the Field app's operations, emergency and My records screens that the
 * modules don't already have. Writes go through the modules' own actions.
 */

const db = () => createServiceRoleClient() as any

const allowed = (session: FieldSession, key: string) => session.view.permissions.has(key)
const hasModule = (session: FieldSession, route: string) => session.view.moduleRoutes.has(route)

// ---------------------------------------------------------------------------------------------------------------------
// Emergency
// ---------------------------------------------------------------------------------------------------------------------

export type FieldAlert = {
  id: string
  alert_number: string
  headline: string
  alert_type: string
  severity: string
  is_drill: boolean
  requires_response: boolean
  sent_at: string
  myStatus: string | null
}

/** Active alerts sent to the person, newest first, with their answer if they gave one. Anyone sent an alert may open it. */
export const myActiveAlerts = async (organizationId: string, userId: string): Promise<FieldAlert[]> => {
  const { data, error } = await db()
    .from('forge_emergency_alert_recipients')
    .select('alert_id, forge_emergency_alerts!inner(id, alert_number, headline, alert_type, severity, is_drill, status, requires_response, sent_at)')
    .eq('organization_id', organizationId)
    .eq('user_id', userId)
    .eq('forge_emergency_alerts.status', 'active')

  if (error) throw new Error('Unable to load emergency alerts: ' + error.message)
  const alerts = (data || []).map((row: any) => row.forge_emergency_alerts).filter(Boolean)

  if (!alerts.length) return []

  const { data: answers } = await db()
    .from('forge_emergency_alert_responses')
    .select('alert_id, status')
    .eq('user_id', userId)
    .in(
      'alert_id',
      alerts.map((alert: any) => alert.id)
    )

  const status = new Map<string, string>((answers || []).map((row: any) => [row.alert_id, row.status]))

  return alerts
    .map((alert: any) => ({ ...alert, myStatus: status.get(alert.id) || null }))
    .sort((a: FieldAlert, b: FieldAlert) => String(b.sent_at).localeCompare(String(a.sent_at)))
}

// ---------------------------------------------------------------------------------------------------------------------
// My records
// ---------------------------------------------------------------------------------------------------------------------

const quietly = async (label: string, failed: string[], load: () => Promise<MyRecord[]>) => {
  try {
    return await load()
  } catch (error) {
    console.error(`[field] my records: ${label} could not be loaded`, error)
    failed.push(label)

    return []
  }
}

const rows = async (query: any) => {
  const { data, error } = await query

  if (error) throw new Error(error.message)

  return (data || []) as any[]
}

/**
 * What the person did themselves: inspections they did, reports they filed under their own name, forms they
 * submitted, JSAs and documents they acknowledged, DVIRs and forklift checks, spills and sanitation concerns.
 * Anonymous observations are never listed (their reporter is kept apart). A record links to its page only when the
 * person may open that page; otherwise it is listed without a link.
 */
export const loadMyRecords = async (session: FieldSession, { limit = 50 } = {}) => {
  const { organizationId, userId } = session
  const failed: string[] = []
  const link = (key: string, href: string) => (allowed(session, key) ? href : null)
  const sources: Array<Promise<MyRecord[]>> = []

  const add = (enabled: boolean, label: string, load: () => Promise<MyRecord[]>) => {
    if (enabled) sources.push(quietly(label, failed, load))
  }

  add(hasModule(session, '/inspections'), 'inspections', async () =>
    (
      await rows(
        db()
          .from('forge_inspections')
          .select('id, inspection_number, template_name_snapshot, status, inspection_date, completed_at, submitted_at')
          .eq('organization_id', organizationId)
          .eq('inspector_user_id', userId)
          .neq('status', 'draft')
          .order('inspection_date', { ascending: false })
          .limit(limit)
      )
    ).map(row => ({
      kind: 'inspection' as const,
      id: row.id,
      title: row.template_name_snapshot || 'Inspection',
      number: row.inspection_number,
      status: row.status,
      at: row.completed_at || row.submitted_at || row.inspection_date,
      href: link('inspections.view', `/inspections/${row.id}`)
    }))
  )

  add(hasModule(session, '/incidents'), 'incident reports', async () =>
    (
      await rows(
        db()
          .from('forge_incidents')
          .select('id, incident_number, incident_type, summary, status, reported_at, created_at')
          .eq('organization_id', organizationId)
          .eq('reported_by_user_id', userId)
          .order('created_at', { ascending: false })
          .limit(limit)
      )
    ).map(row => ({
      kind: 'incident' as const,
      id: row.id,
      title: row.summary || String(row.incident_type || 'Incident').replace(/_/g, ' '),
      number: row.incident_number,
      status: row.status,
      at: row.reported_at || row.created_at,
      href: link('incidents.view', `/incidents/${row.id}`)
    }))
  )

  add(hasModule(session, '/observations'), 'observations', async () =>
    (
      await rows(
        db()
          .from('forge_observations')
          .select('id, observation_number, title, status, submitted_at, created_at')
          .eq('organization_id', organizationId)
          .eq('reported_by_user_id', userId)
          .eq('reporting_mode', 'named')
          .is('archived_at', null)
          .order('created_at', { ascending: false })
          .limit(limit)
      )
    ).map(row => ({
      kind: 'observation' as const,
      id: row.id,
      title: row.title || 'Observation',
      number: row.observation_number,
      status: row.status,
      at: row.submitted_at || row.created_at,
      href: link('observations.view', `/observations/${row.id}`)
    }))
  )

  add(hasModule(session, '/forms'), 'form submissions', async () =>
    (
      await rows(
        db()
          .from('forge_form_submissions')
          .select('id, submission_number, title, status, submitted_at')
          .eq('organization_id', organizationId)
          .eq('submitted_by', userId)
          .neq('status', 'draft')
          .is('archived_at', null)
          .order('submitted_at', { ascending: false, nullsFirst: false })
          .limit(limit)
      )
    )
      .filter(row => row.submitted_at)
      .map(row => ({
        kind: 'form' as const,
        id: row.id,
        title: row.title || 'Form',
        number: row.submission_number,
        status: row.status,
        at: row.submitted_at,
        href: link('forms.view', `/forms/submissions/${row.id}`)
      }))
  )

  add(hasModule(session, '/jsas'), 'JSA acknowledgments', async () =>
    (
      await rows(
        db()
          .from('forge_jsa_execution_participants')
          .select('id, acknowledged_at, forge_jsa_executions!inner(id, jsa_id, execution_number, status, forge_jsas(title))')
          .eq('organization_id', organizationId)
          .eq('user_id', userId)
          .not('acknowledged_at', 'is', null)
          .order('acknowledged_at', { ascending: false })
          .limit(limit)
      )
    ).map(row => ({
      kind: 'jsa' as const,
      id: row.id,
      title: row.forge_jsa_executions?.forge_jsas?.title || 'JSA',
      number: row.forge_jsa_executions?.execution_number || null,
      status: 'acknowledged',
      at: row.acknowledged_at,
      href: link('jsa_jha.view', `/jsas/${row.forge_jsa_executions?.jsa_id}/executions/${row.forge_jsa_executions?.id}`)
    }))
  )

  add(hasModule(session, '/documents'), 'document acknowledgments', async () =>
    (
      await rows(
        db()
          .from('forge_document_acknowledgments')
          .select('id, document_id, acknowledged_at, forge_documents(name, document_number)')
          .eq('organization_id', organizationId)
          .eq('user_id', userId)
          .order('acknowledged_at', { ascending: false })
          .limit(limit)
      )
    ).map(row => ({
      kind: 'document' as const,
      id: row.id,
      title: row.forge_documents?.name || 'Document',
      number: row.forge_documents?.document_number || null,
      status: 'acknowledged',
      at: row.acknowledged_at,
      href: link('documents.view', `/documents/${row.document_id}`)
    }))
  )

  add(hasModule(session, '/fleet'), 'DVIRs', async () =>
    (
      await rows(
        db()
          .from('forge_fleet_dvirs')
          .select('id, dvir_number, trip_type, status, inspection_date, created_at, vehicle:forge_fleet_vehicles!forge_fleet_dvirs_vehicle_id_fkey(vehicle_number)')
          .eq('organization_id', organizationId)
          .eq('driver_user_id', userId)
          .is('archived_at', null)
          .order('created_at', { ascending: false })
          .limit(limit)
      )
    ).map(row => ({
      kind: 'dvir' as const,
      id: row.id,
      title: `${row.trip_type === 'post_trip' ? 'Post-trip' : 'Pre-trip'} DVIR${row.vehicle?.vehicle_number ? ` · ${row.vehicle.vehicle_number}` : ''}`,
      number: row.dvir_number,
      status: row.status,
      at: row.created_at,
      href: link('fleet.view', `/fleet/dvirs/${row.id}`)
    }))
  )

  add(hasModule(session, '/forklifts'), 'forklift checks', async () =>
    (
      await rows(
        db()
          .from('forge_forklift_checks')
          .select('id, result, performed_at, forge_assets(name, asset_number)')
          .eq('organization_id', organizationId)
          .eq('performed_by_user_id', userId)
          .order('performed_at', { ascending: false })
          .limit(limit)
      )
    ).map(row => ({
      kind: 'forklift_check' as const,
      id: row.id,
      title: `Pre-shift check${row.forge_assets?.name ? ` · ${row.forge_assets.name}` : ''}`,
      number: row.forge_assets?.asset_number || null,
      status: row.result,
      at: row.performed_at,
      href: link('forklifts.view', `/forklifts/checks/${row.id}`)
    }))
  )

  if (hasModule(session, '/sanitation')) {
    add(true, 'spill reports', async () =>
      (
        await rows(
          db()
            .from('forge_sanitation_spills')
            .select('id, spill_number, product, status, reported_at')
            .eq('organization_id', organizationId)
            .eq('reported_by', userId)
            .order('reported_at', { ascending: false })
            .limit(limit)
        )
      ).map(row => ({
        kind: 'spill' as const,
        id: row.id,
        title: `Spill: ${row.product}`,
        number: row.spill_number,
        status: row.status,
        at: row.reported_at,
        href: link('sanitation.view', `/sanitation/spills/${row.id}`)
      }))
    )
    add(true, 'sanitation concerns', async () =>
      (
        await rows(
          db()
            .from('forge_sanitation_concerns')
            .select('id, concern_number, concern_type, status, reported_at')
            .eq('organization_id', organizationId)
            .eq('reported_by', userId)
            .order('reported_at', { ascending: false })
            .limit(limit)
        )
      ).map(row => ({
        kind: 'concern' as const,
        id: row.id,
        title: `Concern: ${String(row.concern_type || 'other').replace(/_/g, ' ')}`,
        number: row.concern_number,
        status: row.status,
        at: row.reported_at,
        href: link('sanitation.view', `/sanitation/concerns/${row.id}`)
      }))
    )
  }

  // F8a: crane, machine, warehouse and production line checks.
  for (const source of moduleRecordSources(session, limit)) add(hasModule(session, source.route), source.label, source.load)

  const records = (await Promise.all(sources)).flat()

  return { records: sortRecords(records), failed }
}
