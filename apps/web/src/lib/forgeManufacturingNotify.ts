import { createServiceRoleClient } from '@repo/supabase/server'

import { getEffectiveTenantAccess } from '@/lib/forgeEffectiveAccess'
import { isTenantFeatureAvailable } from '@/lib/forgeFeatureAvailability'
import { fetchAllRows } from '@/lib/forgeFetchAll'
import { fetchInChunks, selectAllPages, selectInChunks } from '@/lib/forgeInChunks'
import { covers, mfgRights } from '@/lib/forgeManufacturingAccess'
import type { MfgRights } from '@/lib/forgeManufacturingAccess'
import type { DueGap, DueHazard, DueLine, DueStop } from '@/lib/forgeManufacturingRules'
import { hourIn, mfgNoticesDue, todayIn } from '@/lib/forgeManufacturingRules'
import { companyTimeZone, crewGaps, loadMfgSettings } from '@/lib/forgeManufacturingServer'

/**
 * Port slice 25: manufacturing safety reminders through the shared notification service (forge_notification_events
 * plus an in-app delivery and a pending email delivery that the outbox drain at /api/helpdesk/cron sends), same shape
 * as forgeWarehouseNotify.ts. Scheduled only (runMfgCron, hourly), once per subject, stage, due date and person
 * (forge_mfg_notice_log, whose key treats a null due date as equal):
 *
 * - a hazard review due within the reminder window (hazard_review, due_soon) or overdue (overdue): to
 *   manufacturing.manage holders whose grant reaches the line's location;
 * - a resumed stop not reviewed within stop_review_days (stop_review, overdue): to manufacturing.manage holders;
 * - a running line with no startup check today when the company requires one (startup_missing, open, due today), from
 *   STARTUP_REMINDER_HOUR company time: to manufacturing.operate holders (managers included);
 * - a line on safety hold (line_hold, open, due on the day it was held): to manufacturing.manage holders;
 * - crew on the line's latest startup check (today or yesterday) without current required training (training_gap,
 *   open, due on that check's date): to manufacturing.manage holders.
 */

const SOURCE = 'manufacturing'

const db = () => createServiceRoleClient() as any

/** Queues one notice (deduped on payload.dedupe_key). Returns the id of the event created, or null. */
const queueNotice = async (organizationId: string, resource: { type: string; id: string }, notice: { userId: string; kind: string; dedupeKey: string; title: string; body: string; link: string }) => {
  const supabase = db()
  const { data: existing } = await supabase.from('forge_notification_events').select('id').eq('source_module', SOURCE).eq('payload->>dedupe_key', notice.dedupeKey).limit(1)

  if (existing?.length) return null

  const { data: event, error: eventError } = await supabase
    .from('forge_notification_events')
    .insert({
      organization_id: organizationId,
      source_module: SOURCE,
      event_type: notice.kind,
      visibility: 'customer',
      resource_type: resource.type,
      resource_id: resource.id,
      actor_user_id: null,
      title: notice.title.slice(0, 200),
      body: notice.body.slice(0, 2000),
      payload: { kind: notice.kind, dedupe_key: notice.dedupeKey, recipient_user_id: notice.userId }
    })
    .select('id')
    .single()

  if (eventError || !event) throw new Error('Unable to queue manufacturing notice: ' + (eventError?.message || 'no event'))

  // Race guard: the oldest event with this key wins; a concurrent duplicate removes itself.
  const { data: winners } = await supabase
    .from('forge_notification_events')
    .select('id')
    .eq('source_module', SOURCE)
    .eq('payload->>dedupe_key', notice.dedupeKey)
    .order('created_at', { ascending: true })
    .order('id', { ascending: true })
    .limit(1)

  if (winners?.[0]?.id && winners[0].id !== event.id) {
    await supabase.from('forge_notification_events').delete().eq('id', event.id)

    return null
  }

  const now = new Date().toISOString()

  const { error: deliveryError } = await supabase.from('forge_notification_deliveries').insert(
    (['in_app', 'email'] as const).map(channel => ({
      event_id: event.id,
      organization_id: organizationId,
      recipient_user_id: notice.userId,
      recipient_audience: 'customer',
      channel,
      status: channel === 'in_app' ? 'sent' : 'pending',
      title: notice.title.slice(0, 200),
      body: notice.body.slice(0, 2000),
      link_path: notice.link,
      sent_at: channel === 'in_app' ? now : null
    }))
  )

  if (deliveryError) {
    await supabase.from('forge_notification_events').delete().eq('id', event.id)
    throw new Error('Unable to queue manufacturing notice deliveries: ' + deliveryError.message)
  }

  return event.id as string
}

