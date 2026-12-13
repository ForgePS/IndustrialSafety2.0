import { createServiceRoleClient } from '@repo/supabase/server'

import { companyTimeZone, covers, craneRights, loadCraneSettings } from '@/lib/forgeCraneAccess'
import { addMonths, daysBetween, formatDate, ROLE_LABELS, todayIn } from '@/lib/forgeCraneRules'
import { getEffectiveTenantAccess } from '@/lib/forgeEffectiveAccess'
import { isTenantFeatureAvailable } from '@/lib/forgeFeatureAvailability'
import { fetchAllRows } from '@/lib/forgeFetchAll'
import { selectAllPages, selectInChunks } from '@/lib/forgeInChunks'

/**
 * Port slice 20: cranes & rigging notices through the shared notification service (forge_notification_events plus an
 * in-app delivery and a pending email delivery that the outbox drain at /api/helpdesk/cron sends), same shape as
 * forgeForkliftNotify.ts.
 *
 * - Lift plans: submitted → the people with cranes.approve at the plan's location; approved or sent back → the planner
 *   (never the person who did it).
 * - Qualifications: suspended or revoked → the person's own signed-in user (not when they did it themselves).
 * - Scheduled (runCraneCron), each once per subject, kind and due date (forge_crane_notice_log):
 *     crane periodic inspections due within the reminder window or overdue → cranes.manage at the crane's location;
 *     rigging inspections due or overdue → cranes.manage at the item's location (company-wide holders for shared gear);
 *     qualifications expiring or expired → cranes.qualify at the person's location, and the person's own user.
 *
 * Workflow notices never throw: a notice problem must never fail the step.
 */

const SOURCE = 'cranes'

const db = () => createServiceRoleClient() as any

type Notice = { userId: string; kind: string; dedupeKey: string; title: string; body: string; link: string }

export const qualificationPath = (id: string) => `/cranes/crew/${id}`
export const liftPlanPath = (id: string) => `/cranes/lifts/${id}`
const cranePath = (id: string) => `/cranes/${id}`
const riggingPath = (id: string) => `/cranes/rigging/${id}`

const activeMemberIds = async (organizationId: string, userIds?: string[]) => {
  if (userIds && !userIds.length) return new Set<string>()

  const members = () => db().from('organization_memberships').select('user_id').eq('organization_id', organizationId).eq('is_active', true)

  const { data, error } = userIds
    ? await selectInChunks<{ user_id: string }>(userIds, chunk => members().in('user_id', chunk).order('user_id'))
    : await selectAllPages<{ user_id: string }>((from, to) => members().order('user_id').range(from, to))

  if (error) throw new Error('Unable to load organization members: ' + error.message)

  return new Set<string>((data || []).map((row: any) => row.user_id))
}

/** Queues each notice once (deduped on payload.dedupe_key). Returns the ids of the events created. */
const queueNotices = async (organizationId: string, resource: { type: string; id: string }, notices: Notice[], actorUserId: string | null) => {
  const created: string[] = []

  if (!notices.length) return created

  const supabase = db()

  const members = await activeMemberIds(
    organizationId,
    notices.map(notice => notice.userId)
  )

  for (const notice of notices) {
    if (!members.has(notice.userId)) continue

    const { data: existing } = await supabase.from('forge_notification_events').select('id').eq('source_module', SOURCE).eq('payload->>dedupe_key', notice.dedupeKey).limit(1)

    if (existing?.length) continue

    const { data: event, error: eventError } = await supabase
      .from('forge_notification_events')
      .insert({
        organization_id: organizationId,
        source_module: SOURCE,
        event_type: notice.kind,
        visibility: 'customer',
        resource_type: resource.type,
        resource_id: resource.id,
        actor_user_id: actorUserId,
        title: notice.title.slice(0, 200),
        body: notice.body.slice(0, 2000),
        payload: { kind: notice.kind, dedupe_key: notice.dedupeKey, recipient_user_id: notice.userId }
      })
      .select('id')
      .single()

    if (eventError || !event) throw new Error('Unable to queue crane notice: ' + (eventError?.message || 'no event'))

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
      continue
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
      throw new Error('Unable to queue crane notice deliveries: ' + deliveryError.message)
    }

    created.push(event.id)
  }

  return created
}

type RightsCache = Map<string, Awaited<ReturnType<typeof craneRights>>>

