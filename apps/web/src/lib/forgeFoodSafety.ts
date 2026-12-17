import { createServiceRoleClient } from '@repo/supabase/server'

import { createCapaForSource } from '@/lib/forgeCapaCreate'
import { loadMembers, userNames } from '@/lib/forgeDocumentLibraryServer'
import { getEffectiveTenantAccess, type EffectivePermission } from '@/lib/forgeEffectiveAccess'
import { fetchAllRows, inChunks } from '@/lib/forgeFetchAll'
import { chunk as sliceIds, selectAll, selectAllPages, selectInChunks } from '@/lib/forgeInChunks'
import {
  DEFAULT_SETTINGS,
  monitoringDue,
  planReadiness,
  recordsReviewDeadline,
  subtractWorkingDays,
  taskDueState,
  traceLots,
  type FoodSettings
} from '@/lib/forgeFoodSafetyRules'
import { getTenantScopeAssignments } from '@/lib/forgeScope'

/**
 * Slice 16: Food Safety data. Everything goes through the service role with the checks made here.
 *
 * Scope is by location (facility): a food safety plan, lot, program, deviation or change belongs to one location,
 * and location-scoped people see and act on their own locations only. Products and suppliers are company-wide:
 * everyone with view access sees them; changing them needs company-wide manage (suppliers: approve).
 */

const db = () => createServiceRoleClient() as any

type Access = { effective: EffectivePermission[] }

export const FOOD_KEYS = ['view', 'record', 'manage', 'verify', 'approve'] as const

export type Grant = { locations: string[] | null } | null

export type FoodRights = {
  view: Grant
  record: Grant
  manage: Grant
  verify: Grant
  approve: Grant
  settings: boolean
}

const grantOf = (access: Access, key: string) =>
  access.effective.find(item => item.permissionKey === key && item.allowed) || null

/** What the person can do in Food Safety, with the locations for each grant (null = company-wide). */
export const foodRights = async (organizationId: string, userId: string, access: Access): Promise<FoodRights> => {
  let assigned: string[] | undefined

  const locationsFor = async (permission: EffectivePermission | null): Promise<Grant> => {
    if (!permission) return null
    if (permission.scope === 'organization') return { locations: null }
    if (!assigned) assigned = (await getTenantScopeAssignments({ organizationId, userId })).locationIds as string[]

    return { locations: assigned }
  }

  const [view, record, manage, verify, approve] = await Promise.all(
    FOOD_KEYS.map(key => locationsFor(grantOf(access, 'food_safety.' + key)))
  )

  return { view, record, manage, verify, approve, settings: Boolean(grantOf(access, 'food_safety.settings')) }
}

/** Whether a grant covers a location. */
export const covers = (grant: Grant, locationId: string | null | undefined) =>
  Boolean(grant) &&
  (grant!.locations === null || (Boolean(locationId) && grant!.locations!.includes(locationId as string)))

export const companyWide = (grant: Grant) => Boolean(grant) && grant!.locations === null

/** Restricts a query to the grant's locations; returns null when the grant covers nothing. */
const scoped = (query: any, grant: Grant, column = 'location_id') => {
  if (!grant) return null
  if (grant.locations === null) return query
  if (!grant.locations.length) return null

  return query.in(column, grant.locations)
}

export const todayIso = () => new Date().toISOString().slice(0, 10)

export const loadSettings = async (organizationId: string): Promise<FoodSettings> => {
  const { data } = await db()
    .from('forge_food_settings')
    .select('*')
    .eq('organization_id', organizationId)
    .maybeSingle()

  if (!data) return DEFAULT_SETTINGS

  return {
    recordsReviewDays: data.records_review_days,
    monitoringGraceMinutes: data.monitoring_grace_minutes,
    warningDays: data.warning_days,
    mockRecallTargetMinutes: data.mock_recall_target_minutes,
    supplierReviewMonths: data.supplier_review_months,
    reanalysisMonths: data.reanalysis_months
  }
}

export const foodLocations = async (organizationId: string, grant: Grant) => {
  const { data } = await db()
    .from('locations')
    .select('id, name')
    .eq('organization_id', organizationId)
    .eq('is_active', true)
    .order('name')

  return ((data || []) as { id: string; name: string }[]).filter(location => covers(grant, location.id))
}

export { loadMembers, userNames }

export const nameMap = async (ids: (string | null | undefined)[]) =>
  new Map((await userNames(ids)).map(item => [item.id, item.name]))

// ---------------------------------------------------------------------------
// Activity, CAPA, notices
// ---------------------------------------------------------------------------

export const recordActivity = async ({
  organizationId,
  resourceType,
  resourceId,
  type,
  message,
  actorUserId,
  metadata = {}
}: {
  organizationId: string
  resourceType: 'plan' | 'deviation' | 'lot' | 'supplier' | 'program' | 'change' | 'trace' | 'product'
  resourceId: string
  type: string
  message: string
  actorUserId: string | null
  metadata?: Record<string, unknown>
}) => {
  await db()
    .from('forge_food_activity')
    .insert({
      organization_id: organizationId,
      resource_type: resourceType,
      resource_id: resourceId,
      activity_type: type,
      message: message.slice(0, 1000),
      actor_user_id: actorUserId,
      metadata
    })
}

