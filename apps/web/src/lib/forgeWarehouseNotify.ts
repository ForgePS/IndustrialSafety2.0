import { createServiceRoleClient } from '@repo/supabase/server'

import { getEffectiveTenantAccess } from '@/lib/forgeEffectiveAccess'
import { isTenantFeatureAvailable } from '@/lib/forgeFeatureAvailability'
import { fetchAllRows } from '@/lib/forgeFetchAll'
import { fetchInChunks, selectAllPages, selectInChunks } from '@/lib/forgeInChunks'
import { companyTimeZone, covers, loadWarehouseSettings, warehouseRights } from '@/lib/forgeWarehouseAccess'
import type { WarehouseRights } from '@/lib/forgeWarehouseAccess'
import { COMPONENT_LABELS, daysBetween, formatDate, todayIn, UNSAFE_DOCK_HOURS } from '@/lib/forgeWarehouseRules'
import type { Component } from '@/lib/forgeWarehouseRules'

/**
 * Port slice 24: warehouse safety reminders through the shared notification service (forge_notification_events plus an
 * in-app delivery and a pending email delivery that the outbox drain at /api/helpdesk/cron sends), same shape as
 * forgeChemicalNotify.ts. Scheduled only (runWarehouseCron), once per subject, stage, due date and person
 * (forge_warehouse_notice_log, whose key treats a null due date as equal):
 *
 * - a rack's internal or expert inspection due within the reminder window (rack_internal / rack_expert, due_soon) or
 *   overdue (overdue): to warehouse.inspect holders whose grant reaches the rack's location;
 * - open red damage not offloaded (rack_damage, open) and amber damage past its repair date (rack_damage, overdue): to
 *   warehouse.manage holders at the location;
 * - an unsafe dock check not released after UNSAFE_DOCK_HOURS (dock_unsafe, open): to warehouse.inspect holders at the
 *   dock's location.
 */

const SOURCE = 'warehouse'

const db = () => createServiceRoleClient() as any

type RightName = 'inspect' | 'manage'

export type WarehouseSubjectKind = 'rack_internal' | 'rack_expert' | 'rack_damage' | 'dock_unsafe'

export type WarehouseNoticeStage = 'due_soon' | 'overdue' | 'open'

export type WarehouseDue = {
  subjectKind: WarehouseSubjectKind
  stage: WarehouseNoticeStage
  subjectId: string
  dueOn: string | null
  to: RightName
  locationId: string
  resource: { type: string; id: string }
  title: string
  body: string
  link: string
}

type DueRack = { rack_id: string; location_id: string; rack_number: string; label: string; internal_due_on: string; expert_due_on: string }
type DueDamage = { id: string; rack_id: string; severity: string; component: string; bay: string | null; level: string | null; repair_due_on: string | null; offloaded_at: string | null; reported_on: string }
type DueCheck = { id: string; dock_id: string; check_number: string; trailer_number: string; checked_at: string; result: string; released_at: string | null }
type DueDock = { id: string; location_id: string; door_number: string }

const inWords = (left: number) => (left === 0 ? 'today' : left === 1 ? 'tomorrow' : `in ${left} days`)

