'use server'

import { randomUUID } from 'node:crypto'

import { revalidatePath } from 'next/cache'

import { createInspection, createInspectionFinding, saveInspectionItem, submitInspection } from '@/app/(back)/inspections/actions'
import { createEvidenceMetadata } from '@/lib/forgeEvidence'
import { fieldSession } from '@/lib/forgeField'
import { loadFieldInspection } from '@/lib/forgeFieldInspections'
import { fieldInspectionPath } from '@/lib/forgeFieldRules'
import { getEffectiveLookup } from '@/lib/forgeLookups'
import { findingItems, normalizeScanAnswer, scanFindingTitle, validateScanAnswers, type ScanAnswer } from '@/lib/forgeScanInspectionRules'
import { storage } from '@/lib/platform/storage'

/**
 * Field slice F3: the inspection runner's server actions. Each one goes through the desktop inspection actions
 * (createInspection, saveInspectionItem, createInspectionFinding, submitInspection), so permissions, scope, audit,
 * activity and the CAPA per finding are the same as on the desktop record.
 */

const session = async () => {
  const current = await fieldSession()

  return current?.allowed ? current : null
}

/** Start an inspection from a template, today, at the chosen location. */
export const startFieldInspection = async ({ templateId, locationId }: { templateId: string; locationId: string }) => {
  const current = await session()

  if (!current) return { error: 'You must be signed in to the Field app.' }
  if (!current.locations.some(location => location.id === locationId)) return { error: 'Choose a location.' }

  const created = await createInspection({ template_id: templateId, inspection_date: current.todayIso, location_id: locationId, division_id: '', inspector_personnel_id: '', result: '', notes: '' })

  if ('error' in created && created.error) return { error: created.error }

  return { id: (created as { id: string }).id }
}

export const saveFieldInspectionAnswer = async ({ inspectionId, itemId, value, notes }: { inspectionId: string; itemId: string; value: string; notes: string }) => {
  const result = await saveInspectionItem({ inspectionId, itemId, responseValue: String(value || ''), notes: String(notes || '').slice(0, 2000) })

  return 'error' in result && result.error ? { error: result.error } : { ok: true as const }
}

const SIGNATURE = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/

/** Store the inspector's signature (a PNG from the pad) as signature evidence on the inspection. */
const saveSignature = async (organizationId: string, inspectionId: string, userId: string, dataUrl: string) => {
  const match = SIGNATURE.exec(dataUrl || '')

  if (!match) return 'Sign before completing.'

  const bytes = Buffer.from(match[1], 'base64')

  if (bytes.byteLength < 100 || bytes.byteLength > 1_000_000) return 'Sign again: the signature could not be read.'

  const storagePath = `${organizationId}/inspection/${inspectionId}/${randomUUID()}`
  const upload = await storage().upload('forge-evidence', storagePath, bytes, 'image/png')

  if (upload.error) return 'Unable to save the signature. Try again.'

  const created = await createEvidenceMetadata({
    organizationId,
    resourceType: 'inspection',
    resourceId: inspectionId,
    fileName: 'inspector-signature.png',
    storagePath,
    contentType: 'image/png',
    sizeBytes: bytes.byteLength,
    uploadedBy: userId,
    evidenceType: 'signature',
    description: 'Inspector signature (Field app)'
  })

  if (created.error) {
    await storage().remove('forge-evidence', [storagePath])

    return 'Unable to save the signature. Try again.'
  }

  return null
}

export type CompleteFieldInspectionResult = { ok: true; message: string } | { error: string; itemErrors?: Record<string, string> }

/**
 * Complete: every answer checked (required answered, a note on each answer that raises a finding), the signature
 * stored, a finding per such answer (critical when flagged), then submitted, which opens a CAPA per finding.
 */
export const completeFieldInspection = async ({
  inspectionId,
  answers,
  critical,
  signature
}: {
  inspectionId: string
  answers: Record<string, ScanAnswer>
  critical: string[]
  signature: string | null
}): Promise<CompleteFieldInspectionResult> => {
  const current = await session()

  if (!current) return { error: 'You must be signed in to the Field app.' }

  const loaded = await loadFieldInspection(current, inspectionId)

  if (!loaded) return { error: 'Inspection not found.' }
  if (!loaded.canComplete) return { error: 'You cannot complete this inspection.' }

  const merged: Record<string, ScanAnswer> = {}

  for (const item of loaded.items) {
    const sent = answers?.[item.id]

    merged[item.id] = sent
      ? { value: typeof sent.value === 'string' ? sent.value : null, notes: typeof sent.notes === 'string' ? sent.notes : null }
      : { value: item.response_value, notes: item.notes }
  }

  const itemErrors = validateScanAnswers(loaded.items, merged)

  if (Object.keys(itemErrors).length) return { error: `${Object.keys(itemErrors).length} item(s) need attention before you can finish.`, itemErrors }

  // Save what changed since the last autosave.
  for (const item of loaded.items) {
    const normalized = normalizeScanAnswer(item.response_type, merged[item.id].value)
    const value = 'value' in normalized ? normalized.value || '' : ''
    const notes = (merged[item.id].notes || '').trim()

    if (value === (item.response_value || '') && notes === (item.notes || '')) continue

    const saved = await saveInspectionItem({ inspectionId, itemId: item.id, responseValue: value, notes })

    if ('error' in saved && saved.error) return { error: saved.error }
  }

  const needsSignature = !loaded.signed && current.view.permissions.has('records.evidence.upload')

  if (needsSignature) {
    const signatureError = await saveSignature(current.organizationId, inspectionId, current.userId, String(signature || ''))

    if (signatureError) return { error: signatureError, itemErrors: {} }
  }

  const raised = new Set(loaded.findings.map((finding: any) => finding.inspection_item_id).filter(Boolean))
  const severities = (await getEffectiveLookup({ organizationId: current.organizationId, lookupKey: 'inspections.finding_severity' })).options.map(option => option.key)
  const usual = severities.includes('moderate') ? 'moderate' : severities[0] || 'moderate'
  const flagged = new Set(Array.isArray(critical) ? critical : [])

  for (const item of findingItems(loaded.items, merged)) {
    if (raised.has(item.id)) continue

    const answer = String(merged[item.id].value || '').toUpperCase()
    const note = (merged[item.id].notes || '').trim()

    const created = await createInspectionFinding({
      inspectionId,
      itemId: item.id,
      title: scanFindingTitle(item.prompt),
      description: [note, `Answer: ${answer}.`, 'Reported in the Field app.'].filter(Boolean).join('\n\n'),
      severity: flagged.has(item.id) && severities.includes('critical') ? 'critical' : usual
    })

    if ('error' in created && created.error) return { error: created.error }
  }

  const submitted = await submitInspection(inspectionId)

  if ('error' in submitted && submitted.error) return { error: submitted.error }

  revalidatePath(fieldInspectionPath(inspectionId))
  revalidatePath('/field/inspections')

  return { ok: true, message: (submitted as { message: string }).message }
}