/** Active members holding manufacturing.operate or manufacturing.manage (by role or override), with their rights per location. */
const mfgHolders = async (organizationId: string) => {
  const supabase = db()
  const { data: permissions } = await supabase.from('forge_permission_registry').select('id').in('permission_key', ['manufacturing.operate', 'manufacturing.manage'])
  const permissionIds = (permissions || []).map((row: any) => row.id)

  if (!permissionIds.length) return [] as MfgRights[]

  // Role grants are read for every company's roles, so they and the role and override holders are read page by page.
  const [{ data: grants }, { data: overrides }] = await Promise.all([
    selectAllPages<any>((from, to) =>
      supabase.from('forge_tenant_role_permissions').select('role_id').in('permission_id', permissionIds).eq('allowed', true).order('role_id').order('permission_id').range(from, to)
    ),
    selectAllPages<any>((from, to) =>
      supabase
        .from('forge_user_permission_overrides')
        .select('user_id')
        .eq('organization_id', organizationId)
        .in('permission_id', permissionIds)
        .eq('override_state', 'allow')
        .order('user_id')
        .order('permission_id')
        .range(from, to)
    )
  ])

  const roleIds = [...new Set<string>((grants || []).map((row: any) => row.role_id))]
  const { data: roleUsers } = await selectInChunks<any>(roleIds, chunk =>
    supabase.from('forge_tenant_user_roles').select('user_id').eq('organization_id', organizationId).in('role_id', chunk).order('user_id').order('role_id')
  )
  const userIds = [...new Set<string>([...(roleUsers || []), ...(overrides || [])].map((row: any) => row.user_id))]

  if (!userIds.length) return []
  const members = await fetchInChunks(
    userIds,
    chunk => supabase.from('organization_memberships').select('user_id').eq('organization_id', organizationId).eq('is_active', true).in('user_id', chunk).order('user_id'),
    'Unable to load organization members'
  )

  return Promise.all((members as any[]).map(async row => mfgRights(organizationId, row.user_id, await getEffectiveTenantAccess({ organizationId, userId: row.user_id }))))
}