/** What is due a notice now (company date for racks and damage, clock time for docks). */
export const warehouseNoticesDue = (
  racks: DueRack[],
  damage: DueDamage[],
  docks: DueDock[],
  checks: DueCheck[],
  { today, reminderDays, now }: { today: string; reminderDays: number; now: Date }
): WarehouseDue[] => {
  const due: WarehouseDue[] = []
  const rackById = new Map(racks.map(rack => [rack.rack_id, rack]))
  const dockById = new Map(docks.map(dock => [dock.id, dock]))

  for (const rack of racks) {
    const name = `${rack.rack_number} ${rack.label}`

    for (const [kind, dueOn, word] of [
      ['rack_internal', rack.internal_due_on, 'Internal'],
      ['rack_expert', rack.expert_due_on, 'Expert']
    ] as const) {
      if (!dueOn) continue
      const left = daysBetween(today, dueOn)

      if (left > reminderDays) continue
      due.push({
        subjectKind: kind,
        stage: left < 0 ? 'overdue' : 'due_soon',
        subjectId: rack.rack_id,
        dueOn,
        to: 'inspect',
        locationId: rack.location_id,
        resource: { type: 'warehouse_rack', id: rack.rack_id },
        title: left < 0 ? `${word} rack inspection overdue: ${name}` : `${word} rack inspection due: ${name}`,
        body: left < 0 ? `The ${word.toLowerCase()} inspection of rack ${name} was due on ${formatDate(dueOn)}.` : `The ${word.toLowerCase()} inspection of rack ${name} is due on ${formatDate(dueOn)} (${inWords(left)}).`,
        link: `/warehouse/racks/${rack.rack_id}`
      })
    }
  }

  for (const item of damage) {
    const rack = rackById.get(item.rack_id)

    if (!rack) continue
    const part = `${COMPONENT_LABELS[item.component as Component] || item.component}${item.bay ? ', bay ' + item.bay : ''}${item.level ? ', level ' + item.level : ''}`
    const base = { subjectKind: 'rack_damage' as const, subjectId: item.id, to: 'manage' as const, locationId: rack.location_id, resource: { type: 'warehouse_rack', id: rack.rack_id }, link: `/warehouse/racks/${rack.rack_id}#damage-${item.id}` }

    if (item.severity === 'red' && !item.offloaded_at) {
      due.push({
        ...base,
        stage: 'open',
        dueOn: item.reported_on,
        title: `Red rack damage not offloaded: ${rack.rack_number}`,
        body: `Red damage on rack ${rack.rack_number} ${rack.label} (${part}) was reported on ${formatDate(item.reported_on)}. Offload and isolate the bays now.`
      })
    } else if (item.severity === 'amber' && item.repair_due_on && item.repair_due_on < today) {
      due.push({
        ...base,
        stage: 'overdue',
        dueOn: item.repair_due_on,
        title: `Amber rack damage past its repair date: ${rack.rack_number}`,
        body: `Amber damage on rack ${rack.rack_number} ${rack.label} (${part}) was due to be repaired by ${formatDate(item.repair_due_on)}. Repair it or treat it as red.`
      })
    }
  }

  for (const check of checks) {
    const dock = dockById.get(check.dock_id)

    if (!dock || check.result !== 'unsafe' || check.released_at) continue
    if (now.getTime() - Date.parse(check.checked_at) < UNSAFE_DOCK_HOURS * 3600_000) continue
    due.push({
      subjectKind: 'dock_unsafe',
      stage: 'open',
      subjectId: check.id,
      dueOn: null,
      to: 'inspect',
      locationId: dock.location_id,
      resource: { type: 'warehouse_dock_check', id: check.id },
      title: `Unsafe trailer still at door ${dock.door_number}`,
      body: `Dock check ${check.check_number} found trailer ${check.trailer_number} at door ${dock.door_number} unsafe more than ${UNSAFE_DOCK_HOURS} hours ago and it hasn't been released. Fix the problems or release the trailer.`,
      link: `/warehouse/docks/${dock.id}#check-${check.id}`
    })
  }

  return due
}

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

  if (eventError || !event) throw new Error('Unable to queue warehouse notice: ' + (eventError?.message || 'no event'))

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
    throw new Error('Unable to queue warehouse notice deliveries: ' + deliveryError.message)
  }

  return event.id as string
}

/** Active members holding warehouse.inspect or warehouse.manage (by role or override), with their rights per location. */
const warehouseHolders = async (organizationId: string) => {
  const supabase = db()
  const { data: permissions } = await supabase.from('forge_permission_registry').select('id').in('permission_key', ['warehouse.inspect', 'warehouse.manage'])
  const permissionIds = (permissions || []).map((row: any) => row.id)

  if (!permissionIds.length) return [] as WarehouseRights[]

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

  return Promise.all((members as any[]).map(async row => warehouseRights(organizationId, row.user_id, await getEffectiveTenantAccess({ organizationId, userId: row.user_id }))))
}