export const listActivity = async (organizationId: string, resourceType: string, resourceId: string) => {
  const { data } = await db()
    .from('forge_food_activity')
    .select('id, activity_type, message, actor_user_id, created_at')
    .eq('organization_id', organizationId)
    .eq('resource_type', resourceType)
    .eq('resource_id', resourceId)
    .order('created_at', { ascending: false })
    .limit(100)

  const rows = data || []
  const names = await nameMap(rows.map((row: any) => row.actor_user_id))

  return rows.map((row: any) => ({
    ...row,
    actor: row.actor_user_id ? names.get(row.actor_user_id) || 'Unknown user' : 'System'
  }))
}

/**
 * Opens (or returns the live) Corrective Action for a food safety record. The caller has checked access to the
 * source record; like inspection findings, the CAPA is opened without the actor's CAPA permissions.
 */
export const openFoodCapa = async ({
  organizationId,
  actorUserId,
  sourceId,
  reference,
  title,
  description,
  severity,
  locationId,
  containment,
  dueDays = 14
}: {
  organizationId: string
  actorUserId: string | null
  sourceId: string
  reference: string
  title: string
  description: string
  severity: string
  locationId: string | null
  containment?: string | null
  dueDays?: number
}) => {
  const due = new Date(Date.now() + dueDays * 86_400_000).toISOString()

  return createCapaForSource({
    organizationId,
    actorUserId,
    source: { type: 'food_safety', id: sourceId, reference },
    values: {
      title,
      description,
      severity,
      location_id: locationId,
      due_at: due,
      immediate_containment: containment || null
    },
    createdMessage: 'Corrective Action opened from Food Safety ' + reference + '.'
  })
}

const activeMemberIds = async (organizationId: string, userIds: string[]) => {
  if (!userIds.length) return new Set<string>()

  const { data } = await selectInChunks<any>(userIds, chunk =>
    db()
      .from('organization_memberships')
      .select('user_id')
      .eq('organization_id', organizationId)
      .eq('is_active', true)
      .in('user_id', chunk)
      .order('user_id')
  )

  return new Set<string>((data || []).map((row: any) => row.user_id))
}

/** Active members holding a food safety permission whose scope covers the location. */
export const membersWithFoodPermission = async (
  organizationId: string,
  permissionKey: string,
  locationId: string | null
) => {
  const supabase = db()

  const { data: permission } = await supabase
    .from('forge_permission_registry')
    .select('id')
    .eq('permission_key', permissionKey)
    .maybeSingle()

  if (!permission) return []

  const [{ data: grants }, { data: overrides }] = await Promise.all([
    // Roles of every company that grant the permission, so read page by page.
    selectAllPages<any>((from, to) =>
      supabase
        .from('forge_tenant_role_permissions')
        .select('role_id')
        .eq('permission_id', permission.id)
        .eq('allowed', true)
        .order('role_id')
        .range(from, to)
    ),
    supabase
      .from('forge_user_permission_overrides')
      .select('user_id')
      .eq('organization_id', organizationId)
      .eq('permission_id', permission.id)
      .eq('override_state', 'allow')
  ])

  const roleIds = [...new Set<string>((grants || []).map((row: any) => row.role_id))]

  const { data: roleUsers } = await selectInChunks<any>(roleIds, chunk =>
    supabase
      .from('forge_tenant_user_roles')
      .select('user_id')
      .eq('organization_id', organizationId)
      .in('role_id', chunk)
      .order('user_id')
      .order('role_id')
  )

  const members = await activeMemberIds(
    organizationId,
    [...(roleUsers || []), ...(overrides || [])].map((row: any) => row.user_id)
  )

  const checked = await Promise.all(
    [...members].map(async userId => {
      const access = await getEffectiveTenantAccess({ organizationId, userId })
      const grant = access.effective.find(item => item.permissionKey === permissionKey && item.allowed)

      if (!grant) return null
      if (grant.scope === 'organization' || !locationId) return grant.scope === 'organization' ? userId : null

      const { locationIds } = await getTenantScopeAssignments({ organizationId, userId })

      return (locationIds as string[]).includes(locationId) ? userId : null
    })
  )

  return checked.filter((userId): userId is string => Boolean(userId))
}

/**
 * Queues an in-app and email notice for each recipient through the shared notification service (same shape as
 * the Document Control notices). Never throws: a notice problem must not fail the food safety action.
 */
