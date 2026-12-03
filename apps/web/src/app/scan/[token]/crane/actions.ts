'use server'

import { revalidatePath } from 'next/cache'

import { loadScanCraneContext, viewerMayInspectCrane } from './context'
import type { InspectionSubmission } from '@/app/(back)/cranes/actions'
import { craneRpc, loadInspectionItems } from '@/lib/forgeCraneAccess'
import { answersProblem, applicableItems } from '@/lib/forgeCraneRules'
import { recordScanEvent } from '@/lib/forgeScanContext'

type ScanInspectionResult = { error?: string; id?: string; result?: string; message?: string; outOfService?: boolean }

const text = (value: unknown, max: number) => {
  const trimmed = typeof value === 'string' ? value.trim() : ''

  return trimmed ? trimmed.slice(0, max) : null
}

/**
 * Port slice 20 follow-up: record a shift (frequent) crane inspection from the crane's QR. Only the token and the
 * typed answers come from the browser; the QR, the crane (still in service) and the viewer are resolved again here,
 * and the inspector is always the viewer.
 */
export const submitScanCraneInspectionAction = async (token: string, input: InspectionSubmission): Promise<ScanInspectionResult> => {
  const loaded = await loadScanCraneContext(token)

  if (loaded.kind === 'unavailable') return { error: 'This QR code is no longer active.' }
  if (loaded.kind === 'not_crane') return { error: 'This QR code is not for a crane.' }

  if (loaded.kind === 'blocked') {
    await recordScanEvent({
      qr: loaded.qr,
      action: 'inspection_complete',
      viewer: loaded.viewer,
      result: 'denied',
      recordType: 'crane_inspection',
      metadata: { kind: 'crane_frequent', reason: 'not_in_service' }
    })

    return { error: loaded.retired ? 'This crane is retired.' : 'This crane is out of service. Do not use it until it is returned to service.' }
  }

  const { qr, viewer, crane } = loaded

  if (viewer.kind === 'anonymous') return { error: 'Enter your employee number on the scan page first.' }
  if (!(await viewerMayInspectCrane(qr, viewer, crane))) return { error: 'You do not have permission to inspect this crane.' }
  if (!viewer.personnelId) return { error: 'Your login is not linked to a personnel record, so you cannot do a shift inspection.' }

  const items = applicableItems(await loadInspectionItems(qr.organizationId), 'frequent', crane.crane_type)

  const answers = (Array.isArray(input?.answers) ? input.answers : []).map(answer => ({
    item_id: String(answer?.item_id || ''),
    answer: answer?.answer || null,
    note: text(answer?.note, 1001)
  }))

  const problem = answersProblem(items, answers)

  if (problem) return { error: problem }
  if (typeof input?.notes === 'string' && input.notes.length > 4000) return { error: 'Notes must be 4,000 characters or fewer.' }

  const result = await craneRpc<{ inspection_id: string; result: string; out_of_service: boolean; defects: number }>('forge_crane_record_inspection', {
    p_organization_id: qr.organizationId,
    p_crane_id: crane.id,
    p_kind: 'frequent',
    p_actor_user_id: viewer.kind === 'user' ? viewer.userId : null,
    p_inspector_personnel_id: viewer.personnelId,
    p_inspector_name: null,
    p_inspected_on: null,
    p_answers: answers,
    p_notes: text(input?.notes, 4000),
    p_inspector_company: null,
    p_certificate_number: null,
    p_source: 'qr_scan',
    p_qr_code_id: qr.id
  })

  const outcome = result.data

  await recordScanEvent({
    qr,
    action: 'inspection_complete',
    viewer,
    result: outcome ? 'ok' : 'failed',
    recordType: 'crane_inspection',
    recordId: outcome?.inspection_id || null,
    metadata: outcome ? { kind: 'crane_frequent', result: outcome.result, defects: outcome.defects, out_of_service: outcome.out_of_service } : { kind: 'crane_frequent' }
  })

  if (result.error || !outcome) return { error: result.error || 'Unable to record the inspection.' }

  revalidatePath('/cranes')
  revalidatePath('/cranes/' + crane.id)
  revalidatePath('/assets/' + crane.asset_id)

  return {
    id: outcome.inspection_id,
    result: outcome.result,
    outOfService: outcome.out_of_service,
    message: outcome.result === 'pass' ? 'Inspection passed.' : outcome.out_of_service ? 'Inspection failed. The crane is out of service.' : 'Inspection recorded with defects.'
  }
}
