import { createServiceRoleClient } from '@repo/supabase/server'

import { personnelSendEmail } from '@/lib/forgePersonnelEmail'
import { inChunks } from '@/lib/forgeFetchAll'
import type { Grant } from '@/lib/forgeSanitation'
import { companyTimeZone, covers, inScope, locationNames, userNameMap } from '@/lib/forgeSanitation'
import { listSanitationChemicals, namesFor } from '@/lib/forgeSanitationCleaning'
import type { ExportKind, ReportRange } from '@/lib/forgeSanitationReportRules'
import { EXPORT_KINDS, reportDateTime, yesNo } from '@/lib/forgeSanitationReportRules'
import {
  ACTIVITY_LEVELS,
  AIR_STATUS_LABELS,
  COMPLIANCE_LABELS,
  CONCERN_STATUS_LABELS,
  CONCERN_TYPES,
  DEVICE_TYPES,
  FINDING_STATUS_LABELS,
  FREQUENCIES,
  PEST_FREQUENCIES,
  SAMPLE_STATUS_LABELS,
  SAMPLE_TYPES,
  SEVERITY_LABELS,
  SPILL_HAZARDS,
  SPILL_STATUS_LABELS,
  TARGET_PESTS,
  TASK_STATUS_LABELS
} from '@/lib/forgeSanitationRules'

/**
 * Port slice 30d: the rows behind Sanitation's CSV exports and audit package. Each kind is read through the service
 * role with the person's sanitation locations applied (and a chosen location, when it is one of theirs), filtered on
 * its date column when a range is given, newest first. Times are written in the company's time zone. Chemicals are
 * company-wide, so they are listed for everyone who can see Sanitation, as on the Chemicals page.
 */

const db = () => createServiceRoleClient() as any

const label = (labels: Record<string, string>, value: string | null | undefined) => (value ? labels[value] || value.replace(/_/g, ' ') : '')

const TABLES: Record<Exclude<ExportKind, 'chemicals'>, string> = {
  inspections: 'forge_sanitation_inspections',
  findings: 'forge_sanitation_findings',
  dust: 'forge_sanitation_dust',
  tasks: 'forge_sanitation_tasks',
  schedule: 'forge_sanitation_schedules',
  spills: 'forge_sanitation_spills',
  concerns: 'forge_sanitation_concerns',
  pest_checks: 'forge_sanitation_pest_checks',
  pest_devices: 'forge_sanitation_pest_devices',
  samples: 'forge_sanitation_samples',
  air: 'forge_sanitation_air_requests'
}

const ORDER: Record<Exclude<ExportKind, 'chemicals'>, { column: string; ascending: boolean }> = {
  inspections: { column: 'started_at', ascending: false },
  findings: { column: 'created_at', ascending: false },
  dust: { column: 'measured_at', ascending: false },
  tasks: { column: 'due_at', ascending: false },
  schedule: { column: 'title', ascending: true },
  spills: { column: 'reported_at', ascending: false },
  concerns: { column: 'reported_at', ascending: false },
  pest_checks: { column: 'observed_at', ascending: false },
  pest_devices: { column: 'device_number', ascending: true },
  samples: { column: 'collected_at', ascending: false },
  air: { column: 'planned_at', ascending: false }
}

export type ReportTable = { kind: ExportKind; title: string; header: string[]; rows: unknown[][]; total: number }

const lookup = async (table: string, numberColumn: string, organizationId: string, ids: (string | null | undefined)[]) => {
  const unique = [...new Set(ids.filter(Boolean) as string[])]
  const out = new Map<string, string>()

  for (const chunk of inChunks(unique)) {
    const { data } = await db().from(table).select(`id, ${numberColumn}`).eq('organization_id', organizationId).in('id', chunk)

    for (const row of (data || []) as any[]) out.set(row.id, row[numberColumn])
  }

  return out
}

/**
 * One kind's rows for the person: at most `limit`, with the total that matched. `locationId` narrows to one of the
 * person's locations (ignored otherwise); `range` filters on the kind's date column. For the audit package
 * (`completedOnly`), inspections are the ones completed in the range, as in 1.0.
 */