type CraneRight = 'manage' | 'qualify' | 'approve'

/** Active members holding a cranes permission whose grant reaches the location (a null location: company-wide grants only). */
export const craneHoldersAt = async (organizationId: string, right: CraneRight, locationId: string | null, cache?: RightsCache) => {
  const supabase = db()
  const { data: permissions } = await supabase.from('forge_permission_registry').select('id').eq('permission_key', `cranes.${right}`)
  const permissionIds = (permissions || []).map((row: any) => row.id)

  if (!permissionIds.length) return []

  const [{ data: grants }, { data: overrides }] = await Promise.all([
    supabase.from('forge_tenant_role_permissions').select('role_id').in('permission_id', permissionIds).eq('allowed', true),
    supabase.from('forge_user_permission_overrides').select('user_id').eq('organization_id', organizationId).in('permission_id', permissionIds).eq('override_state', 'allow')
  ])

  const roleIds = [...new Set<string>((grants || []).map((row: any) => row.role_id))]

  const { data: roleUsers } = roleIds.length
    ? await selectAllPages((from, to) =>
        supabase.from('forge_tenant_user_roles').select('user_id').eq('organization_id', organizationId).in('role_id', roleIds).order('user_id').order('role_id').range(from, to)
      )
    : { data: [] }

  const candidates = [...(await activeMemberIds(organizationId, [...new Set<string>([...(roleUsers || []), ...(overrides || [])].map((row: any) => row.user_id))]))]

  const checked = await Promise.all(
    candidates.map(async userId => {
      let rights = cache?.get(userId)

      if (!rights) {
        rights = await craneRights(organizationId, userId, await getEffectiveTenantAccess({ organizationId, userId }))
        cache?.set(userId, rights)
      }

      return covers(rights[right], locationId) ? userId : null
    })
  )

  return checked.filter((userId): userId is string => Boolean(userId))
}

// ---------------------------------------------------------------------------
// Workflow notices
// ---------------------------------------------------------------------------

/** Submitted → approvers at the location; approved / sent back → the planner. Never the person who did it. */
export const notifyLiftPlan = async ({ organizationId, planId, actorUserId, action }: { organizationId: string; planId: string; actorUserId: string; action: string }) => {
  if (!['submit', 'approve', 'return'].includes(action)) return 0

  try {
    const { data: plan } = await db()
      .from('forge_lift_plans')
      .select('id, plan_number, title, status, location_id, lift_date, category, percent_capacity, planned_by, submitted_at, approved_at, returned_at, return_reason')
      .eq('organization_id', organizationId)
      .eq('id', planId)
      .maybeSingle()

    if (!plan) return 0
    const label = `${plan.plan_number} ${plan.title}`
    const when = plan.lift_date ? ` on ${formatDate(plan.lift_date)}` : ''
    let notices: Notice[] = []

    if (action === 'submit' && plan.status === 'submitted') {
      const approvers = (await craneHoldersAt(organizationId, 'approve', plan.location_id)).filter(userId => userId !== actorUserId)

      notices = approvers.map(userId => ({
        userId,
        kind: 'lift_plan_submitted',
        dedupeKey: `lift-submitted:${plan.id}:${plan.submitted_at}:${userId}`,
        title: `Lift plan waiting for approval: ${plan.plan_number}`,
        body: `${label}${when} (${plan.category === 'critical' ? 'critical' : 'standard'} lift, ${plan.percent_capacity ?? '?'}% of capacity) is waiting for your approval.`,
        link: liftPlanPath(plan.id)
      }))
    } else if (action === 'approve' && plan.status === 'approved' && plan.planned_by && plan.planned_by !== actorUserId) {
      notices = [
        {
          userId: plan.planned_by,
          kind: 'lift_plan_approved',
          dedupeKey: `lift-approved:${plan.id}:${plan.approved_at}:${plan.planned_by}`,
          title: `Lift plan approved: ${plan.plan_number}`,
          body: `${label}${when} is approved. Do a shift inspection of the crane on the day before the lift.`,
          link: liftPlanPath(plan.id)
        }
      ]
    } else if (action === 'return' && plan.status === 'draft' && plan.returned_at && plan.planned_by && plan.planned_by !== actorUserId) {
      notices = [
        {
          userId: plan.planned_by,
          kind: 'lift_plan_returned',
          dedupeKey: `lift-returned:${plan.id}:${plan.returned_at}:${plan.planned_by}`,
          title: `Lift plan sent back: ${plan.plan_number}`,
          body: `${label} was sent back to draft: ${plan.return_reason}`,
          link: liftPlanPath(plan.id)
        }
      ]
    }

    return (await queueNotices(organizationId, { type: 'lift_plan', id: plan.id }, notices, actorUserId)).length
  } catch (error) {
    console.error('[cranes] lift plan notice', planId, (error as Error).message)

    return 0
  }
}