export const notifyFood = async ({
  organizationId,
  recipients,
  actorUserId,
  kind,
  resourceType,
  resourceId,
  title,
  body,
  link
}: {
  organizationId: string
  recipients: string[]
  actorUserId: string | null
  kind: string
  resourceType: string
  resourceId: string
  title: string
  body: string
  link: string
}) => {
  try {
    const supabase = db()
    const now = new Date().toISOString()

    for (const userId of [...new Set(recipients)].filter(id => id !== actorUserId)) {
      const { data: event, error } = await supabase
        .from('forge_notification_events')
        .insert({
          organization_id: organizationId,
          source_module: 'food_safety',
          event_type: kind,
          visibility: 'customer',
          resource_type: resourceType,
          resource_id: resourceId,
          actor_user_id: actorUserId,
          title: title.slice(0, 200),
          body: body.slice(0, 2000),
          payload: { kind, recipient_user_id: userId, dedupe_key: `${kind}:${resourceId}:${userId}` }
        })
        .select('id')
        .single()

      if (error || !event) continue

      await supabase.from('forge_notification_deliveries').insert(
        (['in_app', 'email'] as const).map(channel => ({
          event_id: event.id,
          organization_id: organizationId,
          recipient_user_id: userId,
          recipient_audience: 'customer',
          channel,
          status: channel === 'in_app' ? 'sent' : 'pending',
          title: title.slice(0, 200),
          body: body.slice(0, 2000),
          link_path: link,
          sent_at: channel === 'in_app' ? now : null
        }))
      )
    }
  } catch {
    // Notices are best effort.
  }
}

// ---------------------------------------------------------------------------
// Products and suppliers
// ---------------------------------------------------------------------------

export const listProducts = async (organizationId: string, includeArchived = false) => {
  let query = db().from('forge_food_products').select('*').eq('organization_id', organizationId).order('name')

  if (!includeArchived) query = query.is('archived_at', null)

  const { data } = await query

  return data || []
}

export const listSuppliers = async (organizationId: string, includeArchived = false) => {
  let query = db().from('forge_food_suppliers').select('*').eq('organization_id', organizationId).order('name')

  if (!includeArchived) query = query.is('archived_at', null)

  const { data } = await query

  return data || []
}

// ---------------------------------------------------------------------------
// Plans
// ---------------------------------------------------------------------------

const PLAN_COLUMNS =
  'id, organization_id, location_id, plan_family_id, version, plan_number, title, scope_description, status, pcqi_user_id, change_id, submitted_by, submitted_at, approved_by, approved_at, reanalysis_due_on, retired_reason, return_reason, created_at, updated_at, locations(name)'

export const listPlans = async (organizationId: string, rights: FoodRights, { includeClosed = false } = {}) => {
  let query = scoped(
    db().from('forge_food_plans').select(PLAN_COLUMNS).eq('organization_id', organizationId),
    rights.view
  )

  if (!query) return []
  if (!includeClosed) query = query.in('status', ['draft', 'in_review', 'approved'])

  const { data } = await query.order('plan_number').order('version', { ascending: false })

  return data || []
}

/** One plan version with its content, readiness, versions and recent verification, or null out of scope. */
export const loadPlan = async (organizationId: string, rights: FoodRights, id: string) => {
  if (!rights.view || !/^[0-9a-f-]{36}$/i.test(id)) return null

  const supabase = db()

  const { data: plan } = await supabase
    .from('forge_food_plans')
    .select(PLAN_COLUMNS)
    .eq('organization_id', organizationId)
    .eq('id', id)
    .maybeSingle()

  if (!plan || !covers(rights.view, plan.location_id)) return null

  const [
    { data: products },
    { data: steps },
    { data: hazards },
    { data: controls },
    { data: versions },
    { data: verifications },
    { data: deviations }
  ] = await Promise.all([
    supabase
      .from('forge_food_plan_products')
      .select('product_id, forge_food_products(id, name, code, allergens)')
      .eq('plan_id', plan.id),
    supabase.from('forge_food_process_steps').select('*').eq('plan_id', plan.id).order('sequence'),
    supabase.from('forge_food_hazards').select('*').eq('plan_id', plan.id).order('created_at'),
    supabase.from('forge_food_controls').select('*').eq('plan_id', plan.id).order('code'),
    supabase
      .from('forge_food_plans')
      .select('id, version, status, approved_at, change_id')
      .eq('plan_family_id', plan.plan_family_id)
      .order('version', { ascending: false }),
    supabase
      .from('forge_food_verifications')
      .select('*')
      .eq('plan_id', plan.id)
      .order('performed_on', { ascending: false })
      .limit(50),
    supabase
      .from('forge_food_deviations')
      .select('id, deviation_number, status, detected_at, description')
      .eq('plan_id', plan.id)
      .order('detected_at', { ascending: false })
      .limit(50)
  ])

  const productRows = (products || []).map((row: any) => row.forge_food_products).filter(Boolean)

  const readiness = planReadiness({
    steps: steps || [],
    hazards: hazards || [],
    controls: controls || [],
    productCount: productRows.length
  })

  const names = await nameMap([
    plan.pcqi_user_id,
    plan.submitted_by,
    plan.approved_by,
    ...(verifications || []).map((row: any) => row.performed_by)
  ])

  return {
    plan,
    products: productRows,
    steps: steps || [],
    hazards: hazards || [],
    controls: controls || [],
    versions: versions || [],
    verifications: verifications || [],
    deviations: deviations || [],
    readiness,
    names,
    canManage: covers(rights.manage, plan.location_id),
    canApprove: covers(rights.approve, plan.location_id),
    canVerify: covers(rights.verify, plan.location_id)
  }
}