export const reportTable = async ({
  kind,
  organizationId,
  grant,
  locationId,
  range,
  limit,
  completedOnly = false
}: {
  kind: ExportKind
  organizationId: string
  grant: Grant
  locationId?: string | null
  range: ReportRange | null
  limit: number
  completedOnly?: boolean
}): Promise<ReportTable> => {
  const title = EXPORT_KINDS[kind].label
  const timeZone = await companyTimeZone(organizationId)
  const at = (value: string | null | undefined) => reportDateTime(value, timeZone)

  if (kind === 'chemicals') {
    const chemicals = await listSanitationChemicals(organizationId)
    const areaNames = await lookup('forge_sanitation_areas', 'name', organizationId, chemicals.flatMap(row => row.restricted_area_ids || []))

    return {
      kind,
      title,
      total: chemicals.length,
      header: ['Product', 'Manufacturer', 'Chemical number', 'Catalog status', 'Purpose', 'Concentration', 'How applied', 'Contact time', 'Food-contact approved', 'Kept out of', 'Notes'],
      rows: chemicals
        .slice(0, limit)
        .map(row => [
          row.product_name,
          row.manufacturer || '',
          row.chemical_number,
          row.catalog_status,
          row.purpose,
          row.concentration || '',
          row.application_method || '',
          row.contact_time || '',
          yesNo(row.food_contact_approved),
          (row.restricted_area_ids || []).map(id => areaNames.get(id) || '').filter(Boolean).join('; '),
          row.notes || ''
        ])
    }
  }

  let query = inScope(db().from(TABLES[kind]).select('*', { count: 'exact' }).eq('organization_id', organizationId), grant)

  if (locationId && covers(grant, locationId)) query = query.eq('location_id', locationId)
  const completedInspections = completedOnly && kind === 'inspections'
  const dated = completedInspections ? 'completed_at' : EXPORT_KINDS[kind].dated

  if (range && dated) query = query.gte(dated, range.start).lt(dated, range.end)
  if (kind === 'inspections') query = completedInspections ? query.eq('status', 'completed') : query.neq('status', 'discarded')
  if (kind === 'schedule' || kind === 'pest_devices') query = query.is('archived_at', null)
  const order = completedInspections ? { column: 'completed_at', ascending: false } : ORDER[kind]
  const { data, count } = await query.order(order.column, { ascending: order.ascending, nullsFirst: false }).limit(limit)
  const rows = (data || []) as any[]
  const total = Number(count ?? rows.length)

  const [locations, areas, findings] = await Promise.all([
    locationNames(organizationId),
    lookup('forge_sanitation_areas', 'name', organizationId, rows.map(row => row.area_id)),
    lookup('forge_sanitation_findings', 'finding_number', organizationId, rows.map(row => row.finding_id))
  ])

  const place = (row: any) => [locations.get(row.location_id) || '', row.area_id ? areas.get(row.area_id) || '' : '']
  const finding = (row: any) => (row.finding_id ? findings.get(row.finding_id) || '' : '')

  const usersOf = (...columns: string[]) => userNameMap(rows.flatMap(row => columns.map(column => row[column])))

  switch (kind) {
    case 'inspections': {
      const users = await usersOf('inspector_user_id')

      return {
        kind,
        title,
        total,
        header: ['Number', 'Title', 'Checklist', 'Location', 'Area', 'Pre-operational', 'Status', 'Result', 'Score %', 'Most severe', 'Failed items', 'Inspector', 'Started', 'Completed'],
        rows: rows.map(row => [
          row.inspection_number,
          row.title,
          `${row.template_name} (v${row.template_version})`,
          ...place(row),
          yesNo(row.is_preop),
          row.status === 'in_progress' ? 'In progress' : row.status === 'completed' ? 'Completed' : row.status,
          label(COMPLIANCE_LABELS, row.compliance_status),
          row.score_percent ?? '',
          label(SEVERITY_LABELS, row.severity_max),
          row.failed_count ?? 0,
          users.get(row.inspector_user_id) || '',
          at(row.started_at),
          at(row.completed_at)
        ])
      }
    }

    case 'findings': {
      const users = await usersOf('reported_by', 'closed_by')

      return {
        kind,
        title,
        total,
        header: ['Number', 'Title', 'Category', 'Severity', 'Status', 'Location', 'Area', 'Recurring', 'Times in 90 days', 'Stop work', 'Product hold', 'Corrective action', 'Regulations', 'Raised by', 'Raised', 'Closed', 'How it was corrected'],
        rows: rows.map(row => [
          row.finding_number,
          row.title,
          label({}, row.category),
          label(SEVERITY_LABELS, row.severity),
          label(FINDING_STATUS_LABELS, row.status),
          ...place(row),
          yesNo(row.is_recurring),
          row.recurrence_count ?? 0,
          yesNo(row.stop_work),
          yesNo(row.product_hold),
          yesNo(row.capa_id),
          (row.regulation_refs || []).join('; '),
          users.get(row.reported_by) || '',
          at(row.created_at),
          at(row.closed_at),
          row.close_note || ''
        ])
      }
    }

    case 'dust': {
      const users = await usersOf('measured_by')

      return {
        kind,
        title,
        total,
        header: ['Number', 'Location', 'Area', 'Surface', 'Measurement point', 'Depth', 'Unit', 'Depth (in)', 'Action level (in)', 'Over the action level', 'Priority area', 'Method', 'Measured by', 'Measured', 'Comments'],
        rows: rows.map(row => [
          row.measurement_number,
          ...place(row),
          row.surface || '',
          row.measurement_point || '',
          row.depth,
          row.unit,
          row.depth_in,
          row.threshold_in,
          yesNo(row.exceeds),
          yesNo(row.is_priority),
          row.method || '',
          users.get(row.measured_by) || '',
          at(row.measured_at),
          row.comments || ''
        ])
      }
    }

    case 'tasks': {
      const people = await namesFor('forge_personnel', organizationId, rows.map(row => row.assigned_personnel_id))

      return {
        kind,
        title,
        total,
        header: ['Number', 'Title', 'Location', 'Area', 'Due', 'Status', 'Assigned to', 'Food contact', 'Needs lockout', 'Needs verification', 'Started', 'Completed', 'Recleans', 'Issues found', 'Cancel reason'],
        rows: rows.map(row => [
          row.task_number,
          row.title,
          ...place(row),
          at(row.due_at),
          label(TASK_STATUS_LABELS, row.status),
          people.get(row.assigned_personnel_id) || '',
          yesNo(row.food_contact),
          yesNo(row.requires_loto),
          yesNo(row.verification_required),
          at(row.started_at),
          at(row.completed_at),
          row.reclean_count ?? 0,
          row.issues_found || '',
          row.cancel_reason || ''
        ])
      }
    }

    case 'schedule': {
      const people = await namesFor('forge_personnel', organizationId, rows.map(row => row.assigned_personnel_id))

      return {
        kind,
        title,
        total,
        header: ['Title', 'Location', 'Area', 'Frequency', 'Cleaning method', 'Assigned to', 'Minutes', 'Needs shutdown', 'Needs lockout', 'Confined space', 'Food contact', 'Allergen concern', 'Dust hazard', 'Needs verification', 'Next due', 'Last completed', 'Status', 'Revision'],
        rows: rows.map(row => [
          row.title,
          ...place(row),
          label(FREQUENCIES, row.frequency),
          row.cleaning_method || '',
          people.get(row.assigned_personnel_id) || '',
          row.estimated_minutes ?? '',
          yesNo(row.requires_shutdown),
          yesNo(row.requires_loto),
          yesNo(row.confined_space),
          yesNo(row.food_contact),
          yesNo(row.allergen_concern),
          yesNo(row.dust_hazard),
          yesNo(row.verification_required),
          at(row.next_due_at),
          at(row.last_completed_at),
          label({}, row.status),
          row.revision ?? ''
        ])
      }
    }

    case 'spills': {
      const users = await usersOf('reported_by')

      return {
        kind,
        title,
        total,
        header: ['Number', 'Location', 'Area', 'Exact location', 'Product', 'About how much', 'Cause', 'Hazards', 'Effect on production', 'Status', 'Reported by', 'Reported', 'Cleaned', 'Verified', 'Closed', 'Finding'],
        rows: rows.map(row => [
          row.spill_number,
          ...place(row),
          row.exact_location || '',
          row.product || '',
          row.estimated_quantity || '',
          row.cause || '',
          SPILL_HAZARDS.filter(hazard => row[hazard.key])
            .map(hazard => hazard.label)
            .join('; '),
          row.production_impact || '',
          label(SPILL_STATUS_LABELS, row.status),
          users.get(row.reported_by) || '',
          at(row.reported_at),
          at(row.cleaned_at),
          at(row.verified_at),
          at(row.closed_at),
          finding(row)
        ])
      }
    }

    case 'concerns': {
      const users = await usersOf('reported_by', 'resolved_by')

      return {
        kind,
        title,
        total,
        header: ['Number', 'Kind', 'Location', 'Area', 'Description', 'Status', 'Reported by', 'Reported', 'Dealt with by', 'Dealt with', 'Note', 'Finding'],
        rows: rows.map(row => [
          row.concern_number,
          label(CONCERN_TYPES, row.concern_type),
          ...place(row),
          row.description || '',
          label(CONCERN_STATUS_LABELS, row.status),
          users.get(row.reported_by) || '',
          at(row.reported_at),
          users.get(row.resolved_by) || '',
          at(row.resolved_at),
          row.resolution_note || '',
          finding(row)
        ])
      }
    }

    case 'pest_checks': {
      const [users, devices] = await Promise.all([
        usersOf('recorded_by'),
        lookup('forge_sanitation_pest_devices', 'device_number', organizationId, rows.map(row => row.device_id))
      ])

      return {
        kind,
        title,
        total,
        header: ['Device', 'Location', 'Area', 'Activity', 'Pest', 'Species', 'Number seen', 'Droppings', 'Nesting', 'Entry point', 'Product exposure', 'Service done', 'Recorded by', 'Observed', 'Finding'],
        rows: rows.map(row => [
          row.device_id ? devices.get(row.device_id) || '' : '',
          ...place(row),
          label(ACTIVITY_LEVELS, row.activity_level),
          label(TARGET_PESTS, row.pest_category),
          row.species || '',
          row.number_observed ?? '',
          yesNo(row.droppings),
          yesNo(row.nesting),
          row.entry_point || '',
          yesNo(row.product_exposure),
          row.service_performed || '',
          users.get(row.recorded_by) || '',
          at(row.observed_at),
          finding(row)
        ])
      }
    }

    case 'pest_devices':
      return {
        kind,
        title,
        total,
        header: ['Number', 'Type', 'Target pest', 'Location', 'Area', 'Placement', 'Vendor', 'Checked', 'Last checked', 'Next check', 'Status'],
        rows: rows.map(row => [
          row.device_number,
          label(DEVICE_TYPES, row.device_type),
          label(TARGET_PESTS, row.target_pest),
          ...place(row),
          row.placement || '',
          row.vendor || '',
          label(PEST_FREQUENCIES, row.service_frequency),
          at(row.last_checked_at),
          at(row.next_check_at),
          label({}, row.status)
        ])
      }

    case 'samples': {
      const users = await usersOf('collected_by', 'result_by')

      return {
        kind,
        title,
        total,
        header: ['Number', 'Type', 'Test', 'Sample point', 'Location', 'Area', 'Laboratory', 'Lot or batch', 'Collected by', 'Collected', 'Status', 'Result', 'Units', 'Detection limit', 'Result entered', 'Finding'],
        rows: rows.map(row => [
          row.sample_number,
          label(SAMPLE_TYPES, row.sample_type),
          row.test_name || '',
          row.sample_point || '',
          ...place(row),
          row.laboratory || '',
          row.lot_batch || '',
          users.get(row.collected_by) || '',
          at(row.collected_at),
          label(SAMPLE_STATUS_LABELS, row.status),
          row.result || '',
          row.result_units || '',
          row.detection_limit || '',
          at(row.result_at),
          finding(row)
        ])
      }
    }

    case 'air': {
      const users = await usersOf('requested_by', 'decided_by')

      return {
        kind,
        title,
        total,
        header: ['Number', 'Location', 'Area', 'Where', 'Reason', 'Planned', 'Status', 'Requested by', 'Decided by', 'Decided', 'Decision note', 'Completed', 'Verified'],
        rows: rows.map(row => [
          row.request_number,
          ...place(row),
          row.area_description || '',
          row.reason || '',
          at(row.planned_at),
          label(AIR_STATUS_LABELS, row.status),
          users.get(row.requested_by) || '',
          users.get(row.decided_by) || '',
          at(row.decided_at),
          row.decision_note || '',
          at(row.completed_at),
          at(row.verified_at)
        ])
      }
    }
  }
}

/** The company's people who have an email address on their personnel record, for emailing an inspection PDF (names and locations only). */
export const emailRecipients = async (organizationId: string) => {
  const [{ data }, locations] = await Promise.all([
    db()
      .from('forge_personnel')
      .select('id, first_name, last_name, preferred_name, location_id, email, work_email')
      .eq('organization_id', organizationId)
      .is('archived_at', null)
      .or('email.not.is.null,work_email.not.is.null')
      .order('last_name')
      .limit(5000),
    locationNames(organizationId)
  ])

  return ((data || []) as any[])
    .filter(row => personnelSendEmail(row))
    .map(row => ({
      id: row.id as string,
      name: `${row.preferred_name || row.first_name || ''} ${row.last_name || ''}`.trim() || 'Unnamed',
      location: row.location_id ? locations.get(row.location_id) || '' : ''
    }))
}
