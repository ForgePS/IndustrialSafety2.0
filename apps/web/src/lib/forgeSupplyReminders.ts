import { createServiceRoleClient } from '@repo/supabase/server'

import { getEffectiveTenantAccess } from '@/lib/forgeEffectiveAccess'
import { isTenantFeatureAvailable } from '@/lib/forgeFeatureAvailability'
import { fetchAllRows } from '@/lib/forgeFetchAll'
import { chunk, fetchInChunks, selectAllPages, selectInChunks } from '@/lib/forgeInChunks'
import { nextScheduleRun, type ScheduleTiming } from '@/lib/forgeReportRules'
import {
  companyTimeZone,
  covers,
  loadSupplySettings,
  lowStock,
  nameMaps,
  supplyRights,
  SUPPLY_KEYS,
  type SupplyRights
} from '@/lib/forgeSupplyAccess'
import { REMINDER_RIGHT, reminderDigest, reminderKey, type Reminder } from '@/lib/forgeSupplyReportRules'
import { addDays, formatDate, formatQuantity, todayIn } from '@/lib/forgeSupplyRules'

/**
 * Port slice 28d: Safety Supplies reminders and the monthly department report.
 *
 * Reminders (1.0 showed these only on its dashboard): once a day, each person with a supplies right gets one digest of
 * what is new for the locations their grants reach, through the shared notification service (an in-app delivery and a
 * pending email delivery that the outbox drain sends):
 *
 * - low or out of stock lines (supplies.stock), cleared when restocked so the next shortage is reminded again;
 * - lots expiring within the expiry warning window, or expired (supplies.stock);
 * - PPE due for replacement within ppe_replacement_warning_days, or overdue (supplies.issue);
 * - serialized units due for inspection and kits due for a check within inspection_warning_days (supplies.inspect).
 *
 * forge_supply_notice_log keeps what each person was told, per subject, stage and due date, so nothing is repeated.
 *
 * The monthly report is 1.0's "Monthly Safety Supplies by Department" email: a company-shared saved report of
 * supplies.department_usage for last month, scheduled on the 1st at 8:00 company time, to the people holding
 * supplies.manage. The settings page turns it on and off; recipients can be changed on the saved report.
 */

const db = () => createServiceRoleClient() as any

const SOURCE = 'safety_supplies'
const MONTHLY_NAME = 'Monthly Safety Supplies by Department'
const MAX_RECIPIENTS = 25

const activeMembers = async (organizationId: string, userIds: string[]) => {
  const ids = [...new Set(userIds.filter(Boolean))]

  if (!ids.length) return [] as string[]

  const data = await fetchInChunks(
    ids,
    slice =>
      db()
        .from('organization_memberships')
        .select('user_id')
        .eq('organization_id', organizationId)
        .eq('is_active', true)
        .in('user_id', slice)
        .order('user_id'),
    'Unable to load organization members'
  )

  return (data as any[]).map(row => row.user_id as string)
}

