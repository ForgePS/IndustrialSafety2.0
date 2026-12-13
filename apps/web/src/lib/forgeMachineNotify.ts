import { createServiceRoleClient } from '@repo/supabase/server'

import { getEffectiveTenantAccess } from '@/lib/forgeEffectiveAccess'
import { isTenantFeatureAvailable } from '@/lib/forgeFeatureAvailability'
import { fetchAllRows } from '@/lib/forgeFetchAll'
import { selectAllPages, selectInChunks } from '@/lib/forgeInChunks'
import { companyTimeZone, covers, loadMachineSettings, lotoProceduresForAssets, machineRights } from '@/lib/forgeMachineAccess'
import { daysBetween, formatDate, intervalDays, periodicDue, todayIn } from '@/lib/forgeMachineRules'

/**
 * Port slice 21: machine safety reminders through the shared notification service (forge_notification_events plus an
 * in-app delivery and a pending email delivery that the outbox drain at /api/helpdesk/cron sends), same shape as
 * forgeCraneNotify.ts. Scheduled only (runMachineCron), each to the people with machines.manage at the machine's
 * location, once per subject, stage, due date and person (forge_machine_notice_log):
 *
 * - periodic inspection due within the reminder window (expiring) or overdue (expired);
 * - guarding risk assessment review due (expiring), overdue (expired) or never done (missing);
 * - a machine with hazardous energy and no approved LOTO procedure (machine_loto, missing), when the company requires one.
 *
 * A "missing" notice has no real due date. The notice log's unique key includes due_on, and Postgres treats nulls as
 * distinct, so a null due_on would never dedupe: the machine's created date stands in for it.
 */

const SOURCE = 'machines'

const db = () => createServiceRoleClient() as any

type Notice = { userId: string; kind: string; dedupeKey: string; title: string; body: string; link: string }

const machinePath = (id: string) => `/machines/${id}`

const activeMemberIds = async (organizationId: string, userIds?: string[]) => {
  if (userIds && !userIds.length) return new Set<string>()

  const query = () => db().from('organization_memberships').select('user_id').eq('organization_id', organizationId).eq('is_active', true)
  const { data, error } = userIds
    ? await selectInChunks<any>(userIds, chunk => query().in('user_id', chunk).order('user_id'))
    : await selectAllPages<any>((from, to) => query().order('user_id').range(from, to))

  if (error) throw new Error('Unable to load organization members: ' + error.message)

  return new Set<string>((data || []).map((row: any) => row.user_id))
}

/** Queues each notice once (deduped on payload.dedupe_key). Returns the ids of the events created. */
const queueNotices = async (organizationId: string, resource: { type: string; id: string }, notices: Notice[]) => {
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
        actor_user_id: null,
        title: notice.title.slice(0, 200),
        body: notice.body.slice(0, 2000),
        payload: { kind: notice.kind, dedupe_key: notice.dedupeKey, recipient_user_id: notice.userId }
      })
      .select('id')
      .single()

    if (eventError || !event) throw new Error('Unable to queue machine notice: ' + (eventError?.message || 'no event'))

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
      throw new Error('Unable to queue machine notice deliveries: ' + deliveryError.message)
    }

    created.push(event.id)
  }

  return created
}

type RightsCache = Map<string, Awaited<ReturnType<typeof machineRights>>>

/** Active members holding machines.manage whose grant reaches the location (a null location: company-wide grants only). */
export const machineManagersAt = async (organizationId: string, locationId: string | null, cache?: RightsCache) => {
  const supabase = db()
  const { data: permissions } = await supabase.from('forge_permission_registry').select('id').eq('permission_key', 'machines.manage')
  const permissionIds = (permissions || []).map((row: any) => row.id)

  if (!permissionIds.length) return []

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

  const candidates = [...(await activeMemberIds(organizationId, [...new Set<string>([...(roleUsers || []), ...(overrides || [])].map((row: any) => row.user_id))]))]

  const checked = await Promise.all(
    candidates.map(async userId => {
      let rights = cache?.get(userId)

      if (!rights) {
        rights = await machineRights(organizationId, userId, await getEffectiveTenantAccess({ organizationId, userId }))
        cache?.set(userId, rights)
      }

      return covers(rights.manage, locationId) ? userId : null
    })
  )

  return checked.filter((userId): userId is string => Boolean(userId))
}