const QUALIFICATION_SELECT =
  'id, personnel_id, role, status, expires_on, suspended_at, suspend_reason, revoked_at, revoke_reason, ' +
  'forge_personnel!forge_crane_qualifications_personnel_id_fkey!inner(first_name, last_name, location_id, auth_user_id)'

const personName = (row: any) => `${row.forge_personnel?.first_name || ''} ${row.forge_personnel?.last_name || ''}`.trim() || 'Crew member'

const roleWord = (role: string) => (ROLE_LABELS[role as keyof typeof ROLE_LABELS] || role).toLowerCase().replace(/^qualified /, '')

/** Suspended or revoked: the person's own user (not when they did it themselves). */
export const notifyQualificationStatus = async ({ organizationId, qualificationId, actorUserId, action }: { organizationId: string; qualificationId: string; actorUserId: string; action: string }) => {
  if (!['suspend', 'revoke'].includes(action)) return 0

  try {
    const { data: row } = await db().from('forge_crane_qualifications').select(QUALIFICATION_SELECT).eq('organization_id', organizationId).eq('id', qualificationId).maybeSingle()
    const userId = row?.forge_personnel?.auth_user_id as string | null

    if (!row || !userId || userId === actorUserId) return 0

    const role = roleWord(row.role)

    const notice =
      action === 'suspend'
        ? row.status === 'suspended' && {
            kind: 'crane_qualification_suspended',
            key: `crane-qual-suspended:${row.id}:${row.suspended_at}`,
            title: `Your ${role} qualification is suspended`,
            body: `Your ${role} qualification is suspended: ${row.suspend_reason}. Do not work in this role on a lift until it is reinstated.`
          }
        : row.status === 'revoked' && {
            kind: 'crane_qualification_revoked',
            key: `crane-qual-revoked:${row.id}:${row.revoked_at}`,
            title: `Your ${role} qualification was revoked`,
            body: `Your ${role} qualification was revoked: ${row.revoke_reason}. Do not work in this role on a lift.`
          }

    if (!notice) return 0

    return (
      await queueNotices(
        organizationId,
        { type: 'crane_qualification', id: row.id },
        [{ userId, kind: notice.kind, dedupeKey: notice.key, title: notice.title, body: notice.body, link: qualificationPath(row.id) }],
        actorUserId
      )
    ).length
  } catch (error) {
    console.error('[cranes] qualification notice', qualificationId, (error as Error).message)

    return 0
  }
}

// ---------------------------------------------------------------------------
// Scheduled notices
// ---------------------------------------------------------------------------

export type CraneNoticeKind = 'expiring' | 'expired'

export type CraneSubjectKind = 'crane_periodic' | 'rigging_inspection' | 'qualification'

type Due = {
  subjectKind: CraneSubjectKind
  subjectId: string
  kind: CraneNoticeKind
  dueOn: string
  locationId: string | null
  right: CraneRight
  ownUserId: string | null
  title: string
  body: string
  ownTitle?: string
  ownBody?: string
  link: string
  resourceType: string
}

const inWords = (left: number) => (left === 0 ? 'today' : left === 1 ? 'tomorrow' : `in ${left} days`)

