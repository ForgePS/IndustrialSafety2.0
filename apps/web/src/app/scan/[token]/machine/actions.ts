'use server'

import { revalidatePath } from 'next/cache'

import { loadScanMachineContext, viewerMayInspectMachine } from './context'
import type { InspectionSubmission } from '@/app/(back)/machines/actions'
import { cleanAnswers } from '@/app/(back)/machines/shared'
import { loadInspectionItems, loadSafeguards, machineRpc } from '@/lib/forgeMachineAccess'
import { answersProblem, applicableItems } from '@/lib/forgeMachineRules'
import { recordScanEvent } from '@/lib/forgeScanContext'

type ScanInspectionResult = { error?: string; id?: string; result?: string; message?: string; outOfService?: boolean }

/**
 * Port slice 21: record a pre-use machine inspection from the machine's QR. Only the token and the typed answers come
 * from the browser; the QR, the machine (still in service) and the viewer are resolved again here, and the inspector
 * is always the viewer.
 */
export const submitScanMachineInspectionAction = async (token: string, input: InspectionSubmission): Promise<ScanInspectionResult> => {
  const loaded = await loadScanMachineContext(token)

  if (loaded.kind === 'unavailable') return { error: 'This QR code is no longer active.' }
  if (loaded.kind === 'not_machine') return { error: 'This QR code is not for a machine.' }

  if (loaded.kind === 'blocked') {
    await recordScanEvent({
      qr: loaded.qr,
      action: 'inspection_complete',
      viewer: loaded.viewer,
      result: 'denied',
      recordType: 'machine_inspection',
      metadata: { kind: 'machine_pre_use', reason: 'not_in_service' }
    })

    return { error: loaded.retired ? 'This machine is retired.' : 'This machine is out of service. Do not use it until it is returned to service.' }
  }

  const { qr, viewer, machine } = loaded

  if (viewer.kind === 'anonymous') return { error: 'Enter your employee number on the scan page first.' }
  if (!(await viewerMayInspectMachine(qr, viewer, machine))) return { error: 'You do not have permission to inspect this machine.' }
  if (!viewer.personnelId) return { error: 'Your login is not linked to a personnel record, so you cannot do a pre-use inspection.' }

  const [items, safeguards] = await Promise.all([loadInspectionItems(qr.organizationId), loadSafeguards(qr.organizationId, [machine.id])])
  const applicable = applicableItems(items, 'pre_use', machine.machine_type)
  const { answers, safeguardAnswers } = cleanAnswers(input)
  const problem = answersProblem(applicable, answers, safeguards, safeguardAnswers)

  if (problem) return { error: problem }
  if (typeof input?.notes === 'string' && input.notes.length > 4000) return { error: 'Notes must be 4,000 characters or fewer.' }
  const notes = typeof input?.notes === 'string' && input.notes.trim() ? input.notes.trim() : null

  const result = await machineRpc<{ inspection_id: string; result: string; out_of_service: boolean; defects: number }>('forge_machine_record_inspection', {
    p_organization_id: qr.organizationId,
    p_machine_id: machine.id,
    p_kind: 'pre_use',
    p_actor_user_id: viewer.kind === 'user' ? viewer.userId : null,
    p_inspector_personnel_id: viewer.personnelId,
    p_inspector_name: null,
    p_inspected_on: null,
    p_answers: answers,
    p_safeguard_answers: safeguardAnswers,
    p_notes: notes,
    p_source: 'qr_scan',
    p_qr_code_id: qr.id
  })

  const outcome = result.data

  await recordScanEvent({
    qr,
    action: 'inspection_complete',
    viewer,
    result: outcome ? 'ok' : 'failed',
    recordType: 'machine_inspection',
    recordId: outcome?.inspection_id || null,
    metadata: outcome ? { kind: 'machine_pre_use', result: outcome.result, defects: outcome.defects, out_of_service: outcome.out_of_service } : { kind: 'machine_pre_use' }
  })

  if (result.error || !outcome) return { error: result.error || 'Unable to record the inspection.' }

  revalidatePath('/machines', 'layout')
  revalidatePath('/assets/' + machine.asset_id)

  return {
    id: outcome.inspection_id,
    result: outcome.result,
    outOfService: outcome.out_of_service,
    message: outcome.result === 'pass' ? 'Inspection passed.' : outcome.out_of_service ? 'Inspection failed. The machine is out of service.' : 'Inspection recorded with defects.'
  }
}