/** Scheduled notices for one organization. */
export const queueMfgNotices = async (organizationId: string, now = new Date()) => {
  const supabase = db()
  const [settings, timeZone] = await Promise.all([loadMfgSettings(organizationId), companyTimeZone(organizationId)])
  const today = todayIn(timeZone, now)
  const yesterday = new Date(Date.parse(today + 'T12:00:00Z') - 86_400_000).toISOString().slice(0, 10)

  const [lines, hazards, stops, checks] = await Promise.all([
    fetchAllRows(
      () =>
        supabase
          .from('forge_mfg_lines')
          .select('id, line_number, name, location_id, status, hold_reason, held_at, last_startup_on')
          .eq('organization_id', organizationId)
          .neq('status', 'archived')
          .order('id'),
      'Unable to load production lines'
    ),
    fetchAllRows(
      () => supabase.from('forge_mfg_hazards').select('id, line_id, hazard_number, category, review_due_on, status').eq('organization_id', organizationId).neq('status', 'closed').order('id'),
      'Unable to load line hazards'
    ),
    fetchAllRows(
      () => supabase.from('forge_mfg_safety_stops').select('id, line_id, stop_number, status, occurred_at, resumed_at').eq('organization_id', organizationId).eq('status', 'resumed').order('id'),
      'Unable to load safety stops'
    ),
    fetchAllRows(
      () =>
        supabase
          .from('forge_mfg_startup_checks')
          .select('id, line_id, check_number, check_date, crew_personnel_ids, created_at')
          .eq('organization_id', organizationId)
          .gte('check_date', yesterday)
          .order('created_at', { ascending: false })
          .order('id'),
      'Unable to load startup checks'
    )
  ])

  // The latest check per line (today or yesterday), with its crew's training gaps as they stand now.
  const latest = new Map<string, any>()

  for (const check of checks as any[]) if (!latest.has(check.line_id)) latest.set(check.line_id, check)
  const gaps: DueGap[] = []

  for (const check of latest.values()) {
    const crew = (check.crew_personnel_ids || []) as string[]

    if (!crew.length) continue
    const found = await crewGaps(organizationId, check.line_id, crew)

    if (!found.length) continue
    gaps.push({ line_id: check.line_id, check_id: check.id, check_number: check.check_number, check_date: check.check_date, names: found.map(gap => `${gap.name}: ${gap.course}`) })
  }

  const due = mfgNoticesDue(lines as DueLine[], hazards as DueHazard[], stops as DueStop[], gaps, {
    today,
    hour: hourIn(timeZone, now),
    settings,
    heldOn: line => (line.held_at ? todayIn(timeZone, new Date(line.held_at)) : null)
  })

  if (!due.length) return { due: 0, sent: 0, queued: 0 }

  const holders = await mfgHolders(organizationId)
  let sent = 0
  let queued = 0
  const failures: string[] = []

  for (const item of due) {
    try {
      // Manage implies operate: a startup reminder also goes to managers at the location.
      const recipients = holders.filter(rights => covers(rights.manage, item.locationId) || (item.to === 'operate' && covers(rights.operate, item.locationId))).map(rights => rights.userId)
      let any = false

      for (const userId of recipients) {
        // Claim the notice for this person first: one already logged (an earlier or parallel run) is skipped.
        const { data: claimed, error: claimError } = await supabase
          .from('forge_mfg_notice_log')
          .upsert(
            { organization_id: organizationId, subject_kind: item.subjectKind, subject_id: item.subjectId, stage: item.stage, due_on: item.dueOn, recipient_user_id: userId },
            { onConflict: 'organization_id,subject_kind,subject_id,stage,due_on,recipient_user_id', ignoreDuplicates: true }
          )
          .select('id')

        if (claimError) {
          failures.push(claimError.message)
          continue
        }

        if (!claimed?.length) continue

        try {
          const created = await queueNotice(
            organizationId,
            { type: 'mfg_line', id: item.lineId },
            {
              userId,
              kind: `mfg_${item.subjectKind}_${item.stage}`,
              dedupeKey: `mfg-${item.subjectKind}-${item.stage}:${item.subjectId}:${item.dueOn || 'none'}:${userId}`,
              title: item.title,
              body: item.body,
              link: item.link
            }
          )

          if (created) {
            queued += 1
            any = true
            await supabase.from('forge_mfg_notice_log').update({ notification_event_id: created }).eq('id', claimed[0].id)
          }
        } catch (failure) {
          await supabase.from('forge_mfg_notice_log').delete().eq('id', claimed[0].id)
          throw failure
        }
      }

      if (any) sent += 1
    } catch (failure) {
      console.error('[manufacturing] scheduled notice', item.subjectKind, item.subjectId, (failure as Error).message)
      failures.push((failure as Error).message)
    }
  }

  return { due: due.length, sent, queued, ...(failures.length ? { failures: failures.length } : {}) }
}

/** The scheduled job: every organization with production lines and Manufacturing Safety turned on. */
export const runMfgCron = async ({ now = new Date() }: { now?: Date } = {}) => {
  // .limit() can't pass max_rows (1,000), so every company's rows are read page by page.
  const { data, error } = await selectAllPages<any>((from, to) =>
    db().from('forge_mfg_lines').select('organization_id').neq('status', 'archived').order('id').range(from, to)
  )

  if (error) throw new Error('Unable to load manufacturing organizations: ' + error.message)

  const organizationIds = [...new Set<string>((data || []).map((row: any) => row.organization_id))]
  const results = []

  for (const organizationId of organizationIds) {
    try {
      if (!(await isTenantFeatureAvailable({ organizationId, featureKey: 'manufacturing_safety' }))) {
        results.push({ organizationId, skipped: 'Manufacturing Safety is not turned on.' })
        continue
      }

      results.push({ organizationId, ...(await queueMfgNotices(organizationId, now)) })
    } catch (failure) {
      console.error('[manufacturing] cron', organizationId, (failure as Error).message)
      results.push({ organizationId, error: (failure as Error).message })
    }
  }

  return { checked: organizationIds.length, results }
}