/** What is due a notice today (company date): the window is noticeDays before the due date, then overdue. */
export const craneNoticesDue = (
  { cranes, rigging, qualifications }: { cranes: any[]; rigging: any[]; qualifications: any[] },
  { today, noticeDays, periodicMonths, riggingMonths }: { today: string; noticeDays: number; periodicMonths: number; riggingMonths: number }
): Due[] => {
  const due: Due[] = []

  for (const crane of cranes) {
    if (!crane.periodic_inspected_on || crane.forge_assets?.retired_at || crane.forge_assets?.status === 'retired') continue
    const dueOn = addMonths(crane.periodic_inspected_on, periodicMonths)
    const left = daysBetween(today, dueOn)
    const name = `${crane.forge_assets?.asset_number || ''} ${crane.forge_assets?.name || ''}`.trim() || 'Crane'

    if (left > noticeDays) continue
    due.push({
      subjectKind: 'crane_periodic',
      subjectId: crane.id,
      kind: left < 0 ? 'expired' : 'expiring',
      dueOn,
      locationId: crane.forge_assets?.location_id || null,
      right: 'manage',
      ownUserId: null,
      title: left < 0 ? `Crane periodic inspection overdue: ${name}` : `Crane periodic inspection due: ${name}`,
      body:
        left < 0
          ? `${name}'s periodic (annual) inspection was due on ${formatDate(dueOn)}. Lift plans can't use the crane until it is inspected.`
          : `${name}'s periodic (annual) inspection is due on ${formatDate(dueOn)} (${inWords(left)}).`,
      link: cranePath(crane.id),
      resourceType: 'crane'
    })
  }

  for (const item of rigging) {
    if (item.status !== 'in_service' || !item.last_inspected_on) continue
    const dueOn = addMonths(item.last_inspected_on, riggingMonths)
    const left = daysBetween(today, dueOn)

    if (left > noticeDays) continue
    due.push({
      subjectKind: 'rigging_inspection',
      subjectId: item.id,
      kind: left < 0 ? 'expired' : 'expiring',
      dueOn,
      locationId: item.location_id || null,
      right: 'manage',
      ownUserId: null,
      title: left < 0 ? `Rigging inspection overdue: ${item.tag_number}` : `Rigging inspection due: ${item.tag_number}`,
      body:
        left < 0
          ? `Rigging ${item.tag_number}'s periodic inspection was due on ${formatDate(dueOn)}. Don't use it on a lift until it is inspected.`
          : `Rigging ${item.tag_number}'s periodic inspection is due on ${formatDate(dueOn)} (${inWords(left)}).`,
      link: riggingPath(item.id),
      resourceType: 'rigging_item'
    })
  }

  for (const row of qualifications) {
    if (row.status !== 'active') continue
    const left = daysBetween(today, row.expires_on)

    if (left > noticeDays) continue
    const name = personName(row)
    const role = roleWord(row.role)
    const when = formatDate(row.expires_on)

    due.push({
      subjectKind: 'qualification',
      subjectId: row.id,
      kind: left < 0 ? 'expired' : 'expiring',
      dueOn: row.expires_on,
      locationId: row.forge_personnel?.location_id || null,
      right: 'qualify',
      ownUserId: row.forge_personnel?.auth_user_id || null,
      title: left < 0 ? `Crane crew qualification expired: ${name}` : `Crane crew qualification expiring: ${name}`,
      body:
        left < 0
          ? `${name}'s ${role} qualification expired on ${when}. They can't be named on a lift plan in this role until it is renewed.`
          : `${name}'s ${role} qualification expires on ${when} (${inWords(left)}). Renew it before then.`,
      ownTitle: left < 0 ? `Your ${role} qualification expired` : `Your ${role} qualification expires soon`,
      ownBody: left < 0 ? `Your ${role} qualification expired on ${when}. Ask your supervisor to arrange a renewal.` : `Your ${role} qualification expires on ${when}. Ask your supervisor to arrange a renewal.`,
      link: qualificationPath(row.id),
      resourceType: 'crane_qualification'
    })
  }

  return due
}