export type MachineSubjectKind = 'machine_inspection' | 'machine_assessment' | 'machine_loto'

export type MachineNoticeStage = 'expiring' | 'expired' | 'missing'

export type MachineDue = {
  subjectKind: MachineSubjectKind
  stage: MachineNoticeStage
  machineId: string
  dueOn: string
  locationId: string | null
  title: string
  body: string
}

const inWords = (left: number) => (left === 0 ? 'today' : left === 1 ? 'tomorrow' : `in ${left} days`)

type DueMachine = {
  id: string
  asset_id: string
  machine_type: string
  energy_sources: string[] | null
  inspection_interval_days: number | null
  last_periodic_on: string | null
  assessment_due_on: string | null
  created_at: string
  forge_assets: { asset_number: string | null; name: string | null; location_id: string | null; status: string | null; retired_at: string | null } | null
}

/** What is due a notice today (company date): the window is noticeDays before the due date, then overdue. */
export const machineNoticesDue = (
  machines: DueMachine[],
  approvedLotoAssets: Set<string>,
  { today, noticeDays, companyDays, requireLoto }: { today: string; noticeDays: number; companyDays: number; requireLoto: boolean }
): MachineDue[] => {
  const due: MachineDue[] = []

  for (const machine of machines) {
    const asset = machine.forge_assets

    if (!asset || asset.retired_at || asset.status === 'retired') continue
    const name = `${asset.asset_number || ''} ${asset.name || ''}`.trim() || 'Machine'
    const created = String(machine.created_at || today).slice(0, 10)
    const base = { machineId: machine.id, locationId: asset.location_id || null }

    const periodic = periodicDue(machine.last_periodic_on, intervalDays(machine.machine_type, machine.inspection_interval_days, companyDays), today, noticeDays)

    if (periodic.dueOn && periodic.standing !== 'current' && periodic.daysLeft !== null) {
      const overdue = periodic.daysLeft < 0

      due.push({
        ...base,
        subjectKind: 'machine_inspection',
        stage: overdue ? 'expired' : 'expiring',
        dueOn: periodic.dueOn,
        title: overdue ? `Machine periodic inspection overdue: ${name}` : `Machine periodic inspection due: ${name}`,
        body: overdue
          ? `${name}'s periodic inspection was due on ${formatDate(periodic.dueOn)}. Inspect the machine and its safeguards.`
          : `${name}'s periodic inspection is due on ${formatDate(periodic.dueOn)} (${inWords(periodic.daysLeft)}).`
      })
    }

    if (!machine.assessment_due_on) {
      due.push({
        ...base,
        subjectKind: 'machine_assessment',
        stage: 'missing',
        dueOn: created,
        title: `No guarding risk assessment: ${name}`,
        body: `${name} has no completed guarding risk assessment. Assess its hazards and safeguards.`
      })
    } else {
      const left = daysBetween(today, machine.assessment_due_on)

      if (left <= noticeDays) {
        due.push({
          ...base,
          subjectKind: 'machine_assessment',
          stage: left < 0 ? 'expired' : 'expiring',
          dueOn: machine.assessment_due_on,
          title: left < 0 ? `Guarding risk assessment overdue for review: ${name}` : `Guarding risk assessment review due: ${name}`,
          body:
            left < 0
              ? `${name}'s guarding risk assessment was due for review on ${formatDate(machine.assessment_due_on)}.`
              : `${name}'s guarding risk assessment is due for review on ${formatDate(machine.assessment_due_on)} (${inWords(left)}).`
        })
      }
    }

    if (requireLoto && (machine.energy_sources || []).length > 0 && !approvedLotoAssets.has(machine.asset_id)) {
      due.push({
        ...base,
        subjectKind: 'machine_loto',
        stage: 'missing',
        dueOn: created,
        title: `No approved LOTO procedure: ${name}`,
        body: `${name} has hazardous energy but no approved LOTO procedure. Write one before servicing the machine.`
      })
    }
  }

  return due
}

