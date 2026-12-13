import { createServiceRoleClient } from '@repo/supabase/server'

import { chemicalRights, companyTimeZone, covers, loadChemicalSettings, trainingGapsFromDb } from '@/lib/forgeChemicalAccess'
import type { ChemicalRights, TrainingGap } from '@/lib/forgeChemicalAccess'
import { addDays, daysBetween, formatDate, todayIn } from '@/lib/forgeChemicalRules'
import { getEffectiveTenantAccess } from '@/lib/forgeEffectiveAccess'
import { isTenantFeatureAvailable } from '@/lib/forgeFeatureAvailability'
import { fetchAllRows } from '@/lib/forgeFetchAll'
import { selectAllPages, selectInChunks } from '@/lib/forgeInChunks'

/**
 * Port slice 22: chemical safety reminders through the shared notification service (forge_notification_events plus an
 * in-app delivery and a pending email delivery that the outbox drain at /api/helpdesk/cron sends), same shape as
 * forgeMachineNotify.ts. Scheduled only (runChemicalCron), once per subject, stage, due date and person
 * (forge_chemical_notice_log, whose key treats a null due date as equal):
 *
 * - an approved chemical's SDS review due within the reminder window (chemical_sds, expiring) or overdue (expired), and
 *   an approved chemical with no SDS on file (chemical_sds, missing): to chemicals.manage and chemicals.approve holders;
 * - a chemical request waiting (chemical_request, pending): to chemicals.approve holders;
 * - an in-use container expiring within the window (container_expiry, expiring) or expired (expired), and a container
 *   whose count is overdue (container_count, expired): to chemicals.inventory holders whose grant reaches its location;
 * - port slice 22c: a person at a location with a chemical in use who lacks a required (or the HazCom) course
 *   (chemical_training, missing or expired, per course): to chemicals.inventory holders whose grant reaches the location.
 */

const SOURCE = 'chemicals'

const db = () => createServiceRoleClient() as any

type Notice = { userId: string; kind: string; dedupeKey: string; title: string; body: string; link: string }

const activeMemberIds = async (organizationId: string, userIds?: string[]) => {
  if (userIds && !userIds.length) return new Set<string>()

  const members = () => db().from('organization_memberships').select('user_id').eq('organization_id', organizationId).eq('is_active', true)

  const { data, error } = userIds
    ? await selectInChunks<{ user_id: string }>(userIds, chunk => members().in('user_id', chunk).order('user_id'))
    : await selectAllPages<{ user_id: string }>((from, to) => members().order('user_id').range(from, to))

  if (error) throw new Error('Unable to load organization members: ' + error.message)

  return new Set<string>((data || []).map((row: any) => row.user_id))
}

/** Queues one notice (deduped on payload.dedupe_key). Returns the id of the event created, or null. */
const queueNotice = async (organizationId: string, resource: { type: string; id: string }, notice: Notice) => {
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

  if (eventError || !event) throw new Error('Unable to queue chemical notice: ' + (eventError?.message || 'no event'))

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
    throw new Error('Unable to queue chemical notice deliveries: ' + deliveryError.message)
  }

  return event.id as string
}

type RightsCache = Map<string, ChemicalRights>
type RightName = 'inventory' | 'approve' | 'manage'

/** Active members with any of the chemical permissions (by role or override), with their rights. */
const chemicalHolders = async (organizationId: string, cache: RightsCache) => {
  const supabase = db()
  const { data: permissions } = await supabase.from('forge_permission_registry').select('id').in('permission_key', ['chemicals.inventory', 'chemicals.approve', 'chemicals.manage'])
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

  return Promise.all(
    candidates.map(async userId => {
      let rights = cache.get(userId)

      if (!rights) {
        rights = await chemicalRights(organizationId, userId, await getEffectiveTenantAccess({ organizationId, userId }))
        cache.set(userId, rights)
      }

      return rights
    })
  )
}

export type ChemicalSubjectKind = 'chemical_sds' | 'chemical_request' | 'container_expiry' | 'container_count' | 'chemical_training'

export type ChemicalNoticeStage = 'expiring' | 'expired' | 'missing' | 'pending'

export type ChemicalDue = {
  subjectKind: ChemicalSubjectKind
  stage: ChemicalNoticeStage
  subjectId: string
  chemicalId: string
  dueOn: string | null

  /** Who gets it: holders of any of these rights; with a location, only grants that reach it. */
  to: RightName[]
  locationId: string | null

  /** chemical_training: the course (the notice log keeps one per person, course and stage). */
  courseId?: string | null
  title: string
  body: string
  link: string
}

const inWords = (left: number) => (left === 0 ? 'today' : left === 1 ? 'tomorrow' : `in ${left} days`)