/** Scheduled notices for one organization. */
export const queueCraneNotices = async (organizationId: string, now = new Date()) => {
  const supabase = db()
  const [settings, timeZone] = await Promise.all([loadCraneSettings(organizationId), companyTimeZone(organizationId)])
  const today = todayIn(timeZone, now)
  const until = new Date(Date.parse(today + 'T00:00:00Z') + settings.expiry_notice_days * 86400_000).toISOString().slice(0, 10)

  const [cranes, rigging, qualifications] = await Promise.all([
    fetchAllRows(
      () =>
        supabase
          .from('forge_cranes')
          .select('id, periodic_inspected_on, forge_assets!inner(asset_number, name, location_id, status, retired_at)')
          .eq('organization_id', organizationId)
          .not('periodic_inspected_on', 'is', null)
          .is('forge_assets.retired_at', null)
          .order('id'),
      'Unable to load cranes'
    ),
    fetchAllRows(
      () =>
        supabase
          .from('forge_rigging_items')
          .select('id, tag_number, location_id, status, last_inspected_on')
          .eq('organization_id', organizationId)
          .eq('status', 'in_service')
          .not('last_inspected_on', 'is', null)
          .order('id'),
      'Unable to load rigging'
    ),
    fetchAllRows(
      () => supabase.from('forge_crane_qualifications').select(QUALIFICATION_SELECT).eq('organization_id', organizationId).eq('status', 'active').lte('expires_on', until).order('id'),
      'Unable to load qualifications'
    )
  ])

  const due = craneNoticesDue(
    { cranes: cranes as any[], rigging: rigging as any[], qualifications: qualifications as any[] },
    { today, noticeDays: settings.expiry_notice_days, periodicMonths: settings.periodic_months, riggingMonths: settings.rigging_inspection_months }
  )

  if (!due.length) return { due: 0, sent: 0, queued: 0 }

  const rightsCache: RightsCache = new Map()
  const holders = new Map<string, string[]>()
  let sent = 0
  let queued = 0
  const failures: string[] = []

  for (const item of due) {
    // Claim the notice first: one already logged (an earlier or parallel run) is skipped.
    const { data: claimed, error: claimError } = await supabase
      .from('forge_crane_notice_log')
      .upsert(
        { organization_id: organizationId, subject_kind: item.subjectKind, subject_id: item.subjectId, kind: item.kind, due_on: item.dueOn },
        { onConflict: 'subject_kind,subject_id,kind,due_on', ignoreDuplicates: true }
      )
      .select('id')

    if (claimError) {
      failures.push(claimError.message)
      continue
    }

    if (!claimed?.length) continue

    try {
      const key = `${item.right}:${item.locationId || 'none'}`

      if (!holders.has(key)) holders.set(key, await craneHoldersAt(organizationId, item.right, item.locationId, rightsCache))

      const own = item.ownUserId
      const recipients = [...new Set([...(holders.get(key) || []), ...(own ? [own] : [])])]

      const created = await queueNotices(
        organizationId,
        { type: item.resourceType, id: item.subjectId },
        recipients.map(userId => ({
          userId,
          kind: `${item.subjectKind}_${item.kind}`,
          dedupeKey: `crane-${item.subjectKind}-${item.kind}:${item.subjectId}:${item.dueOn}:${userId}`,
          title: userId === own && item.ownTitle ? item.ownTitle : item.title,
          body: userId === own && item.ownBody ? item.ownBody : item.body,
          link: item.link
        })),
        null
      )

      sent += 1
      queued += created.length
    } catch (failure) {
      await supabase.from('forge_crane_notice_log').delete().eq('id', claimed[0].id)
      console.error('[cranes] scheduled notice', item.subjectKind, item.subjectId, (failure as Error).message)
      failures.push((failure as Error).message)
    }
  }

  return { due: due.length, sent, queued, ...(failures.length ? { failures: failures.length } : {}) }
}

/** The scheduled job: every organization with cranes, rigging or crew qualifications. */
export const runCraneCron = async ({ now = new Date() }: { now?: Date } = {}) => {
  const supabase = db()

  const sources = await Promise.all(
    ['forge_cranes', 'forge_rigging_items', 'forge_crane_qualifications'].map(async table => {
      const { data, error } = await selectAllPages((from, to) => supabase.from(table).select('organization_id').order('organization_id').order('id').range(from, to))

      if (error) throw new Error('Unable to load crane organizations: ' + error.message)

      return (data || []) as any[]
    })
  )

  const organizationIds = [...new Set<string>(sources.flat().map(row => row.organization_id))]
  const results = []

  for (const organizationId of organizationIds) {
    try {
      if (!(await isTenantFeatureAvailable({ organizationId, featureKey: 'cranes_rigging' }))) {
        results.push({ organizationId, skipped: 'Cranes & Rigging is not turned on.' })
        continue
      }

      results.push({ organizationId, ...(await queueCraneNotices(organizationId, now)) })
    } catch (failure) {
      console.error('[cranes] cron', organizationId, (failure as Error).message)
      results.push({ organizationId, error: (failure as Error).message })
    }
  }

  return { checked: organizationIds.length, results }
}
