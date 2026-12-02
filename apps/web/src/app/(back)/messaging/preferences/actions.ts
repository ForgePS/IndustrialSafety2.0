'use server'

import { revalidatePath } from 'next/cache'

import { msgSession } from '@/lib/forgeMessagingAccess'
import { cleanConsent, SMS_CONSENTS } from '@/lib/forgeMessagingRules'
import { consentPeople, msgAudit, msgRpc, myConsentRecords } from '@/lib/forgeMessagingServer'

/** Port slice 26: a person's own preferences and text message consents. No permission is needed for either. */

type Result = { error?: string; message?: string }

export const savePreferences = async (raw: { messageEmail?: unknown; announcementEmail?: unknown }): Promise<Result> => {
  const who = await msgSession()

  if (!who) return { error: 'You are not active in this company.' }
  if (typeof raw?.messageEmail !== 'boolean' || typeof raw.announcementEmail !== 'boolean') return { error: 'Reload the page and try again.' }

  const result = await msgRpc('forge_msg_save_preferences', {
    p_organization_id: who.organizationId,
    p_actor_user_id: who.userId,
    p_message_email: raw.messageEmail,
    p_announcement_email: raw.announcementEmail
  })

  if (result.error) return { error: result.error }
  revalidatePath('/messaging/preferences')

  return { message: 'Preferences saved.' }
}

/**
 * Signs or stops one kind of text for the person's own employee record. The wording and version come from here, never
 * the browser. The browser sends back the number it showed, so nobody signs for a number they didn't see.
 */
export const saveMyConsent = async (personnelId: string, raw: Record<string, unknown>): Promise<Result> => {
  const who = await msgSession()

  if (!who) return { error: 'You are not active in this company.' }
  const input = cleanConsent(raw && typeof raw === 'object' ? raw : {}, 'self')

  if ('error' in input) return { error: input.error }

  try {
    const person = (await myConsentRecords(who.organizationId, who.userId)).find(record => record.id === personnelId)

    if (!person) return { error: 'You can only sign for yourself.' }
    const signing = input.action === 'authorized'
    const phoneShown = typeof raw.phoneShown === 'string' ? raw.phoneShown : ''

    if (signing && !person.active) return { error: 'This employee record is not active, so it cannot get texts.' }
    if (signing && !/^\+[1-9]\d{9,14}$/.test(phoneShown)) return { error: 'Reload the page to see the number on your record, then sign again.' }
    if (!signing && person.purposes[input.purpose].action !== 'authorized') return { message: 'These texts are already off.' }
    const wording = SMS_CONSENTS[input.purpose]

    const result = await msgRpc<string>('forge_sms_record_consent', {
      p_organization_id: who.organizationId,
      p_actor_user_id: who.userId,
      p_personnel_id: person.id,
      p_data: {
        purpose: input.purpose,
        action: input.action,
        method: 'self',
        ...(signing ? { consent_text: wording.text, consent_version: wording.version, signature_name: input.signatureName, phone_shown: phoneShown } : {})
      }
    })

    if (result.error) return { error: result.error }

    await msgAudit(who, signing ? 'sms_consent.authorized' : 'sms_consent.revoked', 'forge_personnel', person.id, {
      consent_id: result.data,
      purpose: input.purpose,
      method: 'self',
      ...(signing ? { version: wording.version } : {})
    })

    revalidatePath('/messaging/preferences')
    if (!signing) return { message: 'Texts stopped.' }

    // A number that replied STOP stays blocked by the provider, whatever is signed here.
    const [now] = await consentPeople(who.organizationId, [person.id])

    return { message: now?.purposes[input.purpose].stopped ? 'Consent saved. The number may still be blocked; see the note on this page.' : 'Consent saved.' }
  } catch (failure) {
    console.error('[messaging] saving a consent', (failure as Error).message)

    return { error: 'That did not work. Check the page before trying again.' }
  }
}