// ---------------------------------------------------------------------------
// Monitoring board and records
// ---------------------------------------------------------------------------

/** Active controls of approved plans the person can see, with the last reading and where monitoring stands. */
export const monitoringBoard = async (organizationId: string, rights: FoodRights, grant: Grant = rights.view) => {
  const plansQuery = scoped(
    db()
      .from('forge_food_plans')
      .select('id, plan_number, version, title, location_id, locations(name)')
      .eq('organization_id', organizationId)
      .eq('status', 'approved'),
    grant
  )

  if (!plansQuery) return []

  const { data: plans } = await plansQuery

  if (!plans?.length) return []

  const planIds = plans.map((plan: any) => plan.id)

  const { data: controls } = await db()
    .from('forge_food_controls')
    .select('*')
    .in('plan_id', planIds)
    .eq('active', true)
    .order('code')

  const controlIds = (controls || []).map((control: any) => control.id)
  const settings = await loadSettings(organizationId)
  const now = new Date().toISOString()

  // Latest live reading per control.
  const latest = new Map<string, any>()

  for (const chunk of inChunks(controlIds)) {
    // Every reading of the slice, page by page: a request returns at most 1,000 rows, and a cap would drop the
    // latest reading of some controls.
    const { data: logs } = await selectAllPages<any>((from, to) =>
      db()
        .from('forge_food_monitoring_logs')
        .select('control_id, recorded_at, within_limits, numeric_value, passed')
        .in('control_id', chunk)
        .is('voided_at', null)
        .gte('recorded_at', new Date(Date.now() - 31 * 86_400_000).toISOString())
        .order('recorded_at', { ascending: false })
        .order('id')
        .range(from, to)
    )

    for (const log of logs || []) if (!latest.has(log.control_id)) latest.set(log.control_id, log)
  }

  const planById = new Map(plans.map((plan: any) => [plan.id, plan]))

  return (controls || []).map((control: any) => {
    const last = latest.get(control.id) || null

    return {
      ...control,
      plan: planById.get(control.plan_id),
      last,
      due: monitoringDue({
        frequencyMinutes: control.frequency_minutes,
        lastRecordedAt: last?.recorded_at || null,
        nowIso: now,
        graceMinutes: settings.monitoringGraceMinutes
      })
    }
  })
}

export const listLogs = async (
  organizationId: string,
  rights: FoodRights,
  { planId, unreviewedOnly = false, limit = 200 }: { planId?: string; unreviewedOnly?: boolean; limit?: number }
) => {
  let query = scoped(
    db()
      .from('forge_food_monitoring_logs')
      .select(
        'id, plan_id, control_id, location_id, lot_id, recorded_at, recorded_by, numeric_value, passed, within_limits, notes, reviewed_at, reviewed_by, voided_at, void_reason, forge_food_controls(code, name, unit, measure_type, critical_min, critical_max), forge_food_lots(lot_number), locations(name)'
      )
      .eq('organization_id', organizationId),
    rights.view
  )

  if (!query) return []
  if (planId) query = query.eq('plan_id', planId)
  if (unreviewedOnly) query = query.is('reviewed_at', null).is('voided_at', null)

  const { data } = await query.order('recorded_at', { ascending: false }).limit(limit)
  const rows = data || []
  const names = await nameMap(rows.flatMap((row: any) => [row.recorded_by, row.reviewed_by]))
  const settings = await loadSettings(organizationId)

  return rows.map((row: any) => ({
    ...row,
    recorder: row.recorded_by ? names.get(row.recorded_by) : null,
    reviewer: row.reviewed_by ? names.get(row.reviewed_by) : null,
    reviewDueOn: recordsReviewDeadline(row.recorded_at, settings.recordsReviewDays)
  }))
}

/** Lots a reading can name: pending or released lots at the location. */
export const lotsForMonitoring = async (organizationId: string, locationIds: string[] | null) => {
  let query = db()
    .from('forge_food_lots')
    .select('id, lot_number, location_id, lot_type')
    .eq('organization_id', organizationId)
    .in('status', ['pending', 'released'])

  if (locationIds !== null) {
    if (!locationIds.length) return []
    query = query.in('location_id', locationIds)
  }

  const { data } = await query.order('produced_on', { ascending: false }).limit(300)

  return data || []
}

// ---------------------------------------------------------------------------
// Deviations
// ---------------------------------------------------------------------------

const DEVIATION_COLUMNS =
  '*, forge_food_plans(plan_number, version, title), forge_food_controls(code, name, control_type, corrective_action_procedure), locations(name)'

