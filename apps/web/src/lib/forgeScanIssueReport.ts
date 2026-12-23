import { db, uploaderIds, type ReportContext } from '@/app/scan/[token]/report/reportContext'
import { createCapaForSource } from '@/lib/forgeCapaCreate'
import { setVehicleServiceStatus } from '@/lib/forgeFleetAccess'
import { recordScanEvent, scanActor, setAssetServiceStatus } from '@/lib/forgeScanContext'
import {
  ISSUE_CAPA_SEVERITY,
  ISSUE_CAPA_SOURCE_TYPE,
  effectiveIssuePriority,
  isUrgentIssue,
  issueCapaDescription,
  issueDueAt,
  shouldMarkOutOfService,
  validateIssueReport
} from '@/lib/forgeScanIssues'
import { notifyScanIssue } from '@/lib/forgeScanNotify'

/**
 * Port slice 10 (moved from app/scan/[token]/report/actions for field slice F7b): what saving an equipment problem does.
 * The caller has resolved the QR code, its target and the reporter, and passes them in. It claims only photo uploads
 * made on this QR by the same reporter, saves forge_qr_issue_reports, opens a Corrective Action (source 'asset'), links
 * it to the asset, tags the asset out of service when asked and allowed, logs the scan and notifies.
 *
 * `reportId` is chosen by a phone in the Field app. A report that arrives again is not filed twice: anything the first
 * request didn't reach is done now, and the reporter gets the same answer.
 */

export type IssueReportResult =
  | { ok: false; error: string; errors?: Record<string, string> }
  | {
      ok: true
      reportId: string
      actionNumber: string | null
      correctiveActionId: string | null
      outOfService: boolean
      outOfServiceError: string | null
    }

const CAPA_VIEW = 'corrective_actions.view'

type EarlierReport = { id: string; marked_out_of_service: boolean; corrective_action_id: string | null }

/** The report an id already names: null when there is none, 'other' when it isn't this person's for this equipment. */
const earlierReport = async ({ qr, target, viewer }: ReportContext, reportId: string): Promise<EarlierReport | 'other' | null> => {
  const { data, error } = await db().from('forge_qr_issue_reports').select('id, organization_id, target_type, target_id, reporter_user_id, marked_out_of_service, corrective_action_id').eq('id', reportId).maybeSingle()

  if (error) throw new Error('Unable to look for the report: ' + error.message)
  if (!data) return null

  const userId = uploaderIds(viewer).userId
  const theirs = data.organization_id === qr.organizationId && data.target_type === target.type && data.target_id === target.id && Boolean(userId) && data.reporter_user_id === userId

  return theirs ? { id: data.id, marked_out_of_service: data.marked_out_of_service, corrective_action_id: data.corrective_action_id } : 'other'
}

const taggedOutBy = async (organizationId: string, reportId: string) => {
  const of = (table: string) => db().from(table).select('id').eq('organization_id', organizationId).eq('related_record_id', reportId).eq('to_status', 'out_of_service').limit(1)
  const rows = await Promise.all([of('forge_asset_status_history'), of('forge_fleet_status_history')])

  return rows.some(({ data }: any) => data?.length)
}

