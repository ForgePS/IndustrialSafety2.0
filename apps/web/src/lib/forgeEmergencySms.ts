import { after } from 'next/server'
import { createServiceRoleClient } from '@repo/supabase/server'

import type { Exclusion, NoticeKind, Recipient } from '@/lib/forgeEmergencyRules'
import { alertNotice } from '@/lib/forgeEmergencyRules'
import { fetchAllRows } from '@/lib/forgeFetchAll'
import { emergencySmsExpiry, emergencySmsText } from '@/lib/forgeMessagingRules'
import { dispatchSms, enqueueSms } from '@/lib/forgeSms'

/**
 * Port slice 26: emergency alerts by text. Sent to active employees with a current emergency consent, with or without a
 * Forge account, on top of the in-app and email notices. Preferences don't apply. A problem here never undoes or blocks
 * the alert: it comes back as a warning for the sender.
 */

const db = () => createServiceRoleClient() as any

/** Employees a text can reach: the alert's recipients, plus active employees who have no working account. */
export const textablePersonnel = (recipients: Recipient[], exclusions: Exclusion[]) => [
  ...new Set([
    ...recipients.map(person => person.personnelId).filter((id): id is string => Boolean(id)),
    ...exclusions.filter(person => person.reason === 'no_account' || person.reason === 'not_member').map(person => person.personnelId)
  ])
]

/**
 * How many phone numbers can be texted now, for the compose screen and for alerts that reach people only by text.
 * 0 when that can't be checked, so a problem here never stops an alert to everyone else.
 */
export const countTextable = async (organizationId: string, personnelIds: string[]) => {
  if (!personnelIds.length) return 0
  const { data: settings } = await db().from('forge_msg_settings').select('sms_enabled').eq('organization_id', organizationId).maybeSingle()

  if (!settings?.sms_enabled) return 0
  const { data, error } = await db().rpc('forge_sms_count_eligible', { p_organization_id: organizationId, p_personnel_ids: personnelIds, p_purpose: 'emergency' })

  if (error) {
    console.error('[emergency] checking who can be texted', error.message)

    return 0
  }

  return Number(data) || 0
}

/** Everyone already texted about this alert. Employees without an account are recorded only here, so updates use it. */
const textedBefore = async (organizationId: string, alertId: string) => {
  const rows = await fetchAllRows(
    () => db().from('forge_sms_outbox').select('personnel_id').eq('organization_id', organizationId).eq('purpose', 'emergency').eq('source_id', alertId).order('id'),
    'Unable to load the texts for this alert'
  )

  return rows.map((row: any) => row.personnel_id).filter(Boolean) as string[]
}

/**
 * Queues one step of an alert and starts sending right away (the scheduled job picks up anything left). An update or
 * all-clear cancels earlier texts that haven't gone out, so nobody gets old instructions after newer ones.
 */
export const textAlert = async ({ alert, kind, personnelIds, stepId }: { alert: any; kind: NoticeKind; personnelIds: string[]; stepId: string }): Promise<{ queued: number; warning: string | null }> => {
  const organizationId = alert.organization_id as string

  try {
    let people = personnelIds

    if (kind !== 'issued') {
      people = [...new Set([...people, ...(await textedBefore(organizationId, alert.id))])]
      const { error } = await db().rpc('forge_sms_cancel', { p_organization_id: organizationId, p_source_id: alert.id })

      if (error) throw new Error(error.message)
    }

    const { data: organization } = await db().from('organizations').select('name').eq('id', organizationId).maybeSingle()

    const notice = alertNotice(
      { alertType: alert.alert_type, severity: alert.severity, headline: alert.headline, message: alert.message, instructions: alert.instructions, isDrill: alert.is_drill, requiresResponse: alert.requires_response },
      kind
    )

    const result = await enqueueSms({
      organizationId,
      purpose: 'emergency',
      sourceId: alert.id,
      step: `${kind}:${stepId}`.slice(0, 60),
      personnelIds: people,
      body: emergencySmsText(organization?.name || 'Your company', notice),
      expiresAt: emergencySmsExpiry(kind)
    })

    if (result.queued) {
      after(async () => {
        try {
          await dispatchSms({ organizationId })
        } catch (failure) {
          console.error('[emergency] sending texts', (failure as Error).message)
        }
      })
    }

    return { queued: result.queued, warning: null }
  } catch (failure) {
    console.error('[emergency] queueing texts', alert.id, (failure as Error).message)

    return { queued: 0, warning: 'Text messages could not be queued.' }
  }
}