export const listDeviations = async (organizationId: string, rights: FoodRights, status?: string) => {
  let query = scoped(
    db().from('forge_food_deviations').select(DEVIATION_COLUMNS).eq('organization_id', organizationId),
    rights.view
  )

  if (!query) return []
  if (status === 'active') query = query.in('status', ['open', 'corrected'])
  else if (status) query = query.eq('status', status)

  const { data } = await query.order('detected_at', { ascending: false }).limit(FOOD_LIST_LIMIT)

  return data || []
}

export const loadDeviation = async (organizationId: string, rights: FoodRights, id: string) => {
  if (!rights.view || !/^[0-9a-f-]{36}$/i.test(id)) return null

  const supabase = db()

  const { data: deviation } = await supabase
    .from('forge_food_deviations')
    .select(DEVIATION_COLUMNS)
    .eq('organization_id', organizationId)
    .eq('id', id)
    .maybeSingle()

  if (!deviation || !covers(rights.view, deviation.location_id)) return null

  const [{ data: lotLinks }, { data: log }, { data: capa }] = await Promise.all([
    supabase
      .from('forge_food_deviation_lots')
      .select('lot_id, forge_food_lots(id, lot_number, status, lot_type)')
      .eq('deviation_id', deviation.id),
    deviation.monitoring_log_id
      ? supabase.from('forge_food_monitoring_logs').select('*').eq('id', deviation.monitoring_log_id).maybeSingle()
      : Promise.resolve({ data: null }),
    deviation.capa_id
      ? supabase
          .from('forge_corrective_actions')
          .select('id, action_number, status')
          .eq('id', deviation.capa_id)
          .maybeSingle()
      : Promise.resolve({ data: null })
  ])

  const names = await nameMap([deviation.detected_by, deviation.corrected_by, deviation.closed_by, deviation.voided_by])

  return {
    deviation,
    lots: (lotLinks || []).map((row: any) => row.forge_food_lots).filter(Boolean),
    log,
    capa,
    names,
    canManage: covers(rights.manage, deviation.location_id),
    canVerify: covers(rights.verify, deviation.location_id)
  }
}

export const openDeviationCountForLot = async (lotId: string) => {
  const { data } = await db()
    .from('forge_food_deviation_lots')
    .select('deviation_id, forge_food_deviations(status)')
    .eq('lot_id', lotId)

  return (data || []).filter((row: any) => ['open', 'corrected'].includes(row.forge_food_deviations?.status)).length
}

// ---------------------------------------------------------------------------
// Lots and traceability
// ---------------------------------------------------------------------------

/** Lots, deviations and changes lists show the newest this many; their pages say so when a list is full. */
export const FOOD_LIST_LIMIT = 500

const LOT_COLUMNS = '*, forge_food_products(name, code, allergens), forge_food_suppliers(name, status), locations(name)'

export const listLots = async (
  organizationId: string,
  rights: FoodRights,
  { status, type, query: search }: { status?: string; type?: string; query?: string } = {}
) => {
  let query = scoped(
    db().from('forge_food_lots').select(LOT_COLUMNS).eq('organization_id', organizationId),
    rights.view
  )

  if (!query) return []
  if (status) query = query.eq('status', status)
  if (type) query = query.eq('lot_type', type)
  if (search) query = query.ilike('lot_number', '%' + search.replace(/[%_]/g, '') + '%')

  const { data } = await query.order('produced_on', { ascending: false }).order('lot_number').limit(FOOD_LIST_LIMIT)

  return data || []
}

export const loadLot = async (organizationId: string, rights: FoodRights, id: string) => {
  if (!rights.view || !/^[0-9a-f-]{36}$/i.test(id)) return null

  const supabase = db()

  const { data: lot } = await supabase
    .from('forge_food_lots')
    .select(LOT_COLUMNS)
    .eq('organization_id', organizationId)
    .eq('id', id)
    .maybeSingle()

  if (!lot || !covers(rights.view, lot.location_id)) return null

  const [{ data: inputs }, { data: outputs }, { data: shipments }, { data: deviationLinks }, { data: logs }] =
    await Promise.all([
      supabase
        .from('forge_food_lot_links')
        .select('id, input_lot_id, quantity, created_at')
        .eq('output_lot_id', lot.id),
      supabase
        .from('forge_food_lot_links')
        .select('id, output_lot_id, quantity, created_at')
        .eq('input_lot_id', lot.id),
      supabase.from('forge_food_shipments').select('*').eq('lot_id', lot.id).order('shipped_on', { ascending: false }),
      supabase
        .from('forge_food_deviation_lots')
        .select('forge_food_deviations(id, deviation_number, status, description)')
        .eq('lot_id', lot.id),
      supabase
        .from('forge_food_monitoring_logs')
        .select(
          'id, recorded_at, numeric_value, passed, within_limits, voided_at, forge_food_controls(code, name, unit)'
        )
        .eq('lot_id', lot.id)
        .order('recorded_at', { ascending: false })
        .limit(100)
    ])

  const relatedIds = [
    ...(inputs || []).map((row: any) => row.input_lot_id),
    ...(outputs || []).map((row: any) => row.output_lot_id)
  ]

  const { data: related } = relatedIds.length
    ? await supabase
        .from('forge_food_lots')
        .select('id, lot_number, lot_type, status, location_id, material_name, forge_food_products(name)')
        .in('id', relatedIds)
    : { data: [] }

  const relatedById = new Map((related || []).map((row: any) => [row.id, row]))
  const deviations = (deviationLinks || []).map((row: any) => row.forge_food_deviations).filter(Boolean)

  return {
    lot,
    inputs: (inputs || []).map((row: any) => ({ ...row, lot: relatedById.get(row.input_lot_id) || null })),
    outputs: (outputs || []).map((row: any) => ({ ...row, lot: relatedById.get(row.output_lot_id) || null })),
    shipments: shipments || [],
    deviations,
    openDeviations: deviations.filter((row: any) => ['open', 'corrected'].includes(row.status)).length,
    logs: logs || [],
    canManage: covers(rights.manage, lot.location_id),
    canApprove: covers(rights.approve, lot.location_id)
  }
}

