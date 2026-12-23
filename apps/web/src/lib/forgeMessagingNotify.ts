import { createServiceRoleClient } from '@repo/supabase/server'

import { getEffectiveTenantAccess } from '@/lib/forgeEffectiveAccess'
import { isTenantFeatureAvailable } from '@/lib/forgeFeatureAvailability'
import { fetchAllRows } from '@/lib/forgeFetchAll'
import { messagingOn, MSG_FEATURE, msgRights } from '@/lib/forgeMessagingAccess'
import type { Announcement } from '@/lib/forgeMessagingAnnounce'
import { loadAnnouncement, publishAnnouncement } from '@/lib/forgeMessagingAnnounce'
import { msgAudit, msgRpc, must } from '@/lib/forgeMessagingServer'
import { pushNow } from '@/lib/forgePush'
import { dispatchSms } from '@/lib/forgeSms'

/**
 * Port slice 26: messaging notices and the scheduled job. Notices go through the shared notification service
 * (forge_notification_events plus deliveries); /api/helpdesk/cron sends the emails. A message notice never holds the
 * message's text. Announcement notices are written by forge_msg_announcement_publish, reminders by
 * forge_msg_send_ack_reminders.
 */

const db = () => createServiceRoleClient() as any

// ---------------------------------------------------------------------------
// Messages
// ---------------------------------------------------------------------------

/** Tells a conversation's other members about a message (see forge_msg_queue_notices). Never throws. */
export const queueMessageNotices = async (organizationId: string, messageId: string) => {
  try {
    const queued = must(await db().rpc('forge_msg_queue_notices', { p_organization_id: organizationId, p_message_id: messageId }), 'message notices')

    if (Number(queued)) await pushNow()
  } catch (failure) {
    console.error('[messaging] message notices', messageId, (failure as Error).message)
  }
}

/** Marks the person's own in-app notices that link to a page as read. Never throws. */
export const markNoticesRead = async (organizationId: string, userId: string, link: string) => {
  const now = new Date().toISOString()

  const { error } = await db()
    .from('forge_notification_deliveries')
    .update({ read_at: now, updated_at: now })
    .eq('organization_id', organizationId)
    .eq('recipient_user_id', userId)
    .eq('channel', 'in_app')
    .eq('link_path', link)
    .is('read_at', null)

  if (error) console.error('[messaging] marking notices read', error.message)
}

// ---------------------------------------------------------------------------
// The scheduled job
// ---------------------------------------------------------------------------

/** Tells the person who scheduled an announcement that it wasn't sent. */
const queueProblemNotice = async (row: Announcement, userId: string, problem: string) => {
  const supabase = db()
  const title = `${row.announcement_number} wasn't sent`
  const body = `${problem} It is a draft again.`.slice(0, 2000)

  const { data: event, error } = await supabase
    .from('forge_notification_events')
    .insert({
      organization_id: row.organization_id,
      source_module: 'messaging',
      event_type: 'announcement_not_sent',
      visibility: 'customer',
      resource_type: 'announcement',
      resource_id: row.id,
      actor_user_id: null,
      title,
      body,
      payload: { kind: 'announcement_not_sent', announcement_number: row.announcement_number, recipient_user_id: userId }
    })
    .select('id')
    .single()

  if (error || !event) throw new Error('Unable to queue a notice: ' + (error?.message || 'no event'))
  const now = new Date().toISOString()

  const { error: deliveryError } = await supabase.from('forge_notification_deliveries').insert(
    (['in_app', 'email'] as const).map(channel => ({
      event_id: event.id,
      organization_id: row.organization_id,
      recipient_user_id: userId,
      recipient_audience: 'customer',
      channel,
      status: channel === 'in_app' ? 'sent' : 'pending',
      title,
      body,
      link_path: '/messaging/announcements/' + row.id,
      sent_at: channel === 'in_app' ? now : null
    }))
  )

  if (deliveryError) {
    await supabase.from('forge_notification_events').delete().eq('id', event.id)
    throw new Error('Unable to queue notice deliveries: ' + deliveryError.message)
  }
}

/**
 * What the person who scheduled an announcement can send now. Every read is strict: an outage throws, so it can't be
 * mistaken for a lost permission. "wait" means the feature is off.
 */
const schedulerRights = async (organizationId: string, userId: string | null): Promise<{ userId: string; locations: string[] | null } | { problem: string } | { wait: true }> => {
  if (!userId) return { problem: 'The person who scheduled it no longer has an account.' }

  const member = must(
    await db().from('organization_memberships').select('user_id').eq('organization_id', organizationId).eq('user_id', userId).eq('is_active', true).maybeSingle(),
    'the membership'
  )

  if (!member) return { problem: 'The person who scheduled it is no longer active in the company.' }
  const access = await getEffectiveTenantAccess({ organizationId, userId, strict: true })

  if (!messagingOn(access)) return { wait: true }
  const { announce } = await msgRights(organizationId, userId, access, { strict: true })

  return announce ? { userId, locations: announce.locations } : { problem: 'The person who scheduled it can no longer send announcements.' }
}