type DueChemical = { id: string; chemical_number: string; product_name: string; status: string; sds_review_due_on: string | null }
type DueContainer = { id: string; chemical_id: string; location_id: string; area: string; expires_on: string | null; last_counted_on: string | null; created_at: string }

/** What is due a notice today (company date). */
export const chemicalNoticesDue = (
  chemicals: DueChemical[],
  currentSds: Set<string>,
  containers: DueContainer[],
  { today, noticeDays, countDays }: { today: string; noticeDays: number; countDays: number }
): ChemicalDue[] => {
  const due: ChemicalDue[] = []
  const byId = new Map(chemicals.map(chemical => [chemical.id, chemical]))

  for (const chemical of chemicals) {
    const name = chemical.product_name
    const link = `/chemicals/${chemical.id}`
    const base = { subjectId: chemical.id, chemicalId: chemical.id, locationId: null, link }

    if (chemical.status === 'requested') {
      due.push({ ...base, subjectKind: 'chemical_request', stage: 'pending', dueOn: null, to: ['approve'], title: `Chemical request waiting: ${name}`, body: `${chemical.chemical_number} ${name} was requested and is waiting for approval.` })
      continue
    }

    if (chemical.status !== 'approved' && chemical.status !== 'restricted') continue

    if (!currentSds.has(chemical.id)) {
      due.push({ ...base, subjectKind: 'chemical_sds', stage: 'missing', dueOn: null, to: ['manage', 'approve'], title: `No safety data sheet: ${name}`, body: `${chemical.chemical_number} ${name} is approved but has no SDS on file. Add the manufacturer's current SDS.` })
    } else if (chemical.sds_review_due_on) {
      const left = daysBetween(today, chemical.sds_review_due_on)

      if (left <= noticeDays) {
        due.push({
          ...base,
          subjectKind: 'chemical_sds',
          stage: left < 0 ? 'expired' : 'expiring',
          dueOn: chemical.sds_review_due_on,
          to: ['manage', 'approve'],
          title: left < 0 ? `SDS review overdue: ${name}` : `SDS review due: ${name}`,
          body:
            left < 0
              ? `The SDS for ${name} was due for review on ${formatDate(chemical.sds_review_due_on)}. Check it against the manufacturer's latest revision.`
              : `The SDS for ${name} is due for review on ${formatDate(chemical.sds_review_due_on)} (${inWords(left)}).`
        })
      }
    }
  }

  for (const container of containers) {
    const chemical = byId.get(container.chemical_id)
    const name = chemical ? chemical.product_name : 'A chemical'
    const base = { subjectId: container.id, chemicalId: container.chemical_id, locationId: container.location_id, to: ['inventory'] as RightName[], link: `/chemicals/inventory/${container.id}` }

    if (container.expires_on) {
      const left = daysBetween(today, container.expires_on)

      if (left <= noticeDays) {
        due.push({
          ...base,
          subjectKind: 'container_expiry',
          stage: left < 0 ? 'expired' : 'expiring',
          dueOn: container.expires_on,
          title: left < 0 ? `Chemical container expired: ${name}` : `Chemical container expiring: ${name}`,
          body:
            left < 0
              ? `${name} in ${container.area} expired on ${formatDate(container.expires_on)}. Dispose of it or replace it.`
              : `${name} in ${container.area} expires on ${formatDate(container.expires_on)} (${inWords(left)}).`
        })
      }
    }

    const countDue = addDays(container.last_counted_on || String(container.created_at).slice(0, 10), countDays)

    if (countDue < today) {
      due.push({
        ...base,
        subjectKind: 'container_count',
        stage: 'expired',
        dueOn: countDue,
        title: `Chemical container count overdue: ${name}`,
        body: `${name} in ${container.area} was due to be counted on ${formatDate(countDue)}.`
      })
    }
  }

  return due
}

/** Training gaps as notices: one per person, course and stage (missing or expired), whatever the chemicals behind it. */
export const trainingNoticesDue = (gaps: TrainingGap[]): ChemicalDue[] =>
  gaps.map(gap => ({
    subjectKind: 'chemical_training',
    stage: gap.stage,
    subjectId: gap.personnel_id,
    chemicalId: gap.chemical_ids[0] || '',
    dueOn: null,
    to: ['inventory'],
    locationId: gap.location_id,
    courseId: gap.course_id,
    title: `Chemical training ${gap.stage === 'expired' ? 'expired' : 'missing'}: ${gap.person_name}`,
    body: `${gap.person_name} at ${gap.location_name} ${gap.stage === 'expired' ? 'has an expired' : 'has no'} ${gap.course_title}, ${
      gap.hazcom ? 'the HazCom training for everyone where chemicals are in use' : `required where ${gap.chemical_names.join(', ')} ${gap.chemical_names.length === 1 ? 'is' : 'are'} used`
    }.`,
    link: `/chemicals/inventory?location=${gap.location_id}`
  }))

