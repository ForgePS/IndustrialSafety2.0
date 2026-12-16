'use server'

import { createHash } from 'node:crypto'

import { revalidatePath } from 'next/cache'
import { createServiceRoleClient } from '@repo/supabase/server'

import { writeForgeAudit } from '@/lib/forgeAudit'
import { incidentWithinScope } from '@/lib/forgeIncidents'
import {
  medicalRefusalEmailContent,
  medicalRefusalFileName,
  medicalRefusalRecipientsError,
  parseMedicalRefusalRecipients
} from '@/lib/forgeMedicalRefusalEmailRules'
import { loadCompanyLogo } from '@/lib/forgeCompanyLogo'
import { renderMedicalRefusalPdf } from '@/lib/forgeMedicalRefusalPdf'
import { medicalRefusalHasContent, parseMedicalRefusal } from '@/lib/forgeMedicalRefusalRules'
import { getEmailAdapter } from '@/lib/forgeNotifications'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

type Result = { error?: string; message?: string }

const escapeHtml = (value: string) =>
  value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')

/**
 * Emails the incident's completed medical refusal acknowledgment, as a PDF attachment, to the addresses typed in.
 * Anyone who may view the incident may send it (the same check as the incident and print pages). Each recipient gets
 * their own message; every attempt, sent or not, is recorded in the incident's activity and the audit log.
 */
export const emailMedicalRefusal = async ({ incidentId, to, note }: { incidentId: string; to: string; note: string }): Promise<Result> => {
  const context = await requireTenantPermission('incidents.view')
  const organizationId = context.activeOrganization.id
  const db = createServiceRoleClient() as any

  const { data: incident } = await db
    .from('forge_incidents')
    .select('*, locations(name, code), divisions(name, code)')
    .eq('organization_id', organizationId)
    .eq('id', String(incidentId || ''))
    .maybeSingle()

  // Outside the viewer's scope the incident is reported as missing, as the incident page does.
  if (!incident || !(await incidentWithinScope({ organizationId, userId: context.user.id, scope: context.permission.scope, incident }))) {
    return { error: 'Incident not found.' }
  }

  const refusal = parseMedicalRefusal(incident.medical_refusal)

  if (!medicalRefusalHasContent(refusal)) return { error: 'This incident has no medical refusal acknowledgment to send.' }

  const recipients = parseMedicalRefusalRecipients(to)
  const recipientsError = medicalRefusalRecipientsError(recipients)

  if (recipientsError) return { error: recipientsError }

  const { subject, text, note: cleanNote } = medicalRefusalEmailContent({
    organizationName: context.activeOrganization.name,
    incidentNumber: incident.incident_number,
    senderName: context.user.email || '',
    note
  })

  const record = async (activityType: string, message: string, metadata: Record<string, unknown>) => {
    await db.from('forge_incident_activity').insert({
      organization_id: organizationId,
      incident_id: incident.id,
      activity_type: activityType,
      message,
      actor_user_id: context.user.id,
      metadata
    })
  }

  const adapter = getEmailAdapter()

  if (!adapter) {
    await record('medical_refusal_email_failed', `Medical refusal acknowledgment not emailed to ${recipients.valid.join(', ')}: no email provider is configured.`, {
      recipients: recipients.valid,
      reason: 'no_email_provider'
    })
    revalidatePath(`/incidents/${incident.id}`)

    return { error: 'Email is not set up for Forge yet. Print the form or save it as a PDF and send it another way.' }
  }

  const pdf = await renderMedicalRefusalPdf({
    organizationName: context.activeOrganization.name,
    incidentNumber: incident.incident_number,
    summary: incident.summary || '',
    occurred: new Date(incident.occurred_at).toLocaleString('en-US'),
    location: [incident.locations?.name, incident.divisions?.name].filter(Boolean).join(' · '),
    refusal,
    generatedOn: new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' }),
    logo: await loadCompanyLogo(organizationId)
  })

  const fileName = medicalRefusalFileName(incident.incident_number)
  const sha256 = createHash('sha256').update(pdf).digest('hex')
  const html = text.split('\n\n').map(part => `<p style="white-space:pre-wrap">${escapeHtml(part)}</p>`).join('')
  const results: Array<{ to: string; ok: boolean; id?: string | null; error?: string }> = []

  for (const address of recipients.valid) {
    const sent = await adapter.send({ to: address, subject, text, html, attachments: [{ filename: fileName, content: pdf, contentType: 'application/pdf' }] })

    results.push(sent.ok ? { to: address, ok: true, id: sent.providerMessageId } : { to: address, ok: false, error: sent.error })
  }

  const delivered = results.filter(item => item.ok).map(item => item.to)
  const failed = results.filter(item => !item.ok).map(item => item.to)

  await record(
    delivered.length ? 'medical_refusal_emailed' : 'medical_refusal_email_failed',
    [delivered.length ? `Medical refusal acknowledgment emailed to ${delivered.join(', ')}.` : '', failed.length ? `Could not be sent to ${failed.join(', ')}.` : '']
      .filter(Boolean)
      .join(' '),
    { recipients: results, provider: adapter.name, attachment: { file_name: fileName, size: pdf.byteLength, sha256 }, note_length: cleanNote.length }
  )
  await writeForgeAudit({
    actorUserId: context.user.id,
    organizationId,
    action: 'incidents.medical_refusal_emailed',
    entityType: 'incident',
    entityId: incident.id,
    afterValue: { sent: delivered.length, failed: failed.length, recipients: results.map(item => item.to), sha256 }
  })
  revalidatePath(`/incidents/${incident.id}`)

  if (!delivered.length) return { error: 'The email could not be sent. Try again later.' }
  if (failed.length) return { message: `Sent to ${delivered.length} of ${results.length} addresses. See the incident activity for details.` }

  return { message: `Emailed to ${delivered.join(', ')}.` }
}