/** Publishes one due announcement, or sends it back to draft. Throws on a temporary failure, which leaves it scheduled. */
const publishScheduled = async (organizationId: string, id: string) => {
  const row = await loadAnnouncement(organizationId, id)

  if (!row || row.status !== 'scheduled') return { outcome: 'skipped' as const, texts: 0 }
  const sender = await schedulerRights(organizationId, row.updated_by)

  if ('wait' in sender) return { outcome: 'skipped' as const, texts: 0 }
  const result = 'problem' in sender ? sender : await publishAnnouncement(row, sender.userId, sender.locations)

  // Another run, or someone in the app, got there first.
  if ('changed' in result) return { outcome: 'skipped' as const, texts: 0 }

  if (!('problem' in result)) {
    await msgAudit({ userId: row.updated_by, organizationId }, 'announcement.sent', 'forge_msg_announcement', id, {
      announcement_number: row.announcement_number,
      recipients: result.recipients,
      texts: result.texts,
      scheduled: true
    })

    return { outcome: 'sent' as const, texts: result.texts }
  }

  const back = await msgRpc('forge_msg_announcement_status', {
    p_organization_id: organizationId,
    p_actor_user_id: null,
    p_id: id,
    p_action: 'unschedule',
    p_at: null,
    p_problem: result.problem,
    p_updated_at: row.updated_at
  })

  // Only the run that sent it back says so.
  if (back.code === '40001' || back.code === '22023' || back.code === 'P0002') return { outcome: 'skipped' as const, texts: 0 }
  if (back.error) throw new Error('Unable to send an announcement back to draft: ' + back.error)
  await msgAudit({ userId: null, organizationId }, 'announcement.not_sent', 'forge_msg_announcement', id, { announcement_number: row.announcement_number, problem: result.problem })
  if (row.updated_by) await queueProblemNotice(row, row.updated_by, result.problem)

  return { outcome: 'returned' as const, texts: 0 }
}

/**
 * The scheduled job, every few minutes: texts first (emergency texts don't depend on the messaging feature), then due
 * announcements, then acknowledgment reminders, then the texts those announcements queued. A failure in one part, or
 * one announcement or company, never stops the rest. Each part has its own time limit, which keeps the whole run under
 * the 120 seconds in scripts/run-forge-crons.mjs even when the last send times out; the next run does what is left.
 */
export const runMessagingCron = async ({ now = new Date() }: { now?: Date } = {}) => {
  const started = Date.now()
  const past = (ms: number) => Date.now() - started > ms
  const errors: string[] = []
  const summary = { sent: 0, returned: 0, reminders: 0 }
  let queued = 0

  const attempt = async <T>(label: string, work: () => Promise<T>): Promise<T | null> => {
    try {
      return await work()
    } catch (failure) {
      console.error('[messaging] cron:', label, (failure as Error).message)
      errors.push(label)

      return null
    }
  }

  // Feature checks that fail read as "off", which only leaves things for the next run.
  const features = new Map<string, boolean>()

  const usable = async (organizationId: string) => {
    if (!features.has(organizationId)) {
      const organization: any = must(await db().from('organizations').select('status').eq('id', organizationId).maybeSingle(), 'the company')

      features.set(organizationId, organization?.status === 'active' && (await isTenantFeatureAvailable({ organizationId, featureKey: MSG_FEATURE })))
    }

    return features.get(organizationId)!
  }

  const texts = await attempt('texts', () => dispatchSms({ maxMs: 25_000 }))

  await attempt('announcements', async () => {
    const due = await fetchAllRows(
      () => db().from('forge_msg_announcements').select('id, organization_id').eq('status', 'scheduled').lte('scheduled_for', now.toISOString()).order('scheduled_for').order('id'),
      'Unable to load due announcements'
    )

    for (const item of due as any[]) {
      if (past(60_000)) break

      await attempt('announcement ' + item.id, async () => {
        if (!(await usable(item.organization_id))) return
        const result = await publishScheduled(item.organization_id, item.id)

        if (result.outcome === 'sent') summary.sent += 1
        if (result.outcome === 'returned') summary.returned += 1
        queued += result.texts
      })
    }
  })

  await attempt('reminders', async () => {
    // Reminders start at most 168 hours before the due time (forge_msg_settings).
    const latest = new Date(now.getTime() + 168 * 3_600_000).toISOString()

    const rows = await fetchAllRows(
      () =>
        db()
          .from('forge_msg_announcements')
          .select('id, organization_id')
          .eq('status', 'sent')
          .eq('require_ack', true)
          .lte('ack_due_at', latest)
          .or(`expires_at.is.null,expires_at.gt.${now.toISOString()}`)
          .order('id'),
      'Unable to load announcements to remind about'
    )

    for (const organizationId of new Set<string>(rows.map((row: any) => row.organization_id))) {
      if (past(75_000)) break

      await attempt('reminders ' + organizationId, async () => {
        if (!(await usable(organizationId))) return
        summary.reminders += Number(must(await db().rpc('forge_msg_send_ack_reminders', { p_organization_id: organizationId }), 'reminders')) || 0
      })
    }
  })

  const newTexts = queued ? await attempt('new texts', () => dispatchSms({ maxMs: Math.max(0, Math.min(15_000, 95_000 - (Date.now() - started))) })) : null

  return { texts, ...summary, ...(newTexts ? { newTexts } : {}), ...(errors.length ? { errors } : {}) }
}