/** Scheduled notices for one organization. */
export const queueChemicalNotices = async (organizationId: string, now = new Date()) => {
  const supabase = db()
  const [settings, timeZone] = await Promise.all([loadChemicalSettings(organizationId), companyTimeZone(organizationId)])
  const today = todayIn(timeZone, now)

  const [chemicals, sds, containers] = await Promise.all([
    fetchAllRows(
      () => supabase.from('forge_chemicals').select('id, chemical_number, product_name, status, sds_review_due_on').eq('organization_id', organizationId).in('status', ['requested', 'approved', 'restricted']).order('id'),
      'Unable to load chemicals'
    ),
    fetchAllRows(() => supabase.from('forge_chemical_sds').select('chemical_id').eq('organization_id', organizationId).eq('is_current', true).order('id'), 'Unable to load SDS'),
    fetchAllRows(
      () => supabase.from('forge_chemical_containers').select('id, chemical_id, location_id, area, expires_on, last_counted_on, created_at').eq('organization_id', organizationId).eq('status', 'in_use').order('id'),
      'Unable to load containers'
    )
  ])

  const due = [
    ...chemicalNoticesDue(chemicals as DueChemical[], new Set((sds as any[]).map(row => row.chemical_id)), containers as DueContainer[], {
      today,
      noticeDays: settings.expiry_notice_days,
      countDays: settings.inventory_count_days
    }),
    ...trainingNoticesDue(await trainingGapsFromDb(organizationId))
  ]

  if (!due.length) return { due: 0, sent: 0, queued: 0 }

  const holders = await chemicalHolders(organizationId, new Map())
  let sent = 0
  let queued = 0
  const failures: string[] = []

  for (const item of due) {
    try {
      const recipients = holders.filter(rights => item.to.some(name => (item.locationId ? covers(rights[name], item.locationId) : Boolean(rights[name])))).map(rights => rights.userId)
      let any = false

      for (const userId of recipients) {
        // Claim the notice for this person first: one already logged (an earlier or parallel run) is skipped.
        const { data: claimed, error: claimError } = await supabase
          .from('forge_chemical_notice_log')
          .upsert(
            { organization_id: organizationId, subject_kind: item.subjectKind, subject_id: item.subjectId, due_on: item.dueOn, stage: item.stage, recipient_user_id: userId, course_id: item.courseId || null },
            { onConflict: 'subject_kind,subject_id,due_on,stage,recipient_user_id,course_id', ignoreDuplicates: true }
          )
          .select('id')

        if (claimError) {
          failures.push(claimError.message)
          continue
        }

        if (!claimed?.length) continue

        try {
          const resourceType = item.subjectKind.startsWith('container') ? 'chemical_container' : item.subjectKind === 'chemical_training' ? 'personnel' : 'chemical'

          const created = await queueNotice(organizationId, { type: resourceType, id: item.subjectId }, {
            userId,
            kind: `${item.subjectKind}_${item.stage}`,
            dedupeKey: `${item.subjectKind}-${item.stage}:${item.subjectId}:${item.dueOn || 'none'}:${userId}${item.courseId ? ':' + item.courseId : ''}`,
            title: item.title,
            body: item.body,
            link: item.link
          })

          if (created) {
            queued += 1
            any = true
          }
        } catch (failure) {
          await supabase.from('forge_chemical_notice_log').delete().eq('id', claimed[0].id)
          throw failure
        }
      }

      if (any) sent += 1
    } catch (failure) {
      console.error('[chemicals] scheduled notice', item.subjectKind, item.subjectId, (failure as Error).message)
      failures.push((failure as Error).message)
    }
  }

  return { due: due.length, sent, queued, ...(failures.length ? { failures: failures.length } : {}) }
}

/** The scheduled job: every organization with chemicals and Chemical Safety turned on. */
export const runChemicalCron = async ({ now = new Date() }: { now?: Date } = {}) => {
  const { data, error } = await selectAllPages((from, to) => db().from('forge_chemicals').select('organization_id').order('organization_id').order('id').range(from, to))

  if (error) throw new Error('Unable to load chemical organizations: ' + error.message)

  const organizationIds = [...new Set<string>(((data || []) as any[]).map(row => row.organization_id))]
  const results = []

  for (const organizationId of organizationIds) {
    try {
      if (!(await isTenantFeatureAvailable({ organizationId, featureKey: 'chemical_safety' }))) {
        results.push({ organizationId, skipped: 'Chemical Safety is not turned on.' })
        continue
      }

      results.push({ organizationId, ...(await queueChemicalNotices(organizationId, now)) })
    } catch (failure) {
      console.error('[chemicals] cron', organizationId, (failure as Error).message)
      results.push({ organizationId, error: (failure as Error).message })
    }
  }

  return { checked: organizationIds.length, results }
}