export const fileIssueReport = async (
  context: ReportContext,
  input: Record<string, unknown>,
  { reportId = null, photosToCome = 0 }: { reportId?: string | null; photosToCome?: number } = {}
): Promise<IssueReportResult> => {
  const { qr, target, viewer, canReport, canMarkOutOfService } = context

  if (!canReport) return { ok: false, error: 'You cannot report a problem on this equipment.' }

  const parsed = validateIssueReport(input || {}, { targetName: target.name })

  if (!parsed.ok) return { ok: false, error: 'Check the highlighted fields.', errors: parsed.errors }

  const value = parsed.value
  const supabase = db()
  const uploader = uploaderIds(viewer)
  const anonymous = viewer.kind === 'anonymous'
  const reporterName = anonymous ? value.reporterName : viewer.name

  const markOutOfService = shouldMarkOutOfService({
    targetType: target.type,
    viewerMayMarkOutOfService: canMarkOutOfService,
    requested: value.outOfService,
    immediateHazard: value.immediateHazard
  })

  const prior = reportId ? await earlierReport(context, reportId) : null

  if (prior === 'other') return { ok: false, error: 'This report could not be saved. Start it again.' }

  // Photos: only unused uploads made on this QR by this same reporter.
  let photos: { path: string; name: string; type: string; size: number }[] = []

  if (value.uploadIds.length && !prior) {
    let query = supabase
      .from('forge_qr_issue_uploads')
      .select('id, storage_path, file_name, content_type, size_bytes')
      .eq('organization_id', qr.organizationId)
      .eq('qr_code_id', qr.id)
      .is('report_id', null)
      .in('id', value.uploadIds)

    query = uploader.userId ? query.eq('uploader_user_id', uploader.userId) : query.is('uploader_user_id', null)
    query = uploader.personnelId ? query.eq('uploader_personnel_id', uploader.personnelId) : query.is('uploader_personnel_id', null)

    const { data: uploads } = await query

    if ((uploads || []).length !== value.uploadIds.length) {
      return { ok: false, error: 'A photo could not be attached. Remove it and add it again.', errors: { photos: 'A photo could not be attached.' } }
    }

    const byId = new Map<string, any>((uploads || []).map((row: any) => [row.id, row]))

    photos = value.uploadIds.map(id => {
      const row = byId.get(id)

      return { path: row.storage_path, name: row.file_name, type: row.content_type, size: row.size_bytes }
    })
  }

  const asset =
    target.type === 'asset'
      ? (
          await supabase
            .from('forge_assets')
            .select('id, location_id, division_id, custodian_personnel_id, custodian_user_id')
            .eq('organization_id', qr.organizationId)
            .eq('id', target.id)
            .maybeSingle()
        ).data
      : null

  const vehicle =
    target.type === 'vehicle'
      ? { id: target.id, location_id: target.locationId, division_id: target.divisionId, assigned_driver_personnel_id: target.assignedDriverPersonnelId }
      : null

  const locationId =
    target.type === 'asset' || target.type === 'vehicle' || target.type === 'location' || target.type === 'area' || target.type === 'loto_procedure' || target.type === 'unassigned'
      ? target.locationId
      : null

  const divisionId = target.type === 'asset' || target.type === 'vehicle' || target.type === 'area' || target.type === 'loto_procedure' ? target.divisionId : null
  const noun = vehicle ? 'vehicle' : 'equipment'

  const inserted = prior ? null : await supabase
    .from('forge_qr_issue_reports')
    .insert({
      ...(reportId ? { id: reportId } : {}),
      organization_id: qr.organizationId,
      qr_code_id: qr.id,
      target_type: target.type,
      target_id: target.id,
      asset_id: target.type === 'asset' ? target.id : null,
      vehicle_id: vehicle ? vehicle.id : null,
      area_id: target.type === 'area' ? target.id : null,
      location_id: locationId,
      title: value.title,
      description: value.description,
      priority: value.priority,
      category: value.category,
      immediate_hazard: value.immediateHazard,
      marked_out_of_service: false,
      anonymous,
      reporter_name: reporterName,
      reporter_personnel_id: uploader.personnelId,
      reporter_user_id: uploader.userId,
      photos
    })
    .select('id')
    .single()

  // The same report arrived twice at once.
  const report = prior || inserted?.data || (reportId && inserted?.error?.code === '23505' ? await earlierReport(context, reportId) : null)

  if (report === 'other') return { ok: false, error: 'This report could not be saved. Start it again.' }

  if (!report) {
    await recordScanEvent({ qr, action: 'report_issue', viewer, result: 'failed', metadata: { error: inserted?.error?.message || 'insert failed' } })

    return { ok: false, error: 'Unable to save the report. Try again.' }
  }

  if (value.uploadIds.length && !prior) {
    await supabase.from('forge_qr_issue_uploads').update({ report_id: report.id }).eq('qr_code_id', qr.id).is('report_id', null).in('id', value.uploadIds)
  }

  // Corrective Action
  const priority = effectiveIssuePriority(value.priority, value.immediateHazard)
  const reporterLabel = reporterName ? reporterName + (anonymous ? ' (not identified)' : '') : 'an anonymous scanner'

  const opened = prior?.corrective_action_id
    ? (await supabase.from('forge_corrective_actions').select('id, action_number').eq('organization_id', qr.organizationId).eq('id', prior.corrective_action_id).maybeSingle()).data
    : null

  const capa = opened ? { id: opened.id as string, actionNumber: opened.action_number as string } : await createCapaForSource({
    organizationId: qr.organizationId,
    actorUserId: uploader.userId,
    source: { type: ISSUE_CAPA_SOURCE_TYPE, id: report.id, reference: `${qr.qrNumber} scan issue` },
    values: {
      title: value.title,
      description: issueCapaDescription({
        description: value.description,
        qrNumber: qr.qrNumber,
        targetName: target.name,
        reportId: report.id,
        category: value.category,
        immediateHazard: value.immediateHazard,
        reporter: reporterLabel,
        outOfService: markOutOfService,
        photoCount: photos.length,
        photosToCome,
        noun
      }),
      action_type: 'corrective',
      severity: ISSUE_CAPA_SEVERITY[priority],
      location_id: locationId,
      division_id: divisionId,
      due_at: issueDueAt(priority),
      immediate_containment: markOutOfService ? (vehicle ? 'Vehicle marked out of service from the scan.' : 'Equipment marked out of service from the scan.') : null,
      assigned_personnel_id: asset?.custodian_personnel_id || null
    },
    createdMessage: `Corrective Action opened from a scan of QR ${qr.qrNumber}`
  })

  const capaId = 'error' in capa ? null : capa.id
  const actionNumber = 'error' in capa ? null : capa.actionNumber

  if ('error' in capa) console.error('[scan] issue CAPA', report.id, capa.error)

  if (capaId && !opened) {
    await supabase.from('forge_qr_issue_reports').update({ corrective_action_id: capaId }).eq('id', report.id).eq('organization_id', qr.organizationId)

    if (target.type === 'asset' || vehicle) {
      const { error } = await supabase.from('forge_record_links').insert({
        organization_id: qr.organizationId,
        source_resource_type: 'corrective_action',
        source_resource_id: capaId,
        target_resource_type: vehicle ? 'fleet_vehicle' : 'asset',
        target_resource_id: target.id,
        relationship_type: 'equipment',
        created_by: uploader.userId
      })

      if (error && error.code !== '23505') console.error('[scan] issue CAPA target link', report.id, error.message)
    }
  }

  // Out of service
  let outOfService = false
  let outOfServiceError: string | null = null

  // An earlier request already tagged it out. Someone may have returned it to service since, so it isn't done again.
  const alreadyOut = Boolean(prior && (prior.marked_out_of_service || (await taggedOutBy(qr.organizationId, report.id))))

  if (alreadyOut) {
    outOfService = true
    if (!prior?.marked_out_of_service) await supabase.from('forge_qr_issue_reports').update({ marked_out_of_service: true }).eq('id', report.id).eq('organization_id', qr.organizationId)
  }

  if (markOutOfService && !alreadyOut && vehicle) {
    const actor = scanActor(viewer)

    const changed = await setVehicleServiceStatus({
      organizationId: qr.organizationId,
      vehicleId: vehicle.id,
      status: 'out_of_service',
      reason: value.title,
      source: 'qr_issue',
      relatedRecordType: 'qr_issue_report',
      relatedRecordId: report.id,
      qrCodeId: qr.id,
      actorUserId: actor.userId,
      actorPersonnelId: actor.personnelId,
      actorName: actor.name
    })

    if ('error' in changed) {
      outOfServiceError = 'The report was saved, but the vehicle could not be marked out of service. Tag it out by hand and tell your supervisor.'
      console.error('[scan] issue vehicle out of service', report.id, changed.error)
    } else {
      outOfService = true
      await supabase.from('forge_qr_issue_reports').update({ marked_out_of_service: true }).eq('id', report.id).eq('organization_id', qr.organizationId)

      if (changed.changed) {
        await recordScanEvent({ qr, action: 'out_of_service', viewer, recordType: 'vehicle', recordId: vehicle.id, metadata: { source: 'qr_issue', reason: value.title } })
      }
    }
  }

  if (markOutOfService && !alreadyOut && target.type === 'asset') {
    const changed = await setAssetServiceStatus({
      qr,
      assetId: target.id,
      status: 'out_of_service',
      viewer,
      reason: value.title,
      notes: value.description.slice(0, 1000),
      source: 'qr_issue',
      relatedRecordType: 'qr_issue_report',
      relatedRecordId: report.id
    })

    if ('error' in changed) {
      outOfServiceError = 'The report was saved, but the equipment could not be marked out of service. Tag it out by hand and tell your supervisor.'
      console.error('[scan] issue out of service', report.id, changed.error)
    } else {
      outOfService = true
      await supabase.from('forge_qr_issue_reports').update({ marked_out_of_service: true }).eq('id', report.id).eq('organization_id', qr.organizationId)
    }
  }

  if (!prior) {
    await recordScanEvent({
      qr,
      action: 'report_issue',
      viewer,
      recordType: capaId ? 'corrective_action' : 'qr_issue_report',
      recordId: capaId || report.id,
      metadata: { report_id: report.id, priority: value.priority, immediate_hazard: value.immediateHazard, out_of_service: outOfService, photos: photos.length }
    })
  }

  await notifyScanIssue({
    organizationId: qr.organizationId,
    reportId: report.id,
    correctiveActionId: capaId,
    actionNumber,
    title: value.title,
    targetName: target.name,
    qrNumber: qr.qrNumber,
    priority,
    urgent: isUrgentIssue(value.priority, value.immediateHazard),
    outOfService,
    locationId,
    divisionId,
    custodianUserId: asset?.custodian_user_id || null,
    custodianPersonnelId: asset?.custodian_personnel_id || null,
    actorUserId: uploader.userId,
    vehicle
  })

  return { ok: true, reportId: report.id, actionNumber, correctiveActionId: viewer.kind === 'user' && viewer.permissions.includes(CAPA_VIEW) ? capaId : null, outOfService, outOfServiceError }
}