export const allLotEdges = async (organizationId: string) =>
  fetchAllRows<{ input_lot_id: string; output_lot_id: string }>(
    () =>
      db()
        .from('forge_food_lot_links')
        .select('input_lot_id, output_lot_id')
        .eq('organization_id', organizationId)
        .order('id'),
    'Unable to load lot genealogy'
  )

/**
 * A trace from a lot through the whole company's genealogy. Lots at locations the person can't see are counted
 * but not listed, so a location-scoped person still learns the recall reaches further.
 */
export const traceFrom = async (
  organizationId: string,
  rights: FoodRights,
  startLotId: string,
  direction: 'forward' | 'backward' | 'both'
) => {
  const edges = await allLotEdges(organizationId)
  const trace = traceLots({ startLotId, edges, direction })
  const lots: any[] = []

  for (const chunk of inChunks(trace.lotIds)) {
    const { data } = await db()
      .from('forge_food_lots')
      .select(LOT_COLUMNS)
      .eq('organization_id', organizationId)
      .in('id', chunk)

    lots.push(...(data || []))
  }

  const visible = lots.filter(lot => covers(rights.view, lot.location_id))
  const shipments: any[] = []

  for (const chunk of inChunks(visible.map(lot => lot.id))) {
    const { data } = await selectAllPages<any>((from, to) =>
      db().from('forge_food_shipments').select('*').in('lot_id', chunk).is('voided_at', null).order('id').range(from, to)
    )

    shipments.push(...(data || []))
  }

  return {
    lots: visible
      .map(lot => ({ ...lot, depth: trace.depthById[lot.id] ?? 0 }))
      .sort((a, b) => a.depth - b.depth || a.lot_number.localeCompare(b.lot_number)),
    hiddenCount: lots.length - visible.length,
    shipments,
    edges: trace.edges
  }
}

export const listTraces = async (organizationId: string, rights: FoodRights) => {
  const { data } = await db()
    .from('forge_food_trace_exercises')
    .select('*, forge_food_lots(lot_number, location_id)')
    .eq('organization_id', organizationId)
    .order('started_at', { ascending: false })
    .limit(100)

  return (data || []).filter((row: any) => covers(rights.view, row.forge_food_lots?.location_id))
}

// ---------------------------------------------------------------------------
// Prerequisite programs
// ---------------------------------------------------------------------------

export const listPrograms = async (organizationId: string, rights: FoodRights, includeArchived = false) => {
  let query = scoped(
    db().from('forge_food_programs').select('*, locations(name)').eq('organization_id', organizationId),
    rights.view
  )

  if (!query) return []
  if (!includeArchived) query = query.is('archived_at', null)

  const { data: programs } = await query.order('name')
  const ids = (programs || []).map((row: any) => row.id)
  const today = todayIso()
  const settings = await loadSettings(organizationId)

  const [{ data: tasks }, { data: sites }] = await Promise.all([
    selectInChunks<any>(ids, chunk =>
      db().from('forge_food_program_tasks').select('id, program_id, next_due_on').in('program_id', chunk).is('archived_at', null).order('id')
    ),
    selectInChunks<any>(ids, chunk =>
      db().from('forge_food_emp_sites').select('id, program_id, next_due_on').in('program_id', chunk).is('archived_at', null).order('id')
    )
  ])

  return (programs || []).map((program: any) => {
    const due = [...(tasks || []), ...(sites || [])].filter((row: any) => row.program_id === program.id)

    return {
      ...program,
      itemCount: due.length,
      overdue: due.filter((row: any) => taskDueState(row.next_due_on, today, settings.warningDays) === 'overdue').length
    }
  })
}