/** Active members holding any of the given supplies permissions, with their supplies rights. */
const supplyHolders = async (organizationId: string, keys: string[] = Object.values(SUPPLY_KEYS)) => {
  const supabase = db()
  const { data: permissions } = await supabase.from('forge_permission_registry').select('id').in('permission_key', keys)
  const permissionIds = ((permissions || []) as any[]).map(row => row.id)

  if (!permissionIds.length) return [] as SupplyRights[]

  // Role grants are read for every company's roles, so they and the role and override holders are read page by page.
  const [{ data: grants }, { data: overrides }] = await Promise.all([
    selectAllPages<any>((from, to) =>
      supabase
        .from('forge_tenant_role_permissions')
        .select('role_id')
        .in('permission_id', permissionIds)
        .eq('allowed', true)
        .order('role_id')
        .order('permission_id')
        .range(from, to)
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

  const roleIds = [...new Set<string>(((grants || []) as any[]).map(row => row.role_id))]

  const { data: roleUsers } = await selectInChunks<any>(roleIds, slice =>
    supabase
      .from('forge_tenant_user_roles')
      .select('user_id')
      .eq('organization_id', organizationId)
      .in('role_id', slice)
      .order('user_id')
      .order('role_id')
  )

  const members = await activeMembers(
    organizationId,
    [...((roleUsers || []) as any[]), ...((overrides || []) as any[])].map(row => row.user_id)
  )

  return Promise.all(
    members.map(async userId =>
      supplyRights(organizationId, userId, await getEffectiveTenantAccess({ organizationId, userId }))
    )
  )
}

// ---------------------------------------------------------------------------
// Monthly department report
// ---------------------------------------------------------------------------

/**
 * Turns the monthly department report on or off. On: the saved report and its schedule are created the first time
 * (owned by the person turning it on) and enabled after that, keeping any recipients chosen since. Off: the schedule is
 * paused. Returns the saved report id for the settings row.
 */
export const syncMonthlyDepartmentReport = async ({
  organizationId,
  userId,
  enabled,
  savedReportId
}: {
  organizationId: string
  userId: string
  enabled: boolean
  savedReportId: string | null
}): Promise<{ savedReportId: string | null; error?: string }> => {
  const supabase = db()

  const { data: existing } = savedReportId
    ? await supabase
        .from('forge_saved_reports')
        .select('id')
        .eq('organization_id', organizationId)
        .eq('id', savedReportId)
        .is('archived_at', null)
        .maybeSingle()
    : { data: null }

  if (!enabled) {
    if (existing) {
      await supabase
        .from('forge_report_schedules')
        .update({ enabled: false, updated_at: new Date().toISOString() })
        .eq('saved_report_id', existing.id)
    }

    return { savedReportId: existing?.id ?? null }
  }

  const timing: ScheduleTiming = {
    frequency: 'monthly',
    hour: 8,
    weekday: 1,
    monthday: 1,
    timezone: await companyTimeZone(organizationId)
  }

  const nextRun = nextScheduleRun(timing, new Date()).toISOString()
  let reportId = existing?.id as string | undefined

  if (!reportId) {
    const { data, error } = await supabase
      .from('forge_saved_reports')
      .insert({
        organization_id: organizationId,
        owner_user_id: userId,
        report_key: 'supplies.department_usage',
        name: MONTHLY_NAME,
        description: 'Last month’s issued, returned and moved supplies by department. Sent on the 1st of each month.',
        params: { preset: 'last_month' },
        visibility: 'organization'
      })
      .select('id')
      .single()

    if (error || !data) return { savedReportId: null, error: 'The monthly report could not be set up.' }
    reportId = data.id as string
  }

  const { data: schedule } = await supabase
    .from('forge_report_schedules')
    .select('id, enabled')
    .eq('saved_report_id', reportId)
    .maybeSingle()

  // Already on: leave its next run alone, so saving other settings never skips a run that is due.
  if (schedule?.enabled) return { savedReportId: reportId }

  if (schedule) {
    const { error } = await supabase
      .from('forge_report_schedules')
      .update({ enabled: true, next_run_at: nextRun, updated_at: new Date().toISOString() })
      .eq('id', schedule.id)

    if (error) return { savedReportId: reportId, error: 'The monthly report could not be turned on.' }

    return { savedReportId: reportId }
  }

  const { data: created, error: scheduleError } = await supabase
    .from('forge_report_schedules')
    .insert({
      ...timing,
      organization_id: organizationId,
      saved_report_id: reportId,
      created_by: userId,
      enabled: true,
      next_run_at: nextRun
    })
    .select('id')
    .single()

  if (scheduleError || !created) return { savedReportId: reportId, error: 'The monthly report could not be scheduled.' }

  // 1.0 sent it to safety directors; here, to everyone who manages supplies (and whoever turned it on).
  const managers = (await supplyHolders(organizationId, [SUPPLY_KEYS.manage]))
    .filter(rights => rights.manage)
    .map(rights => rights.userId)

  const recipients = [...new Set([userId, ...managers])].slice(0, MAX_RECIPIENTS)

  const { error: recipientError } = await supabase
    .from('forge_report_schedule_recipients')
    .insert(
      recipients.map(recipient => ({ schedule_id: created.id, organization_id: organizationId, user_id: recipient }))
    )

  if (recipientError) return { savedReportId: reportId, error: 'The monthly report recipients could not be saved.' }

  return { savedReportId: reportId }
}

// ---------------------------------------------------------------------------
// Reminders
// ---------------------------------------------------------------------------

/** Everything due for one company today, before it is split per person. */
export const dueReminders = async (organizationId: string, today: string) => {
  const settings = await loadSupplySettings(organizationId)
  const maps = await nameMaps(organizationId)
  const reminders: Reminder[] = []

  const itemText = (itemId: string, variantId: string | null) => {
    const item = maps.items.get(itemId)
    const size = variantId ? maps.variants.get(variantId) : null

    return `${item?.name ?? 'Item'}${size ? ` (${size})` : ''}`
  }

  for (const row of await lowStock(organizationId, { locations: null })) {
    const out = row.available <= 0

    reminders.push({
      kind: 'stock',
      subjectId: row.stock_id,
      stage: out ? 'out' : 'low',
      dueKey: '',
      locationId: row.location_id,
      text: `${itemText(row.item_id, row.variant_id)} in ${row.supply_location_name}: ${out ? 'out of stock' : `${formatQuantity(row.available)} ${row.unit_of_measure} left`}, reorder at ${formatQuantity(row.reorder_point)}`
    })
  }

  const [lots, assignments, units, kits] = await Promise.all([
    fetchAllRows(
      () =>
        db()
          .from('forge_supply_lots')
          .select('id, item_id, variant_id, supply_location_id, location_id, lot_number, quantity, expires_on')
          .eq('organization_id', organizationId)
          .eq('status', 'current')
          .gt('quantity', 0)
          .lte('expires_on', addDays(today, settings.expiry_warning_days))
          .order('id'),
      'Unable to load lots'
    ),
    fetchAllRows(
      () =>
        db()
          .from('forge_supply_assignments')
          .select('id, personnel_id, item_id, variant_id, location_id, replacement_due_on')
          .eq('organization_id', organizationId)
          .eq('status', 'assigned')
          .lte('replacement_due_on', addDays(today, settings.ppe_replacement_warning_days))
          .order('id'),
      'Unable to load PPE assignments'
    ),
    fetchAllRows(
      () =>
        db()
          .from('forge_supply_serials')
          .select('id, item_id, asset_number, location_id, next_inspection_on')
          .eq('organization_id', organizationId)
          .in('status', ['available', 'issued', 'assigned'])
          .not('location_id', 'is', null)
          .lte('next_inspection_on', addDays(today, settings.inspection_warning_days))
          .order('id'),
      'Unable to load units'
    ),
    fetchAllRows(
      () =>
        db()
          .from('forge_supply_kits')
          .select('id, kit_number, name, location_id, next_check_on')
          .eq('organization_id', organizationId)
          .not('status', 'in', '(archived,out_of_service)')
          .lte('next_check_on', addDays(today, settings.inspection_warning_days))
          .order('id'),
      'Unable to load kits'
    )
  ])

  for (const lot of lots as any[]) {
    const expired = lot.expires_on < today

    reminders.push({
      kind: 'lot',
      subjectId: lot.id,
      stage: expired ? 'expired' : 'expiring',
      dueKey: lot.expires_on,
      locationId: lot.location_id,
      text: `${itemText(lot.item_id, lot.variant_id)} lot ${lot.lot_number} in ${maps.rooms.get(lot.supply_location_id) ?? 'a supply room'}: ${formatQuantity(lot.quantity)} ${expired ? 'expired' : 'expire'} ${formatDate(lot.expires_on)}`
    })
  }

  for (const row of assignments as any[]) {
    const overdue = row.replacement_due_on < today

    reminders.push({
      kind: 'assignment',
      subjectId: row.id,
      stage: overdue ? 'overdue' : 'due_soon',
      dueKey: row.replacement_due_on,
      locationId: row.location_id,
      text: `${maps.people.get(row.personnel_id) ?? 'Someone'}: ${itemText(row.item_id, row.variant_id)} ${overdue ? 'was due for replacement' : 'is due for replacement'} ${formatDate(row.replacement_due_on)}`
    })
  }

  for (const unit of units as any[]) {
    const overdue = unit.next_inspection_on < today

    reminders.push({
      kind: 'serial',
      subjectId: unit.id,
      stage: overdue ? 'overdue' : 'due_soon',
      dueKey: unit.next_inspection_on,
      locationId: unit.location_id,
      text: `${unit.asset_number} ${maps.items.get(unit.item_id)?.name ?? ''}: inspection ${overdue ? 'overdue since' : 'due'} ${formatDate(unit.next_inspection_on)}`.replace(
        '  ',
        ' '
      )
    })
  }

  for (const kit of kits as any[]) {
    const overdue = kit.next_check_on < today

    reminders.push({
      kind: 'kit',
      subjectId: kit.id,
      stage: overdue ? 'overdue' : 'due_soon',
      dueKey: kit.next_check_on,
      locationId: kit.location_id,
      text: `${kit.kit_number} ${kit.name}: check ${overdue ? 'overdue since' : 'due'} ${formatDate(kit.next_check_on)}`
    })
  }

  return { settings, reminders }
}

const queueDigest = async (
  organizationId: string,
  userId: string,
  today: string,
  digest: NonNullable<ReturnType<typeof reminderDigest>>
) => {
  const supabase = db()
  const dedupeKey = `supplies-reminders:${organizationId}:${userId}:${today}`

  const { data: existing } = await supabase
    .from('forge_notification_events')
    .select('id')
    .eq('source_module', SOURCE)
    .eq('payload->>dedupe_key', dedupeKey)
    .limit(1)

  if (existing?.length) return false

  const { data: event, error } = await supabase
    .from('forge_notification_events')
    .insert({
      organization_id: organizationId,
      source_module: SOURCE,
      event_type: 'supply_reminders',
      visibility: 'customer',
      resource_type: 'supply_reminders',
      resource_id: null,
      actor_user_id: null,
      title: digest.title.slice(0, 200),
      body: digest.body.slice(0, 2000),
      payload: {
        kind: 'supply_reminders',
        dedupe_key: dedupeKey,
        recipient_user_id: userId,
        count: digest.fresh.length
      }
    })
    .select('id')
    .single()

  if (error || !event) throw new Error('Unable to queue the supplies reminder: ' + (error?.message || 'no event'))

  const now = new Date().toISOString()

  const { error: deliveryError } = await supabase.from('forge_notification_deliveries').insert(
    (['in_app', 'email'] as const).map(channel => ({
      event_id: event.id,
      organization_id: organizationId,
      recipient_user_id: userId,
      recipient_audience: 'customer',
      channel,
      status: channel === 'in_app' ? 'sent' : 'pending',
      title: digest.title.slice(0, 200),
      body: digest.body.slice(0, 2000),
      link_path: digest.link,
      sent_at: channel === 'in_app' ? now : null
    }))
  )

  if (deliveryError) {
    await supabase.from('forge_notification_events').delete().eq('id', event.id)
    throw new Error('Unable to queue the supplies reminder deliveries: ' + deliveryError.message)
  }

  return true
}

/** The reminders for one company: each person's new reminders in one digest. */
export const queueSupplyReminders = async (organizationId: string, now = new Date()) => {
  const today = todayIn(await companyTimeZone(organizationId), now)
  const { settings, reminders } = await dueReminders(organizationId, today)

  if (!settings.reminders_enabled) return { due: reminders.length, sent: 0, skipped: 'Reminders are turned off.' }

  const supabase = db()

  // Stock lines no longer short (or short in another way) can be reminded again next time.
  const current = new Set(
    reminders.filter(item => item.kind === 'stock').map(item => `${item.subjectId}|${item.stage}`)
  )

  const { data: stockLog } = await selectAllPages<any>((from, to) =>
    supabase
      .from('forge_supply_notice_log')
      .select('id, subject_id, stage')
      .eq('organization_id', organizationId)
      .eq('subject_kind', 'stock')
      .order('id')
      .range(from, to)
  )

  const stale = ((stockLog || []) as any[])
    .filter(row => !current.has(`${row.subject_id}|${row.stage}`))
    .map(row => row.id)

  for (const slice of chunk(stale)) await supabase.from('forge_supply_notice_log').delete().in('id', slice)

  if (!reminders.length) return { due: 0, sent: 0 }

  const holders = await supplyHolders(organizationId)

  const log = await fetchAllRows(
    () =>
      supabase
        .from('forge_supply_notice_log')
        .select('user_id, subject_kind, subject_id, stage, due_key')
        .eq('organization_id', organizationId)
        .order('id'),
    'Unable to load the reminder log'
  )

  const sentBy = new Map<string, Set<string>>()

  for (const row of log as any[]) {
    if (!sentBy.has(row.user_id)) sentBy.set(row.user_id, new Set())
    sentBy
      .get(row.user_id)!
      .add(reminderKey({ kind: row.subject_kind, subjectId: row.subject_id, stage: row.stage, dueKey: row.due_key }))
  }

  let sent = 0
  const failures: string[] = []

  for (const rights of holders) {
    const mine = reminders.filter(item => covers(rights[REMINDER_RIGHT[item.kind]], item.locationId))
    const digest = reminderDigest(mine, sentBy.get(rights.userId) || new Set())

    if (!digest) continue

    try {
      if (await queueDigest(organizationId, rights.userId, today, digest)) sent += 1

      const { error } = await supabase.from('forge_supply_notice_log').upsert(
        digest.fresh.map(item => ({
          organization_id: organizationId,
          user_id: rights.userId,
          subject_kind: item.kind,
          subject_id: item.subjectId,
          stage: item.stage,
          due_key: item.dueKey
        })),
        { onConflict: 'organization_id,user_id,subject_kind,subject_id,stage,due_key', ignoreDuplicates: true }
      )

      if (error) throw new Error('Unable to record the reminders sent: ' + error.message)
    } catch (failure) {
      failures.push((failure as Error).message)
    }
  }

  return { due: reminders.length, sent, ...(failures.length ? { failures: failures.length, error: failures[0] } : {}) }
}

/** The scheduled job: every company with supply rooms and Safety Supplies turned on. */
export const runSupplyReminderCron = async ({ now = new Date() }: { now?: Date } = {}) => {
  // .limit() can't pass max_rows (1,000), so every company's rooms are read page by page.
  const { data, error } = await selectAllPages<any>((from, to) =>
    db().from('forge_supply_locations').select('organization_id').is('archived_at', null).order('id').range(from, to)
  )

  if (error) throw new Error('Unable to load supplies organizations: ' + error.message)

  const organizationIds = [...new Set<string>(((data || []) as any[]).map(row => row.organization_id))]
  const results = []

  for (const organizationId of organizationIds) {
    try {
      if (!(await isTenantFeatureAvailable({ organizationId, featureKey: 'safety_supplies' }))) {
        results.push({ organizationId, skipped: 'Safety Supplies is not turned on.' })
        continue
      }

      results.push({ organizationId, ...(await queueSupplyReminders(organizationId, now)) })
    } catch (failure) {
      console.error('[supplies] reminders', organizationId, (failure as Error).message)
      results.push({ organizationId, error: (failure as Error).message })
    }
  }

  return { checked: organizationIds.length, results }
}
