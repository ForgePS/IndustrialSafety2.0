'use server'

import { revalidatePath } from 'next/cache'

import { isUuid } from '@/lib/forgeEmergencyRules'
import { msgSession } from '@/lib/forgeMessagingAccess'
import { cleanConsent, SMS_CONSENTS } from '@/lib/forgeMessagingRules'
import { consentPeople, msgAudit, msgRpc } from '@/lib/forgeMessagingServer'

/**
 * Port slice 26: records a signed paper consent, or a revocation, for an employee. Needs messaging.manage. Nobody can
 * record their own this way, and nobody but the person can turn texts back on after a STOP; the database checks both.
 */
export const recordConsent = async (personnelId: string, raw: Record<string, unknown>): Promise<{ error?: string; message?: string }> => {
  const who = await msgSession()

  if (!who?.rights.manage) return { error: "You don't have permission to manage text message consents." }
  const input = cleanConsent(raw && typeof raw === 'object' ? raw : {}, 'admin')

  if ('error' in input) return { error: input.error }

  try {
    const person = isUuid(personnelId) ? (await consentPeople(who.organizationId, [personnelId]))[0] : null

    if (!person) return { error: 'Employee not found.' }
    const signing = input.action === 'authorized'
    const last4 = typeof raw.last4 === 'string' ? raw.last4 : ''

    if (signing && !person.active) return { error: 'This employee is not active, so they cannot get texts.' }
    if (signing && !/^\d{4}$/.test(last4)) return { error: 'Reload the page to see the number on the record, then try again.' }
    if (!signing && person.purposes[input.purpose].action !== 'authorized') return { message: 'These texts are already off.' }
    const wording = SMS_CONSENTS[input.purpose]

    const result = await msgRpc<string>('forge_sms_record_consent', {
      p_organization_id: who.organizationId,
      p_actor_user_id: who.userId,
      p_personnel_id: person.id,
      p_data: {
        purpose: input.purpose,
        action: input.action,
        method: 'admin',
        evidence_note: input.evidenceNote,
        ...(signing ? { consent_text: wording.text, consent_version: wording.version, signature_name: input.signatureName, phone_shown: last4 } : {})
      }
    })

    if (result.error) return { error: result.error }

    await msgAudit(who, signing ? 'sms_consent.authorized' : 'sms_consent.revoked', 'forge_personnel', person.id, {
      consent_id: result.data,
      purpose: input.purpose,
      method: 'admin',
      ...(signing ? { version: wording.version } : {})
    })

    revalidatePath('/messaging/consents')

    return { message: signing ? 'Consent recorded.' : 'Texts stopped.' }
  } catch (failure) {
    console.error('[messaging] recording a consent', (failure as Error).message)

    return { error: 'That did not work. Check the history before trying again.' }
  }
}