export const loadProgram = async (organizationId: string, rights: FoodRights, id: string) => {
  if (!rights.view || !/^[0-9a-f-]{36}$/i.test(id)) return null

  const supabase = db()

  const { data: program } = await supabase
    .from('forge_food_programs')
    .select('*, locations(name)')
    .eq('organization_id', organizationId)
    .eq('id', id)
    .maybeSingle()

  if (!program || !covers(rights.view, program.location_id)) return null

  const [{ data: tasks }, { data: sites }] = await Promise.all([
    supabase
      .from('forge_food_program_tasks')
      .select('*, forge_assets(asset_number, name), forge_loto_procedures(procedure_number, title)')
      .eq('program_id', program.id)
      .is('archived_at', null)
      .order('next_due_on'),
    supabase
      .from('forge_food_emp_sites')
      .select('*')
      .eq('program_id', program.id)
      .is('archived_at', null)
      .order('zone')
      .order('site_code')
  ])

  const taskIds = (tasks || []).map((row: any) => row.id)
  const siteIds = (sites || []).map((row: any) => row.id)

  const [{ data: completions }, { data: samples }] = await Promise.all([
    taskIds.length
      ? supabase
          .from('forge_food_task_completions')
          .select('*')
          .in('task_id', taskIds)
          .order('completed_on', { ascending: false })
          .limit(300)
      : Promise.resolve({ data: [] }),
    siteIds.length
      ? supabase
          .from('forge_food_emp_samples')
          .select('*')
          .in('site_id', siteIds)
          .order('sampled_at', { ascending: false })
          .limit(300)
      : Promise.resolve({ data: [] })
  ])

  const names = await nameMap([
    program.owner_user_id,
    ...(completions || []).flatMap((row: any) => [row.completed_by, row.verified_by]),
    ...(samples || []).map((row: any) => row.sampled_by)
  ])

  const settings = await loadSettings(organizationId)
  const today = todayIso()

  return {
    program,
    tasks: (tasks || []).map((task: any) => ({
      ...task,
      dueState: taskDueState(task.next_due_on, today, settings.warningDays),
      completions: (completions || []).filter((row: any) => row.task_id === task.id).slice(0, 10)
    })),
    sites: (sites || []).map((site: any) => ({
      ...site,
      dueState: taskDueState(site.next_due_on, today, settings.warningDays),
      samples: (samples || []).filter((row: any) => row.site_id === site.id).slice(0, 10)
    })),
    names,
    canRecord: covers(rights.record, program.location_id),
    canManage: covers(rights.manage, program.location_id),
    canVerify: covers(rights.verify, program.location_id)
  }
}

export const assetOptions = async (organizationId: string, locationId: string) => {
  const [{ data: assets }, { data: procedures }] = await Promise.all([
    selectAll<any>(
      db()
        .from('forge_assets')
        .select('id, asset_number, name')
        .eq('organization_id', organizationId)
        .eq('location_id', locationId)
        .neq('status', 'retired')
        .order('asset_number')
        .order('id')
    ),
    selectAll<any>(
      db()
        .from('forge_loto_procedures')
        .select('id, procedure_number, title')
        .eq('organization_id', organizationId)
        .order('procedure_number')
        .order('id')
    )
  ])

  return {
    assets: (assets || []).map((row: any) => ({
      key: row.id,
      label: [row.asset_number, row.name].filter(Boolean).join(' · ')
    })),
    procedures: (procedures || []).map((row: any) => ({
      key: row.id,
      label: [row.procedure_number, row.title].filter(Boolean).join(' · ')
    }))
  }
}

// ---------------------------------------------------------------------------
// Management of change
// ---------------------------------------------------------------------------

const CHANGE_COLUMNS =
  '*, locations(name), forge_food_plans!forge_food_changes_plan_id_fkey(id, plan_number, version, title, status)'

export const listChanges = async (organizationId: string, rights: FoodRights, status?: string) => {
  let query = scoped(
    db().from('forge_food_changes').select(CHANGE_COLUMNS).eq('organization_id', organizationId),
    rights.view
  )

  if (!query) return []
  if (status === 'active') query = query.in('status', ['draft', 'submitted', 'approved', 'implemented'])
  else if (status) query = query.eq('status', status)

  const { data } = await query.order('created_at', { ascending: false }).limit(FOOD_LIST_LIMIT)

  return data || []
}

export const loadChange = async (organizationId: string, rights: FoodRights, id: string) => {
  if (!rights.view || !/^[0-9a-f-]{36}$/i.test(id)) return null

  const { data: change } = await db()
    .from('forge_food_changes')
    .select(CHANGE_COLUMNS)
    .eq('organization_id', organizationId)
    .eq('id', id)
    .maybeSingle()

  if (!change || !covers(rights.view, change.location_id)) return null

  const { data: revision } = change.revision_plan_id
    ? await db()
        .from('forge_food_plans')
        .select('id, plan_number, version, status')
        .eq('id', change.revision_plan_id)
        .maybeSingle()
    : { data: null }

  const names = await nameMap([change.requested_by, change.decided_by, change.implemented_by, change.verified_by])

  return {
    change,
    revision,
    names,
    canManage: covers(rights.manage, change.location_id),
    canApprove: covers(rights.approve, change.location_id),
    canVerify: covers(rights.verify, change.location_id)
  }
}

