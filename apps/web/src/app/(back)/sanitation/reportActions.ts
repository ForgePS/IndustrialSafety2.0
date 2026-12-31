'use server'

import { createHash } from 'node:crypto'

import { revalidatePath } from 'next/cache'
import { createServiceRoleClient } from '@repo/supabase/server'

import { inChunks } from '@/lib/forgeFetchAll'
import { writeForgeAudit } from '@/lib/forgeAudit'
import { getEmailAdapter } from '@/lib/forgeNotifications'
import { personnelSendEmail } from '@/lib/forgePersonnelEmail'
import { loadInspection, rightsAt, sanitationRpc } from '@/lib/forgeSanitation'
import { inspectionPdf } from '@/lib/forgeSanitationInspectionPdf'
import { inspectionEmailContent, MAX_PDF_BYTES, pickRecipients, resolveRecipients } from '@/lib/forgeSanitationReportRules'
import { isUuid } from '@/lib/forgeSanitationRules'
import { sanitationSession } from '@/lib/forgeSanitationServer'

/**
 * Port slice 30d: emailing a completed inspection's PDF (1.0's inspections/:id/email-pdf). Anyone who can see
 * Sanitation at the inspection's location may send it, as in 1.0, to up to 25 of the company's people, each to the
 * email address on their personnel record; each gets their own message. Every attempt, sent or not, is recorded on
 * the inspection's activity and in the audit log.
 */

type Result = { error?: string; message?: string }

const db = () => createServiceRoleClient() as any

const personName = (row: any) => `${row.preferred_name || row.first_name || ''} ${row.last_name || ''}`.trim() || 'Unnamed'

export const emailInspectionPdf = async ({ inspectionId, personIds, note }: { inspectionId: string; personIds: string[]; note?: string }): Promise<Result> => {
  const who = await sanitationSession()
  const inspection = who && isUuid(inspectionId) ? await loadInspection(who.organizationId, inspectionId) : null

  if (!who || !inspection || !rightsAt(who.rights, inspection.location_id).view) return { error: 'Inspection not found.' }
  if (inspection.status !== 'completed') return { error: 'Only a completed inspection can be emailed.' }

  const picked = pickRecipients(personIds)

  if (picked.error) return { error: picked.error }
  const people: { id: string; name: string; email: string | null }[] = []

  for (const chunk of inChunks(picked.ids)) {
    const { data } = await db()
      .from('forge_personnel')
      .select('id, first_name, last_name, preferred_name, email, work_email')
      .eq('organization_id', who.organizationId)
      .is('archived_at', null)
      .in('id', chunk)

    for (const row of (data || []) as any[]) people.push({ id: row.id, name: personName(row), email: personnelSendEmail(row) })
  }

  const { send, skipped } = resolveRecipients(picked.ids, people)

  if (!send.length) return { error: 'None of the people chosen have an email address on file.' }

  const record = (sent: string[], failed: string[], metadata: Record<string, unknown>) =>
    sanitationRpc('forge_sanitation_inspection_emailed', {
      p_organization_id: who.organizationId,
      p_actor_user_id: who.userId,
      p_inspection_id: inspection.id,
      p_sent: sent,
      p_failed: failed,
      p_metadata: metadata
    })

  const adapter = getEmailAdapter()

  if (!adapter) {
    await record([], send.map(person => person.name), { reason: 'no_email_provider' })
    revalidatePath(`/sanitation/inspections/${inspection.id}`)

    return { error: 'Email is not set up for Forge yet. Download the PDF and send it another way.' }
  }

  const { pdf, fileName, place, compliance } = await inspectionPdf({ organizationId: who.organizationId, organizationName: who.organizationName, inspection })

  if (pdf.byteLength > MAX_PDF_BYTES) return { error: 'The PDF is too large to email. Download it and share it another way.' }

  const content = inspectionEmailContent({
    companyName: who.organizationName,
    senderName: who.userName,
    inspectionNumber: inspection.inspection_number,
    title: inspection.title,
    place,
    compliance,
    score: inspection.score_percent,
    fileName,
    note
  })

  const sha256 = createHash('sha256').update(pdf).digest('hex')
  const results: { id: string; name: string; email: string; ok: boolean; error?: string; providerId?: string | null }[] = []

  for (const person of send) {
    const sent = await adapter.send({
      to: person.email,
      subject: content.subject,
      text: content.text,
      html: content.html,
      attachments: [{ filename: fileName, content: pdf, contentType: 'application/pdf' }]
    })

    results.push(sent.ok ? { ...person, ok: true, providerId: sent.providerMessageId } : { ...person, ok: false, error: sent.error })
  }

  const delivered = results.filter(item => item.ok)
  const failed = results.filter(item => !item.ok)

  await record(
    delivered.map(item => item.name),
    failed.map(item => item.name),
    {
      recipients: results.map(item => ({ personnel_id: item.id, email: item.email, ok: item.ok, ...(item.error ? { error: item.error } : {}) })),
      skipped,
      provider: adapter.name,
      attachment: { file_name: fileName, size: pdf.byteLength, sha256 },
      note_length: content.note.length
    }
  )
  await writeForgeAudit({
    actorUserId: who.userId,
    organizationId: who.organizationId,
    action: 'sanitation.inspection_emailed',
    entityType: 'forge_sanitation_inspection',
    entityId: inspection.id,
    afterValue: { sent: delivered.length, failed: failed.length, skipped: skipped.length, personnel_ids: results.map(item => item.id), sha256 }
  })
  revalidatePath(`/sanitation/inspections/${inspection.id}`)

  const skippedNote = skipped.length ? ` ${skipped.length} without an email address ${skipped.length === 1 ? 'was' : 'were'} skipped.` : ''

  if (!delivered.length) return { error: 'The email could not be sent. Try again later.' }
  if (failed.length) return { message: `Sent to ${delivered.length} of ${results.length}. See the activity for details.${skippedNote}` }

  return { message: `Emailed to ${delivered.map(item => item.name).join(', ')}.${skippedNote}` }
}