/** Scheduled notices for one organization. */
export const queueMachineNotices = async (organizationId: string, now = new Date()) => {
  const supabase = db()
  const [settings, timeZone] = await Promise.all([loadMachineSettings(organizationId), companyTimeZone(organizationId)])
  const today = todayIn(timeZone, now)

  const machines = (await fetchAllRows(
    () =>
      supabase
        .from('forge_machines')
        .select(
          'id, asset_id, machine_type, energy_sources, inspection_interval_days, last_periodic_on, assessment_due_on, created_at, forge_assets!inner(asset_number, name, location_id, status, retired_at)'
        )
        .eq('organization_id', organizationId)
        .is('forge_assets.retired_at', null)
        .order('id'),
    'Unable to load machines'
  )) as DueMachine[]

  const loto = settings.require_loto_procedure ? await lotoProceduresForAssets(
    organizationId,
    machines.map(machine => machine.asset_id)
  ) : []

  const approved = new Set(loto.filter(row => row.status === 'approved').map(row => row.asset_id))

  const due = machineNoticesDue(machines, approved, {
    today,
    noticeDays: settings.expiry_notice_days,
    companyDays: settings.periodic_inspection_days,
    requireLoto: settings.require_loto_procedure
  })

  if (!due.length) return { due: 0, sent: 0, queued: 0 }

  const rightsCache: RightsCache = new Map()
  const holders = new Map<string, string[]>()
  let sent = 0
  let queued = 0
  const failures: string[] = []

  for (const item of due) {
    try {
      const key = item.locationId || 'none'

      if (!holders.has(key)) holders.set(key, await machineManagersAt(organizationId, item.locationId, rightsCache))

      let any = false

      for (const userId of holders.get(key) || []) {
        // Claim the notice for this person first: one already logged (an earlier or parallel run) is skipped.
        const { data: claimed, error: claimError } = await supabase
          .from('forge_machine_notice_log')
          .upsert(
            { organization_id: organizationId, subject_kind: item.subjectKind, subject_id: item.machineId, due_on: item.dueOn, stage: item.stage, recipient_user_id: userId },
            { onConflict: 'subject_kind,subject_id,due_on,stage,recipient_user_id', ignoreDuplicates: true }
          )
          .select('id')

        if (claimError) {
          failures.push(claimError.message)
          continue
        }

        if (!claimed?.length) continue

        try {
          const created = await queueNotices(organizationId, { type: 'machine', id: item.machineId }, [
            {
              userId,
              kind: `${item.subjectKind}_${item.stage}`,
              dedupeKey: `${item.subjectKind}-${item.stage}:${item.machineId}:${item.dueOn}:${userId}`,
              title: item.title,
              body: item.body,
              link: machinePath(item.machineId)
            }
          ])

          queued += created.length
          any = true
        } catch (failure) {
          await supabase.from('forge_machine_notice_log').delete().eq('id', claimed[0].id)
          throw failure
        }
      }

      if (any) sent += 1
    } catch (failure) {
      console.error('[machines] scheduled notice', item.subjectKind, item.machineId, (failure as Error).message)
      failures.push((failure as Error).message)
    }
  }

  return { due: due.length, sent, queued, ...(failures.length ? { failures: failures.length } : {}) }
}

/** The scheduled job: every organization with machines and Machine Safety turned on. */
export const runMachineCron = async ({ now = new Date() }: { now?: Date } = {}) => {
  // .limit() can't pass max_rows (1,000), so every company's rows are read page by page.
  const { data, error } = await selectAllPages<any>((from, to) => db().from('forge_machines').select('organization_id').order('id').range(from, to))

  if (error) throw new Error('Unable to load machine organizations: ' + error.message)

  const organizationIds = [...new Set<string>(((data || []) as any[]).map(row => row.organization_id))]
  const results = []

  for (const organizationId of organizationIds) {
    try {
      if (!(await isTenantFeatureAvailable({ organizationId, featureKey: 'machine_safety' }))) {
        results.push({ organizationId, skipped: 'Machine Safety is not turned on.' })
        continue
      }

      results.push({ organizationId, ...(await queueMachineNotices(organizationId, now)) })
    } catch (failure) {
      console.error('[machines] cron', organizationId, (failure as Error).message)
      results.push({ organizationId, error: (failure as Error).message })
    }
  }

  return { checked: organizationIds.length, results }
}