// ---------------------------------------------------------------------------
// Overview
// ---------------------------------------------------------------------------

const countOf = async (query: any) => {
  if (!query) return 0

  const { count } = await query

  return count || 0
}

/** The numbers on the Food Safety overview, all from the records in the person's scope. */
export const foodOverview = async (organizationId: string, rights: FoodRights) => {
  const head = (table: string) =>
    db().from(table).select('id', { count: 'exact', head: true }).eq('organization_id', organizationId)

  const settings = await loadSettings(organizationId)
  const today = todayIso()

  // A record made before this date is past its review deadline (recordsReviewDeadline < today).
  const reviewCutoff = subtractWorkingDays(today, settings.recordsReviewDays) + 'T00:00:00Z'

  const [
    openDeviations,
    lotsOnHold,
    unreviewed,
    overdueReview,
    changesPending,
    plansInReview,
    board,
    reanalysisDue,
    empPositive
  ] = await Promise.all([
    countOf(scoped(head('forge_food_deviations').in('status', ['open', 'corrected']), rights.view)),
    countOf(scoped(head('forge_food_lots').eq('status', 'on_hold'), rights.view)),
    countOf(scoped(head('forge_food_monitoring_logs').is('reviewed_at', null).is('voided_at', null), rights.view)),
    countOf(
      scoped(
        head('forge_food_monitoring_logs')
          .is('reviewed_at', null)
          .is('voided_at', null)
          .lt('recorded_at', reviewCutoff),
        rights.view
      )
    ),
    countOf(scoped(head('forge_food_changes').eq('status', 'submitted'), rights.view)),
    countOf(scoped(head('forge_food_plans').eq('status', 'in_review'), rights.view)),
    monitoringBoard(organizationId, rights),
    countOf(scoped(head('forge_food_plans').eq('status', 'approved').lte('reanalysis_due_on', today), rights.view)),
    (async () => {
      const programs = await listPrograms(organizationId, rights)

      const ids = programs
        .filter((row: any) => row.program_type === 'environmental_monitoring')
        .map((row: any) => row.id)

      if (!ids.length) return 0

      const { data: sites } = await selectInChunks<any>(ids, chunk => db().from('forge_food_emp_sites').select('id').in('program_id', chunk).order('id'))
      const siteIds = [...new Set((sites || []).map((row: any) => row.id as string))]

      if (!siteIds.length) return 0

      // One count per slice of sites, summed: the ids would pass the URL limit in one request.
      const counts = await Promise.all(
        sliceIds(siteIds).map(slice =>
          countOf(
            head('forge_food_emp_samples')
              .in('site_id', slice)
              .eq('result', 'positive')
              .gte('sampled_at', new Date(Date.now() - 30 * 86_400_000).toISOString())
          )
        )
      )

      return counts.reduce((sum, count) => sum + count, 0)
    })()
  ])

  const programs = await listPrograms(organizationId, rights)

  return {
    openDeviations,
    lotsOnHold,
    unreviewed,
    overdueReview,
    changesPending,
    plansInReview,
    reanalysisDue,
    empPositive,
    tasksOverdue: programs.reduce((sum: number, row: any) => sum + row.overdue, 0),
    monitoringOverdue: board.filter((row: any) => row.due === 'overdue').length,
    monitoringNever: board.filter((row: any) => row.due === 'never').length,
    board
  }
}

// ---------------------------------------------------------------------------
// Page context
// ---------------------------------------------------------------------------

/** For server pages: the permission (redirects without it), the person's Food Safety rights and the company time zone. */
export const foodPage = async (permission: string = 'food_safety.view') => {
  const { requireTenantPermission } = await import('@/lib/forgeTenantAuth')
  const context = await requireTenantPermission(permission)
  const organizationId = context.activeOrganization.id as string
  const userId = context.user.id as string

  const [rights, { data: organization }] = await Promise.all([
    foodRights(organizationId, userId, context.access),
    db().from('organizations').select('timezone').eq('id', organizationId).maybeSingle()
  ])

  return { context, organizationId, userId, rights, timeZone: (organization?.timezone as string) || 'America/Chicago' }
}

export const options = (rows: any[], label: (row: any) => string, key = 'id') =>
  rows.map(row => ({ key: String(row[key]), label: label(row) }))

// ---------------------------------------------------------------------------
// Reports and Forge AI: the same scope, from one effective permission
// ---------------------------------------------------------------------------

/** Rights holding only `view`, from a resolved food_safety.view permission (reports and Forge AI tools). */
export const viewRightsFor = async (
  organizationId: string,
  userId: string,
  permission: EffectivePermission
): Promise<FoodRights> => {
  const view: Grant =
    permission.scope === 'organization'
      ? { locations: null }
      : { locations: (await getTenantScopeAssignments({ organizationId, userId })).locationIds as string[] }

  return { view, record: null, manage: null, verify: null, approve: null, settings: false }
}