type ScanDefectResult = { error?: string; id?: string; message?: string; outOfService?: boolean }

/**
 * Port slice 21 follow-up: report a machine defect from the machine's QR (forge_machine_report_defect). Only the token
 * and the typed defect come from the browser; the QR, the machine (not retired; it may already be out of service) and
 * the viewer are resolved again here. The reporter is always the viewer. A critical defect, or any defect on a
 * safeguard, takes the machine out of service when the settings say so.
 */
export const submitScanMachineDefectAction = async (
  token: string,
  input: { label?: string; description?: string; critical?: boolean; safeguardId?: string | null }
): Promise<ScanDefectResult> => {
  const loaded = await loadScanMachineContext(token)

  if (loaded.kind === 'unavailable') return { error: 'This QR code is no longer active.' }
  if (loaded.kind === 'not_machine') return { error: 'This QR code is not for a machine.' }
  if (loaded.kind === 'blocked' && loaded.retired) return { error: 'This machine is retired.' }

  const { qr, viewer, machine } = loaded

  if (viewer.kind === 'anonymous') return { error: 'Enter your employee number on the scan page first.' }
  if (!(await viewerMayInspectMachine(qr, viewer, machine))) return { error: 'You do not have permission to report defects on this machine.' }

  const safeguards = await loadSafeguards(qr.organizationId, [machine.id])
  const safeguardId = typeof input?.safeguardId === 'string' && input.safeguardId ? input.safeguardId : null

  if (safeguardId && !safeguards.some(guard => guard.id === safeguardId)) return { error: 'That safeguard is not on this machine. Reload the page.' }
  const label = typeof input?.label === 'string' ? input.label.trim().slice(0, 300) : ''
  const description = typeof input?.description === 'string' ? input.description.trim().slice(0, 4000) : ''

  if (!label && !safeguardId) return { error: 'Say what is wrong (a short title).' }
  if (!description) return { error: 'Describe the defect.' }
  const critical = input?.critical !== false || Boolean(safeguardId)

  const result = await machineRpc<{ defect_id: string; out_of_service: boolean }>('forge_machine_report_defect', {
    p_organization_id: qr.organizationId,
    p_machine_id: machine.id,
    p_actor_user_id: viewer.kind === 'user' ? viewer.userId : null,
    p_reporter_personnel_id: viewer.personnelId || null,
    p_reporter_name: viewer.name,
    p_label: label || null,
    p_description: description,
    p_critical: critical,
    p_safeguard_id: safeguardId,
    p_qr_code_id: qr.id
  })

  const outcome = result.data

  await recordScanEvent({
    qr,
    action: 'report_issue',
    viewer,
    result: outcome ? 'ok' : 'failed',
    recordType: 'machine_defect',
    recordId: outcome?.defect_id || null,
    metadata: outcome ? { kind: 'machine_defect', critical, safeguard_id: safeguardId, out_of_service: outcome.out_of_service } : { kind: 'machine_defect' }
  })

  if (result.error || !outcome) return { error: result.error || 'Unable to report the defect.' }

  revalidatePath('/machines', 'layout')
  revalidatePath('/assets/' + machine.asset_id)

  return {
    id: outcome.defect_id,
    outOfService: outcome.out_of_service,
    message: outcome.out_of_service ? 'Defect reported. The machine is out of service: do not use it.' : 'Defect reported.'
  }
}
