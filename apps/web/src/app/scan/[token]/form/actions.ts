'use server'

import { submitScanForm, type KioskSubmitResult } from '@/lib/forgeFormKiosk'
import { endScanEmployeeSession, recordScanEvent } from '@/lib/forgeScanContext'

import { loadScanFormContext } from './context'

/**
 * Submits the form of a QR sticker (1.0 industrial-public-qr.service.ts submitLinkedForm). Only the token and the
 * answers come from the browser: the form, and whose it is, are read again from the sticker.
 */
export const submitScanFormAction = async (token: string, answers: Record<string, unknown>): Promise<KioskSubmitResult> => {
  const context = await loadScanFormContext(token)

  if (!context) return { ok: false, error: 'This form is no longer available on this QR code.' }

  const { qr, viewer, personnelId, form } = context

  if (!personnelId) return { ok: false, error: 'Enter your employee number on the scan page first.' }

  const result = await submitScanForm({ organizationId: qr.organizationId, qrCodeId: qr.id, personnelId, templateId: form.template.id, answers })

  // Answers to fix are not a failed scan: the employee is still filling the form in.
  if (!result.ok && result.fieldErrors?.length) return result

  await recordScanEvent({
    qr,
    action: 'form_submit',
    viewer,
    result: result.ok ? 'ok' : 'failed',
    recordType: 'form_submission',
    recordId: result.ok ? result.id : null,
    metadata: { form_template_id: form.template.id }
  })

  // As in 1.0, a sticker that opens its form directly asks each person for their number: the next may be someone else.
  if (result.ok && viewer.kind === 'employee' && qr.config.formOnly) await endScanEmployeeSession(qr)

  return result
}