/** Scheduled notices for one organization. */
export const queueWarehouseNotices = async (organizationId: string, now = new Date()) => {
  const supabase = db()
  const [settings, timeZone] = await Promise.all([loadWarehouseSettings(organizationId), companyTimeZone(organizationId)])
  const today = todayIn(timeZone, now)

  const [standing, racks, damage, docks, checks] = await Promise.all([
    supabase.rpc('forge_warehouse_rack_standing', { p_organization_id: organizationId, p_rack_id: null }),
    fetchAllRows(() => supabase.from('forge_warehouse_racks').select('id, rack_number, label, location_id').eq('organization_id', organizationId).neq('status', 'removed').order('id'), 'Unable to load racks'),
    fetchAllRows(
      () =>
        supabase
          .from('forge_warehouse_rack_damage')
          .select('id, rack_id, severity, component, bay, level, repair_due_on, offloaded_at, reported_on')
          .eq('organization_id', organizationId)
          .eq('status', 'open')
          .in('severity', ['amber', 'red'])
          .order('id'),
      'Unable to load rack damage'
    ),
    fetchAllRows(() => supabase.from('forge_warehouse_docks').select('id, location_id, door_number').eq('organization_id', organizationId).is('archived_at', null).order('id'), 'Unable to load docks'),
    fetchAllRows(
      () =>
        supabase
          .from('forge_warehouse_dock_checks')
          .select('id, dock_id, check_number, trailer_number, checked_at, result, released_at')
          .eq('organization_id', organizationId)
          .eq('result', 'unsafe')
          .is('released_at', null)
          .order('id'),
      'Unable to load dock checks'
    )
  ])

  if (standing.error) throw new Error('Unable to load rack standing: ' + standing.error.message)
  const rackInfo = new Map<string, any>((racks as any[]).map(rack => [rack.id, rack]))

  const dueRacks: DueRack[] = ((standing.data || []) as any[])
    .filter(row => rackInfo.has(row.rack_id))
    .map(row => ({ ...row, rack_number: rackInfo.get(row.rack_id).rack_number, label: rackInfo.get(row.rack_id).label }))

  const due = warehouseNoticesDue(dueRacks, damage as DueDamage[], docks as DueDock[], checks as DueCheck[], { today, reminderDays: settings.reminder_days, now })

  if (!due.length) return { due: 0, sent: 0, queued: 0 }

  const holders = await warehouseHolders(organizationId)
  let sent = 0
  let queued = 0
  const failures: string[] = []

  for (const item of due) {
    try {
      const recipients = holders.filter(rights => covers(rights[item.to], item.locationId)).map(rights => rights.userId)
      let any = false

      for (const userId of recipients) {
        // Claim the notice for this person first: one already logged (an earlier or parallel run) is skipped.
        const { data: claimed, error: claimError } = await supabase
          .from('forge_warehouse_notice_log')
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
          const created = await queueNotice(organizationId, item.resource, {
            userId,
            kind: `${item.subjectKind}_${item.stage}`,
            dedupeKey: `${item.subjectKind}-${item.stage}:${item.subjectId}:${item.dueOn || 'none'}:${userId}`,
            title: item.title,
            body: item.body,
            link: item.link
          })

          if (created) {
            queued += 1
            any = true
            await supabase.from('forge_warehouse_notice_log').update({ notification_event_id: created }).eq('id', claimed[0].id)
          }
        } catch (failure) {
          await supabase.from('forge_warehouse_notice_log').delete().eq('id', claimed[0].id)
          throw failure
        }
      }

      if (any) sent += 1
    } catch (failure) {
      console.error('[warehouse] scheduled notice', item.subjectKind, item.subjectId, (failure as Error).message)
      failures.push((failure as Error).message)
    }
  }

  return { due: due.length, sent, queued, ...(failures.length ? { failures: failures.length } : {}) }
}

/** The scheduled job: every organization with racks or docks and Warehouse Safety turned on. */
export const runWarehouseCron = async ({ now = new Date() }: { now?: Date } = {}) => {
  const [racks, docks] = await Promise.all([
    selectAllPages<any>((from, to) => db().from('forge_warehouse_racks').select('organization_id').order('id').range(from, to)),
    selectAllPages<any>((from, to) => db().from('forge_warehouse_docks').select('organization_id').order('id').range(from, to))
  ])

  if (racks.error || docks.error) throw new Error('Unable to load warehouse organizations: ' + (racks.error || docks.error)!.message)

  const organizationIds = [...new Set<string>([...(racks.data || []), ...(docks.data || [])].map((row: any) => row.organization_id))]
  const results = []

  for (const organizationId of organizationIds) {
    try {
      if (!(await isTenantFeatureAvailable({ organizationId, featureKey: 'warehouse_safety' }))) {
        results.push({ organizationId, skipped: 'Warehouse Safety is not turned on.' })
        continue
      }

      results.push({ organizationId, ...(await queueWarehouseNotices(organizationId, now)) })
    } catch (failure) {
      console.error('[warehouse] cron', organizationId, (failure as Error).message)
      results.push({ organizationId, error: (failure as Error).message })
    }
  }

  return { checked: organizationIds.length, results }
}
