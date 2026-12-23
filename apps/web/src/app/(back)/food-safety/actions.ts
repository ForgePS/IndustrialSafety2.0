'use server'

import { randomUUID } from 'crypto'

import { revalidatePath } from 'next/cache'
import { createServiceRoleClient } from '@repo/supabase/server'

import { writeForgeAudit } from '@/lib/forgeAudit'
import {
  allLotEdges,
  companyWide,
  covers,
  foodRights,
  loadSettings,
  membersWithFoodPermission,
  notifyFood,
  openDeviationCountForLot,
  openFoodCapa,
  recordActivity,
  todayIso,
  traceFrom,
  type FoodRights
} from '@/lib/forgeFoodSafety'
import {
  addDays,
  addMonths,
  canApprovePlan,
  changeStep,
  cleanChangeInput,
  cleanCompletionInput,
  cleanControlInput,
  cleanDeviationCloseout,
  cleanDeviationInput,
  cleanEmpSiteInput,
  cleanHazardInput,
  cleanLinkInput,
  cleanLotInput,
  cleanPlanInput,
  cleanProductInput,
  cleanProgramInput,
  cleanReading,
  cleanSampleInput,
  cleanScheduleTaskInput,
  cleanSettings,
  cleanShipmentInput,
  cleanStepInput,
  cleanSupplierInput,
  cleanVerificationInput,
  createsCycle,
  deviationSeverity,
  empFollowUp,
  initialLotStatus,
  inputUsable,
  isUuid,
  lotMove,
  lotStatusForDisposition,
  nextDueAfter,
  planReadiness,
  recallSummary,
  sampleResult,
  shippable,
  supplierStatusChange,
  supplierUsable
} from '@/lib/forgeFoodSafetyRules'
import { tenantPermissionOrNull } from '@/lib/forgeLotoServer'
import { chunk, selectInChunks } from '@/lib/forgeInChunks'

/**
 * Slice 16: Food Safety actions. Every check is made here, whatever the page showed: signed in, active company,
 * the permission, the record's location in the person's scope, the input, the business rule, then the write,
 * activity and audit, and any Corrective Action or notice that follows. The database guards
 * (20261206100000_s16_food_safety.sql) back each rule up.
 */

type Result = { error?: string; message?: string; id?: string; redirect?: string }

const db = () => createServiceRoleClient() as any

const NOT_FOUND = "That record wasn't found, or you can't change it."
const PATH = '/food-safety'

const withPermission = async (key: string) => {
  const context = await tenantPermissionOrNull('food_safety.' + key)

  if (!context) return null

  const organizationId = context.activeOrganization.id as string
  const userId = context.user.id as string
  const rights = await foodRights(organizationId, userId, context.access)

  return { organizationId, userId, rights }
}

type Who = NonNullable<Awaited<ReturnType<typeof withPermission>>>

const denied = (what: string): Result => ({ error: `You don't have permission to ${what}.` })

const audit = (
  who: Who,
  action: string,
  entityType: string,
  entityId: string,
  afterValue: Record<string, unknown> | null,
  beforeValue: Record<string, unknown> | null = null
) =>
  writeForgeAudit({
    actorUserId: who.userId,
    organizationId: who.organizationId,
    action,
    entityType,
    entityId,
    beforeValue,
    afterValue
  }).catch(() => {})

const activity = (
  who: Who,
  resourceType: Parameters<typeof recordActivity>[0]['resourceType'],
  resourceId: string,
  type: string,
  message: string,
  metadata: Record<string, unknown> = {}
) =>
  recordActivity({
    organizationId: who.organizationId,
    resourceType,
    resourceId,
    type,
    message,
    actorUserId: who.userId,
    metadata
  }).catch(() => {})

const done = (message: string, extra: Partial<Result> = {}): Result => {
  revalidatePath(PATH, 'layout')

  return { message, ...extra }
}

const friendly = (message: string) => {
  if (/forge_food_products_name/.test(message)) return 'A product with that name already exists.'
  if (/forge_food_products_code/.test(message)) return 'Another product already has that code.'
  if (/forge_food_suppliers_name/.test(message)) return 'A supplier with that name already exists.'
  if (/forge_food_lots_number/.test(message)) return 'That lot number is already used.'
  if (/forge_food_controls_code/.test(message)) return 'Another control in this plan already has that code.'
  if (/forge_food_process_steps_plan_id_sequence/.test(message)) return 'Another step already has that number.'
  if (/forge_food_plans_open/.test(message)) return 'A revision of this plan is already being worked on.'
  if (/forge_food_emp_sites_code/.test(message)) return 'Another site in this program has that code.'
  if (/forge_food_lot_links_input_lot_id_output_lot_id/.test(message)) return 'That lot is already an input.'
  if (/violates foreign key/.test(message)) return 'That record is in use and can’t be removed.'

  return 'Unable to save: ' + message.replace(/^.*?ERROR:\s*/, '')
}

const nextNumber = async (organizationId: string, kind: 'plan' | 'deviation' | 'change' | 'trace') => {
  const { data, error } = await db().rpc('next_forge_food_number', { p_organization_id: organizationId, p_kind: kind })

  if (error || !data) throw new Error('Unable to number the record: ' + (error?.message || 'no number'))

  return data as string
}

const locationValid = async (who: Who, locationId: string) => {
  const { data } = await db()
    .from('locations')
    .select('id')
    .eq('organization_id', who.organizationId)
    .eq('id', locationId)
    .maybeSingle()

  return Boolean(data)
}

const memberValid = async (who: Who, userId: string | null) => {
  if (!userId) return true

  const { data } = await db()
    .from('organization_memberships')
    .select('user_id')
    .eq('organization_id', who.organizationId)
    .eq('user_id', userId)
    .eq('is_active', true)
    .maybeSingle()

  return Boolean(data)
}

const notifyHolders = async (
  who: Who,
  permission: string,
  locationId: string | null,
  notice: { kind: string; resourceType: string; resourceId: string; title: string; body: string; link: string }
) => {
  const recipients = await membersWithFoodPermission(who.organizationId, 'food_safety.' + permission, locationId).catch(
    () => [] as string[]
  )

  await notifyFood({ organizationId: who.organizationId, recipients, actorUserId: who.userId, ...notice })
}

// ---------------------------------------------------------------------------
// Settings, products, suppliers
// ---------------------------------------------------------------------------

export const saveSettings = async (input: Record<string, unknown>): Promise<Result> => {
  const who = await withPermission('settings')

  if (!who) return denied('change food safety settings')

  const clean = cleanSettings(input)

  if ('error' in clean) return clean

  const row = {
    organization_id: who.organizationId,
    records_review_days: clean.recordsReviewDays,
    monitoring_grace_minutes: clean.monitoringGraceMinutes,
    warning_days: clean.warningDays,
    mock_recall_target_minutes: clean.mockRecallTargetMinutes,
    supplier_review_months: clean.supplierReviewMonths,
    reanalysis_months: clean.reanalysisMonths,
    updated_by: who.userId,
    updated_at: new Date().toISOString()
  }

  const { error } = await db().from('forge_food_settings').upsert(row, { onConflict: 'organization_id' })

  if (error) return { error: friendly(error.message) }
  await audit(who, 'food_settings.updated', 'food_settings', who.organizationId, row)

  return done('Settings saved.')
}

export const saveProduct = async (input: Record<string, unknown>): Promise<Result> => {
  const who = await withPermission('manage')

  if (!who || !companyWide(who.rights.manage)) return denied('manage products (company-wide manage is needed)')

  const clean = cleanProductInput(input)

  if ('error' in clean) return clean

  const id = input.id ? String(input.id) : null
  const supabase = db()
  let before: any = null

  if (id) {
    const { data } = await supabase
      .from('forge_food_products')
      .select('*')
      .eq('organization_id', who.organizationId)
      .eq('id', id)
      .is('archived_at', null)
      .maybeSingle()

    if (!data) return { error: NOT_FOUND }
    before = data
  }

  const row = {
    organization_id: who.organizationId,
    name: clean.name,
    code: clean.code,
    description: clean.description,
    intended_use: clean.intendedUse,
    allergens: clean.allergens,
    shelf_life_days: clean.shelfLifeDays,
    updated_by: who.userId,
    updated_at: new Date().toISOString()
  }

  const { data, error } = before
    ? await supabase.from('forge_food_products').update(row).eq('id', before.id).select('id').single()
    : await supabase
        .from('forge_food_products')
        .insert({ ...row, created_by: who.userId })
        .select('id')
        .single()

  if (error || !data) return { error: friendly(error?.message || 'no record') }

  await audit(who, before ? 'food_product.updated' : 'food_product.created', 'food_product', data.id, row, before)

  if (before && before.allergens.join() !== clean.allergens.join()) {
    await activity(
      who,
      'product',
      data.id,
      'allergens_changed',
      `Allergen profile changed from [${before.allergens.join(', ') || 'none'}] to [${clean.allergens.join(', ') || 'none'}].`
    )
  }

  return done(before ? 'Product saved.' : 'Product added.', { id: data.id })
}

export const archiveProduct = async (id: string): Promise<Result> => {
  const who = await withPermission('manage')

  if (!who || !companyWide(who.rights.manage)) return denied('manage products')

  const { data, error } = await db()
    .from('forge_food_products')
    .update({ archived_at: new Date().toISOString(), updated_by: who.userId, updated_at: new Date().toISOString() })
    .eq('organization_id', who.organizationId)
    .eq('id', id)
    .is('archived_at', null)
    .select('id')

  if (error) return { error: friendly(error.message) }
  if (!data?.length) return { error: NOT_FOUND }
  await audit(who, 'food_product.archived', 'food_product', id, null)

  return done('Product archived. Plans and lots keep it in their history.')
}

export const saveSupplier = async (input: Record<string, unknown>): Promise<Result> => {
  const who = await withPermission('manage')

  if (!who || !companyWide(who.rights.manage)) return denied('manage suppliers (company-wide manage is needed)')

  const clean = cleanSupplierInput(input)

  if ('error' in clean) return clean

  const id = input.id ? String(input.id) : null
  const supabase = db()
  let before: any = null

  if (id) {
    const { data } = await supabase
      .from('forge_food_suppliers')
      .select('*')
      .eq('organization_id', who.organizationId)
      .eq('id', id)
      .is('archived_at', null)
      .maybeSingle()

    if (!data) return { error: NOT_FOUND }
    before = data
  }

  const row = {
    organization_id: who.organizationId,
    name: clean.name,
    contact_name: clean.contactName,
    contact_email: clean.contactEmail,
    contact_phone: clean.contactPhone,
    materials: clean.materials,
    risk_level: clean.riskLevel,
    notes: clean.notes,
    updated_by: who.userId,
    updated_at: new Date().toISOString()
  }

  const { data, error } = before
    ? await supabase.from('forge_food_suppliers').update(row).eq('id', before.id).select('id').single()
    : await supabase
        .from('forge_food_suppliers')
        .insert({ ...row, created_by: who.userId })
        .select('id')
        .single()

  if (error || !data) return { error: friendly(error?.message || 'no record') }

  await audit(who, before ? 'food_supplier.updated' : 'food_supplier.created', 'food_supplier', data.id, row, before)
  if (!before) await activity(who, 'supplier', data.id, 'created', 'Supplier added, pending approval.')

  return done(
    before
      ? 'Supplier saved.'
      : 'Supplier added. It needs approval before its materials can be received without a hold.',
    { id: data.id }
  )
}

/** Approve, conditionally approve, suspend or disapprove a supplier (company-wide food_safety.approve). */
export const setSupplierStatus = async (id: string, input: Record<string, unknown>): Promise<Result> => {
  const who = await withPermission('approve')

  if (!who || !companyWide(who.rights.approve)) return denied('approve suppliers (company-wide approval is needed)')

  const { data: supplier } = await db()
    .from('forge_food_suppliers')
    .select('*')
    .eq('organization_id', who.organizationId)
    .eq('id', id)
    .is('archived_at', null)
    .maybeSingle()

  if (!supplier) return { error: NOT_FOUND }

  const status = String(input.status || '')

  const reason =
    String(input.reason || '')
      .trim()
      .slice(0, 500) || null

  const check = supplierStatusChange(supplier.status, status, reason)

  if ('error' in check) return check

  const settings = await loadSettings(who.organizationId)
  const today = todayIso()
  const usable = supplierUsable(status)

  const change = {
    status,
    status_reason: reason,
    status_changed_by: who.userId,
    status_changed_at: new Date().toISOString(),
    approved_on: usable ? today : supplier.approved_on,
    next_review_on: usable ? addMonths(today, settings.supplierReviewMonths) : supplier.next_review_on,
    updated_by: who.userId,
    updated_at: new Date().toISOString()
  }

  const { error } = await db().from('forge_food_suppliers').update(change).eq('id', supplier.id)

  if (error) return { error: friendly(error.message) }

  await audit(who, 'food_supplier.status_changed', 'food_supplier', supplier.id, change, { status: supplier.status })
  await activity(
    who,
    'supplier',
    supplier.id,
    'status_changed',
    `Status changed to ${status}${reason ? ': ' + reason : ''}.`
  )

  return done(
    usable
      ? `Supplier ${status === 'conditional' ? 'conditionally approved' : 'approved'}. Next review ${change.next_review_on}.`
      : 'Supplier status changed. New receipts from it will go on hold.'
  )
}

// ---------------------------------------------------------------------------
// Plans
// ---------------------------------------------------------------------------

/** A plan the person can see and work on with `key`, or null. */
const planFor = async (who: Who, planId: string, grant: keyof FoodRights) => {
  if (!isUuid(planId)) return null

  const { data: plan } = await db()
    .from('forge_food_plans')
    .select('*')
    .eq('organization_id', who.organizationId)
    .eq('id', planId)
    .maybeSingle()

  if (!plan || !covers(who.rights[grant] as any, plan.location_id)) return null

  return plan
}

const productsValid = async (who: Who, productIds: string[]) => {
  if (!productIds.length) return true

  const { data } = await db()
    .from('forge_food_products')
    .select('id')
    .eq('organization_id', who.organizationId)
    .in('id', productIds)
    .is('archived_at', null)

  return (data || []).length === productIds.length
}

export const createPlan = async (input: Record<string, unknown>): Promise<Result> => {
  const who = await withPermission('manage')

  if (!who) return denied('write food safety plans')

  const clean = cleanPlanInput(input)

  if ('error' in clean) return clean
  if (!covers(who.rights.manage, clean.locationId) || !(await locationValid(who, clean.locationId)))
    return { error: 'Pick one of your locations.' }
  if (!(await productsValid(who, clean.productIds))) return { error: 'Pick products from the list.' }
  if (!(await memberValid(who, clean.pcqiUserId))) return { error: 'The PCQI must be an active member of the company.' }

  const id = randomUUID()

  const row = {
    id,
    organization_id: who.organizationId,
    location_id: clean.locationId,
    plan_family_id: id,
    version: 1,
    plan_number: await nextNumber(who.organizationId, 'plan'),
    title: clean.title,
    scope_description: clean.scope,
    pcqi_user_id: clean.pcqiUserId,
    created_by: who.userId,
    updated_by: who.userId
  }

  const supabase = db()
  const { error } = await supabase.from('forge_food_plans').insert(row)

  if (error) return { error: friendly(error.message) }

  if (clean.productIds.length) {
    const { error: productError } = await supabase
      .from('forge_food_plan_products')
      .insert(
        clean.productIds.map(productId => ({ organization_id: who.organizationId, plan_id: id, product_id: productId }))
      )

    if (productError) {
      await supabase.from('forge_food_plans').delete().eq('id', id)

      return { error: friendly(productError.message) }
    }
  }

  await audit(who, 'food_plan.created', 'food_plan', id, row)
  await activity(who, 'plan', id, 'created', `Plan ${row.plan_number} drafted.`)

  return done('Plan drafted. Add the process steps, hazard analysis and controls.', {
    id,
    redirect: '/food-safety/plans/' + id
  })
}

export const updatePlan = async (planId: string, input: Record<string, unknown>): Promise<Result> => {
  const who = await withPermission('manage')

  if (!who) return denied('write food safety plans')

  const plan = await planFor(who, planId, 'manage')

  if (!plan) return { error: NOT_FOUND }
  if (plan.status !== 'draft')
    return { error: 'Only a draft can be edited. Revise an approved plan through a change request.' }

  const clean = cleanPlanInput({ ...input, locationId: plan.version > 1 ? plan.location_id : input.locationId })

  if ('error' in clean) return clean
  if (!covers(who.rights.manage, clean.locationId) || !(await locationValid(who, clean.locationId)))
    return { error: 'Pick one of your locations.' }
  if (!(await productsValid(who, clean.productIds))) return { error: 'Pick products from the list.' }
  if (!(await memberValid(who, clean.pcqiUserId))) return { error: 'The PCQI must be an active member of the company.' }

  const supabase = db()

  const change = {
    title: clean.title,
    scope_description: clean.scope,
    location_id: clean.locationId,
    pcqi_user_id: clean.pcqiUserId,
    updated_by: who.userId,
    updated_at: new Date().toISOString()
  }

  const { error } = await supabase.from('forge_food_plans').update(change).eq('id', plan.id).eq('status', 'draft')

  if (error) return { error: friendly(error.message) }

  const { data: current } = await supabase.from('forge_food_plan_products').select('product_id').eq('plan_id', plan.id)
  const have = new Set<string>((current || []).map((row: any) => row.product_id))
  const add = clean.productIds.filter(productId => !have.has(productId))
  const remove = [...have].filter(productId => !clean.productIds.includes(productId))

  if (add.length)
    await supabase
      .from('forge_food_plan_products')
      .insert(add.map(productId => ({ organization_id: who.organizationId, plan_id: plan.id, product_id: productId })))
  if (remove.length)
    await supabase.from('forge_food_plan_products').delete().eq('plan_id', plan.id).in('product_id', remove)

  await audit(who, 'food_plan.updated', 'food_plan', plan.id, { ...change, products: clean.productIds }, plan)

  return done('Plan saved.')
}

const draftContent = async (who: Who, planId: string) => {
  const plan = await planFor(who, planId, 'manage')

  if (!plan) return { error: NOT_FOUND }
  if (plan.status !== 'draft')
    return { error: 'Only a draft plan can be edited. Revise an approved plan through a change request.' }

  return { plan }
}

export const addStep = async (planId: string, input: Record<string, unknown>): Promise<Result> => {
  const who = await withPermission('manage')

  if (!who) return denied('write food safety plans')

  const found = await draftContent(who, planId)

  if ('error' in found) return found as Result

  const clean = cleanStepInput(input)

  if ('error' in clean) return clean

  const row = {
    organization_id: who.organizationId,
    plan_id: found.plan.id,
    sequence: clean.sequence,
    name: clean.name,
    step_type: clean.stepType,
    description: clean.description
  }

  const { data, error } = await db().from('forge_food_process_steps').insert(row).select('id').single()

  if (error || !data) return { error: friendly(error?.message || 'no record') }
  await audit(who, 'food_plan.step_added', 'food_plan', found.plan.id, row)

  return done('Step added.', { id: data.id })
}

export const addHazard = async (planId: string, input: Record<string, unknown>): Promise<Result> => {
  const who = await withPermission('manage')

  if (!who) return denied('write food safety plans')

  const found = await draftContent(who, planId)

  if ('error' in found) return found as Result

  const clean = cleanHazardInput(input)

  if ('error' in clean) return clean

  const row = {
    organization_id: who.organizationId,
    plan_id: found.plan.id,
    step_id: clean.stepId,
    hazard_type: clean.hazardType,
    description: clean.description,
    severity: clean.severity,
    likelihood: clean.likelihood,
    requires_control: clean.requiresControl,
    justification: clean.justification
  }

  const { data, error } = await db().from('forge_food_hazards').insert(row).select('id').single()

  if (error || !data) return { error: friendly(error?.message || 'no record') }
  await audit(who, 'food_plan.hazard_added', 'food_plan', found.plan.id, row)

  return done(
    clean.requiresControl
      ? 'Hazard added. It needs a preventive control before the plan can be submitted.'
      : 'Hazard added.',
    { id: data.id }
  )
}

export const addControl = async (planId: string, input: Record<string, unknown>): Promise<Result> => {
  const who = await withPermission('manage')

  if (!who) return denied('write food safety plans')

  const found = await draftContent(who, planId)

  if ('error' in found) return found as Result

  const clean = cleanControlInput(input)

  if ('error' in clean) return clean

  const row = {
    organization_id: who.organizationId,
    plan_id: found.plan.id,
    step_id: clean.stepId,
    hazard_id: clean.hazardId,
    control_type: clean.controlType,
    code: clean.code,
    name: clean.name,
    measure_type: clean.measureType,
    parameter: clean.parameter,
    unit: clean.unit,
    critical_min: clean.criticalMin,
    critical_max: clean.criticalMax,
    monitoring_procedure: clean.monitoringProcedure,
    frequency_minutes: clean.frequencyMinutes,
    corrective_action_procedure: clean.correctiveActionProcedure,
    verification_procedure: clean.verificationProcedure
  }

  const { data, error } = await db().from('forge_food_controls').insert(row).select('id').single()

  if (error || !data) return { error: friendly(error?.message || 'no record') }
  await audit(who, 'food_plan.control_added', 'food_plan', found.plan.id, row)

  return done(`${clean.code} added.`, { id: data.id })
}

const CONTENT_TABLES: Record<string, string> = {
  step: 'forge_food_process_steps',
  hazard: 'forge_food_hazards',
  control: 'forge_food_controls'
}

/** Removes a step, hazard or control from a draft plan (the database refuses it on anything but a draft). */
export const removePlanItem = async (planId: string, kind: string, itemId: string): Promise<Result> => {
  const who = await withPermission('manage')

  if (!who) return denied('write food safety plans')

  const found = await draftContent(who, planId)

  if ('error' in found) return found as Result

  const table = CONTENT_TABLES[kind]

  if (!table || !isUuid(itemId)) return { error: NOT_FOUND }

  const { data, error } = await db().from(table).delete().eq('plan_id', found.plan.id).eq('id', itemId).select('id')

  if (error) return { error: friendly(error.message) }
  if (!data?.length) return { error: NOT_FOUND }
  await audit(who, `food_plan.${kind}_removed`, 'food_plan', found.plan.id, { id: itemId })

  return done('Removed.')
}

export const submitPlan = async (planId: string): Promise<Result> => {
  const who = await withPermission('manage')

  if (!who) return denied('submit food safety plans')

  const found = await draftContent(who, planId)

  if ('error' in found) return found as Result

  const supabase = db()

  const [{ data: steps }, { data: hazards }, { data: controls }, { count }] = await Promise.all([
    supabase.from('forge_food_process_steps').select('id, name').eq('plan_id', found.plan.id),
    supabase.from('forge_food_hazards').select('id, description, requires_control').eq('plan_id', found.plan.id),
    supabase.from('forge_food_controls').select('*').eq('plan_id', found.plan.id),
    supabase
      .from('forge_food_plan_products')
      .select('product_id', { count: 'exact', head: true })
      .eq('plan_id', found.plan.id)
  ])

  const problems = planReadiness({
    steps: steps || [],
    hazards: hazards || [],
    controls: controls || [],
    productCount: count || 0
  })

  if (problems.length) return { error: 'Not ready for review: ' + problems.map(problem => problem.message).join(' ') }

  const { data, error } = await supabase
    .from('forge_food_plans')
    .update({
      status: 'in_review',
      submitted_by: who.userId,
      submitted_at: new Date().toISOString(),
      return_reason: null,
      updated_by: who.userId,
      updated_at: new Date().toISOString()
    })
    .eq('id', found.plan.id)
    .eq('status', 'draft')
    .select('id')

  if (error) return { error: friendly(error.message) }
  if (!data?.length) return { error: 'It was already submitted.' }

  await audit(who, 'food_plan.submitted', 'food_plan', found.plan.id, { status: 'in_review' })
  await activity(who, 'plan', found.plan.id, 'submitted', `Version ${found.plan.version} submitted for approval.`)
  await notifyHolders(who, 'approve', found.plan.location_id, {
    kind: 'plan_submitted',
    resourceType: 'food_plan',
    resourceId: found.plan.id,
    title: `Food safety plan ${found.plan.plan_number} v${found.plan.version} needs approval`,
    body: `"${found.plan.title}" was submitted for approval.`,
    link: '/food-safety/plans/' + found.plan.id
  })

  return done('Submitted for approval.')
}

export const returnPlan = async (planId: string, input: Record<string, unknown>): Promise<Result> => {
  const who = await withPermission('approve')

  if (!who) return denied('review food safety plans')

  const plan = await planFor(who, planId, 'approve')

  if (!plan) return { error: NOT_FOUND }
  if (plan.status !== 'in_review') return { error: 'Only a plan in review can be sent back.' }

  const reason = String(input.reason || '')
    .trim()
    .slice(0, 1000)

  if (!reason) return { error: 'Say what needs to change.' }

  const { error } = await db()
    .from('forge_food_plans')
    .update({ status: 'draft', return_reason: reason, updated_by: who.userId, updated_at: new Date().toISOString() })
    .eq('id', plan.id)
    .eq('status', 'in_review')

  if (error) return { error: friendly(error.message) }

  await audit(who, 'food_plan.returned', 'food_plan', plan.id, { reason })
  await activity(who, 'plan', plan.id, 'returned', 'Sent back to draft: ' + reason)

  if (plan.submitted_by) {
    await notifyFood({
      organizationId: who.organizationId,
      recipients: [plan.submitted_by],
      actorUserId: who.userId,
      kind: 'plan_returned',
      resourceType: 'food_plan',
      resourceId: plan.id,
      title: `Food safety plan ${plan.plan_number} was sent back`,
      body: reason,
      link: '/food-safety/plans/' + plan.id
    })
  }

  return done('Sent back to draft.')
}

export const approvePlan = async (planId: string): Promise<Result> => {
  const who = await withPermission('approve')

  if (!who) return denied('approve food safety plans')

  const plan = await planFor(who, planId, 'approve')

  if (!plan) return { error: NOT_FOUND }

  const check = canApprovePlan({ status: plan.status, submittedBy: plan.submitted_by, approverId: who.userId })

  if ('error' in check) return check

  const settings = await loadSettings(who.organizationId)

  const { error } = await db().rpc('forge_food_approve_plan', {
    p_organization_id: who.organizationId,
    p_plan_id: plan.id,
    p_actor: who.userId,
    p_reanalysis_months: settings.reanalysisMonths
  })

  if (error) return { error: friendly(error.message) }

  await audit(who, 'food_plan.approved', 'food_plan', plan.id, {
    version: plan.version,
    reanalysis_months: settings.reanalysisMonths
  })
  await activity(
    who,
    'plan',
    plan.id,
    'approved',
    `Version ${plan.version} approved${plan.version > 1 ? '; the previous version is superseded' : ''}. Monitoring now runs against this version.`
  )

  if (plan.submitted_by) {
    await notifyFood({
      organizationId: who.organizationId,
      recipients: [plan.submitted_by],
      actorUserId: who.userId,
      kind: 'plan_approved',
      resourceType: 'food_plan',
      resourceId: plan.id,
      title: `Food safety plan ${plan.plan_number} v${plan.version} approved`,
      body: `"${plan.title}" is approved and in effect.`,
      link: '/food-safety/plans/' + plan.id
    })
  }

  return done(`Approved. Reanalysis due in ${settings.reanalysisMonths} months.`)
}

export const retirePlan = async (planId: string, input: Record<string, unknown>): Promise<Result> => {
  const who = await withPermission('approve')

  if (!who) return denied('retire food safety plans')

  const plan = await planFor(who, planId, 'approve')

  if (!plan) return { error: NOT_FOUND }
  if (!['draft', 'approved'].includes(plan.status)) return { error: 'Only a draft or approved plan can be retired.' }

  const reason = String(input.reason || '')
    .trim()
    .slice(0, 500)

  if (!reason) return { error: 'Give the reason.' }

  const { error } = await db()
    .from('forge_food_plans')
    .update({ status: 'retired', retired_reason: reason, updated_by: who.userId, updated_at: new Date().toISOString() })
    .eq('id', plan.id)

  if (error) return { error: friendly(error.message) }

  await audit(who, 'food_plan.retired', 'food_plan', plan.id, { reason }, { status: plan.status })
  await activity(who, 'plan', plan.id, 'retired', 'Retired: ' + reason)

  return done('Plan retired. Its records stay in the history.')
}

export const deleteDraftPlan = async (planId: string): Promise<Result> => {
  const who = await withPermission('manage')

  if (!who) return denied('write food safety plans')

  const plan = await planFor(who, planId, 'manage')

  if (!plan) return { error: NOT_FOUND }
  if (plan.status !== 'draft') return { error: 'Only a draft can be deleted.' }

  const supabase = db()

  if (plan.change_id)
    await supabase
      .from('forge_food_changes')
      .update({ revision_plan_id: null, updated_at: new Date().toISOString() })
      .eq('id', plan.change_id)
      .eq('revision_plan_id', plan.id)

  const { error } = await supabase.from('forge_food_plans').delete().eq('id', plan.id).eq('status', 'draft')

  if (error) return { error: friendly(error.message) }
  await audit(who, 'food_plan.draft_deleted', 'food_plan', plan.id, null, plan)

  return done('Draft deleted.', { redirect: '/food-safety/plans' })
}

// ---------------------------------------------------------------------------
// Monitoring
// ---------------------------------------------------------------------------

/**
 * Records a monitoring reading. The database checks it against the critical limits; a reading outside them opens
 * a deviation and holds the named lot in the same transaction. Here: open the Corrective Action and tell the
 * people who manage food safety at that location.
 */
export const recordReading = async (input: Record<string, unknown>): Promise<Result> => {
  const who = await withPermission('record')

  if (!who) return denied('record food safety checks')

  const supabase = db()
  const controlId = String(input.controlId || '')

  if (!isUuid(controlId)) return { error: 'Pick the control you are monitoring.' }

  const { data: control } = await supabase
    .from('forge_food_controls')
    .select('*, forge_food_plans(id, organization_id, location_id, status, plan_number)')
    .eq('organization_id', who.organizationId)
    .eq('id', controlId)
    .maybeSingle()

  const plan = control?.forge_food_plans

  if (!control || !plan || !covers(who.rights.record, plan.location_id)) return { error: NOT_FOUND }
  if (plan.status !== 'approved' || !control.active) return { error: 'That control is not part of an approved plan.' }

  const clean = cleanReading(input, control.measure_type, new Date().toISOString())

  if ('error' in clean) return clean

  if (clean.lotId) {
    const { data: lot } = await supabase
      .from('forge_food_lots')
      .select('id, location_id')
      .eq('organization_id', who.organizationId)
      .eq('id', clean.lotId)
      .maybeSingle()

    if (!lot || lot.location_id !== plan.location_id) return { error: 'Pick a lot from this facility.' }
  }

  const row = {
    organization_id: who.organizationId,
    plan_id: plan.id,
    control_id: control.id,
    location_id: plan.location_id,
    lot_id: clean.lotId,
    recorded_at: clean.recordedAt || new Date().toISOString(),
    recorded_by: who.userId,
    numeric_value: clean.numericValue,
    passed: clean.passed,
    notes: clean.notes
  }

  const { data: log, error } = await supabase
    .from('forge_food_monitoring_logs')
    .insert(row)
    .select('id, within_limits')
    .single()

  if (error || !log) return { error: friendly(error?.message || 'no record') }

  await audit(who, 'food_monitoring.recorded', 'food_monitoring_log', log.id, {
    ...row,
    within_limits: log.within_limits
  })

  if (log.within_limits) return done(`${control.code} recorded: within limits.`, { id: log.id })

  const { data: deviation } = await supabase
    .from('forge_food_deviations')
    .select('id, deviation_number, description, location_id')
    .eq('monitoring_log_id', log.id)
    .maybeSingle()

  if (deviation) {
    const capa = await openFoodCapa({
      organizationId: who.organizationId,
      actorUserId: who.userId,
      sourceId: deviation.id,
      reference: deviation.deviation_number,
      title: `${deviation.deviation_number}: ${control.code} ${control.name} outside critical limit`,
      description:
        deviation.description +
        (control.corrective_action_procedure
          ? '\n\nCorrective action procedure: ' + control.corrective_action_procedure
          : ''),
      severity: deviationSeverity(control.control_type),
      locationId: deviation.location_id,
      containment: clean.lotId
        ? 'The lot named on the reading was put on hold automatically.'
        : 'Identify and hold product made since the last in-limit reading.',
      dueDays: 3
    })

    if (!('error' in capa))
      await supabase
        .from('forge_food_deviations')
        .update({ capa_id: capa.id, updated_at: new Date().toISOString() })
        .eq('id', deviation.id)
        .is('capa_id', null)

    await notifyHolders(who, 'manage', deviation.location_id, {
      kind: 'deviation_opened',
      resourceType: 'food_deviation',
      resourceId: deviation.id,
      title: `Critical limit deviation ${deviation.deviation_number} (${control.code})`,
      body: deviation.description,
      link: '/food-safety/deviations/' + deviation.id
    })

    return done(
      `Outside the critical limit. Deviation ${deviation.deviation_number} opened${clean.lotId ? ' and the lot is on hold' : ''}. Follow ${control.code}'s corrective action procedure.`,
      {
        id: log.id,
        redirect: '/food-safety/deviations/' + deviation.id
      }
    )
  }

  return done('Recorded outside the limit.', { id: log.id })
}

/** Signs off monitoring records as reviewed (117.165(a)(4)). The person's own records are skipped. */
export const reviewLogs = async (input: Record<string, unknown>): Promise<Result> => {
  const who = await withPermission('verify')

  if (!who) return denied('review food safety records')

  const ids = [...new Set((Array.isArray(input.logIds) ? input.logIds : [input.logIds]).map(String))]
    .filter(isUuid)
    .slice(0, 500)

  if (!ids.length) return { error: 'Pick the records to review.' }

  const supabase = db()

  // Up to 500 ids: read and sign off a slice at a time so the URL stays under the gateway's limit.
  const { data: logs } = await selectInChunks<any>(ids, slice =>
    supabase
      .from('forge_food_monitoring_logs')
      .select('id, location_id, recorded_by, reviewed_at, voided_at')
      .eq('organization_id', who.organizationId)
      .in('id', slice)
      .order('id')
  )

  const eligible = (logs || []).filter(
    (log: any) =>
      covers(who.rights.verify, log.location_id) && !log.reviewed_at && !log.voided_at && log.recorded_by !== who.userId
  )

  const skippedOwn = (logs || []).filter((log: any) => log.recorded_by === who.userId).length

  if (!eligible.length)
    return { error: skippedOwn ? "You can't review your own records. Someone else has to." : 'Nothing to review.' }

  const reviewedAt = new Date().toISOString()

  for (const slice of chunk(eligible.map((log: any) => log.id as string))) {
    const { error } = await supabase
      .from('forge_food_monitoring_logs')
      .update({ reviewed_by: who.userId, reviewed_at: reviewedAt })
      .in('id', slice)
      .is('reviewed_at', null)

    if (error) return { error: friendly(error.message) }
  }

  await audit(who, 'food_monitoring.reviewed', 'food_monitoring_log', eligible[0].id, {
    count: eligible.length,
    ids: eligible.map((log: any) => log.id)
  })

  return done(
    `${eligible.length} record${eligible.length === 1 ? '' : 's'} reviewed.${skippedOwn ? ` ${skippedOwn} of your own skipped.` : ''}`
  )
}

export const voidLog = async (logId: string, input: Record<string, unknown>): Promise<Result> => {
  const who = await withPermission('manage')

  if (!who) return denied('void food safety records')

  const reason = String(input.reason || '')
    .trim()
    .slice(0, 500)

  if (!reason) return { error: 'Give the reason (for example, the wrong control or a mistyped value).' }

  const supabase = db()

  const { data: log } = await supabase
    .from('forge_food_monitoring_logs')
    .select('id, location_id, voided_at, within_limits')
    .eq('organization_id', who.organizationId)
    .eq('id', logId)
    .maybeSingle()

  if (!log || !covers(who.rights.manage, log.location_id)) return { error: NOT_FOUND }
  if (log.voided_at) return { error: 'Already voided.' }
  if (!log.within_limits)
    return { error: "A reading that opened a deviation can't be voided. Void the deviation instead, with the reason." }

  const { error } = await supabase
    .from('forge_food_monitoring_logs')
    .update({ voided_at: new Date().toISOString(), voided_by: who.userId, void_reason: reason })
    .eq('id', log.id)
    .is('voided_at', null)

  if (error) return { error: friendly(error.message) }
  await audit(who, 'food_monitoring.voided', 'food_monitoring_log', log.id, { reason })

  return done('Record voided. It stays in the history.')
}

// ---------------------------------------------------------------------------
// Deviations
// ---------------------------------------------------------------------------

const deviationFor = async (who: Who, id: string, grant: keyof FoodRights) => {
  if (!isUuid(id)) return null

  const { data } = await db()
    .from('forge_food_deviations')
    .select('*, forge_food_controls(code, control_type)')
    .eq('organization_id', who.organizationId)
    .eq('id', id)
    .maybeSingle()

  return data && covers(who.rights[grant] as any, data.location_id) ? data : null
}

/** Records a deviation found outside monitoring (an observation, a complaint, a failed pre-op), and holds lots. */
export const createDeviation = async (input: Record<string, unknown>): Promise<Result> => {
  const who = await withPermission('manage')

  if (!who) return denied('record deviations')

  const clean = cleanDeviationInput(input)

  if ('error' in clean) return clean

  const supabase = db()
  const plan = await planFor(who, clean.planId, 'manage')

  if (!plan || plan.status !== 'approved') return { error: 'Pick an approved plan at one of your locations.' }

  let control: any = null

  if (clean.controlId) {
    const { data } = await supabase
      .from('forge_food_controls')
      .select('id, code, control_type')
      .eq('plan_id', plan.id)
      .eq('id', clean.controlId)
      .maybeSingle()

    if (!data) return { error: 'Pick a control from this plan.' }
    control = data
  }

  const lots: any[] = []

  if (clean.lotIds.length) {
    const { data } = await supabase
      .from('forge_food_lots')
      .select('id, lot_number, status, location_id')
      .eq('organization_id', who.organizationId)
      .in('id', clean.lotIds)

    if (
      (data || []).length !== clean.lotIds.length ||
      (data || []).some((lot: any) => !covers(who.rights.manage, lot.location_id))
    )
      return { error: 'Pick lots from your locations.' }
    lots.push(...(data || []))
  }

  const row = {
    organization_id: who.organizationId,
    deviation_number: await nextNumber(who.organizationId, 'deviation'),
    plan_id: plan.id,
    control_id: control?.id || null,
    location_id: plan.location_id,
    detected_at: clean.detectedAt || new Date().toISOString(),
    detected_by: who.userId,
    description: clean.description,
    immediate_action: clean.immediateAction,
    disposition: lots.length ? 'hold' : 'pending'
  }

  const { data: deviation, error } = await supabase
    .from('forge_food_deviations')
    .insert(row)
    .select('id, deviation_number')
    .single()

  if (error || !deviation) return { error: friendly(error?.message || 'no record') }

  if (lots.length) {
    await supabase
      .from('forge_food_deviation_lots')
      .insert(lots.map(lot => ({ organization_id: who.organizationId, deviation_id: deviation.id, lot_id: lot.id })))

    for (const lot of lots.filter(item => ['pending', 'released'].includes(item.status))) {
      await supabase
        .from('forge_food_lots')
        .update({
          status: 'on_hold',
          status_reason: `Held by deviation ${deviation.deviation_number}.`,
          status_changed_by: who.userId,
          status_changed_at: new Date().toISOString(),
          updated_at: new Date().toISOString()
        })
        .eq('id', lot.id)
      await activity(who, 'lot', lot.id, 'held', `Put on hold by deviation ${deviation.deviation_number}.`)
    }
  }

  const capa = await openFoodCapa({
    organizationId: who.organizationId,
    actorUserId: who.userId,
    sourceId: deviation.id,
    reference: deviation.deviation_number,
    title: `${deviation.deviation_number}: ${control ? control.code + ' ' : ''}food safety deviation`,
    description: clean.description,
    severity: deviationSeverity(control?.control_type || null),
    locationId: plan.location_id,
    containment: clean.immediateAction,
    dueDays: 7
  })

  if (!('error' in capa))
    await supabase.from('forge_food_deviations').update({ capa_id: capa.id }).eq('id', deviation.id)

  await audit(who, 'food_deviation.created', 'food_deviation', deviation.id, {
    ...row,
    lots: lots.map(lot => lot.lot_number)
  })
  await activity(
    who,
    'deviation',
    deviation.id,
    'opened',
    `Deviation recorded${lots.length ? '; ' + lots.length + ' lot(s) on hold' : ''}.`
  )
  await notifyHolders(who, 'manage', plan.location_id, {
    kind: 'deviation_opened',
    resourceType: 'food_deviation',
    resourceId: deviation.id,
    title: `Food safety deviation ${deviation.deviation_number}`,
    body: clean.description,
    link: '/food-safety/deviations/' + deviation.id
  })

  return done(`Deviation ${deviation.deviation_number} recorded.`, {
    id: deviation.id,
    redirect: '/food-safety/deviations/' + deviation.id
  })
}

/** Records the 117.150 corrective action: root cause, correction, prevention and the affected food's disposition. */
export const correctDeviation = async (id: string, input: Record<string, unknown>): Promise<Result> => {
  const who = await withPermission('manage')

  if (!who) return denied('record corrective actions')

  const deviation = await deviationFor(who, id, 'manage')

  if (!deviation) return { error: NOT_FOUND }
  if (deviation.status !== 'open') return { error: 'Only an open deviation can be corrected.' }

  const supabase = db()

  const { data: lotLinks } = await supabase
    .from('forge_food_deviation_lots')
    .select('lot_id')
    .eq('deviation_id', deviation.id)

  const lotIds = (lotLinks || []).map((row: any) => row.lot_id)
  const clean = cleanDeviationCloseout(input, lotIds.length > 0)

  if ('error' in clean) return clean

  const change = {
    status: 'corrected',
    root_cause: clean.rootCause,
    corrective_action: clean.correctiveAction,
    prevent_recurrence: clean.preventRecurrence,
    disposition: clean.disposition,
    reanalysis_needed: clean.reanalysisNeeded,
    corrected_by: who.userId,
    corrected_at: new Date().toISOString(),
    updated_at: new Date().toISOString()
  }

  const { error } = await supabase
    .from('forge_food_deviations')
    .update(change)
    .eq('id', deviation.id)
    .eq('status', 'open')

  if (error) return { error: friendly(error.message) }

  await audit(who, 'food_deviation.corrected', 'food_deviation', deviation.id, change, deviation)
  await activity(
    who,
    'deviation',
    deviation.id,
    'corrected',
    `Corrective action recorded; disposition: ${clean.disposition.replace(/_/g, ' ')}. Awaiting records review.`
  )
  await notifyHolders(who, 'verify', deviation.location_id, {
    kind: 'deviation_corrected',
    resourceType: 'food_deviation',
    resourceId: deviation.id,
    title: `Deviation ${deviation.deviation_number} needs records review`,
    body: 'The corrective action was recorded. Review and close it.',
    link: '/food-safety/deviations/' + deviation.id
  })

  return done('Corrective action recorded. Someone else with verify permission reviews and closes it.')
}

/**
 * Closes a corrected deviation after review (someone other than the person who recorded the correction). Held
 * lots take the disposition: released, released after rework, rejected (diverted) or destroyed.
 */
export const closeDeviation = async (id: string): Promise<Result> => {
  const who = await withPermission('verify')

  if (!who) return denied('close deviations')

  const deviation = await deviationFor(who, id, 'verify')

  if (!deviation) return { error: NOT_FOUND }
  if (deviation.status !== 'corrected') return { error: 'Record the corrective action first.' }
  if (deviation.corrected_by === who.userId)
    return { error: 'Someone other than the person who recorded the corrective action must close it.' }

  const supabase = db()

  const { error } = await supabase
    .from('forge_food_deviations')
    .update({
      status: 'closed',
      closed_by: who.userId,
      closed_at: new Date().toISOString(),
      updated_at: new Date().toISOString()
    })
    .eq('id', deviation.id)
    .eq('status', 'corrected')

  if (error) return { error: friendly(error.message) }

  const nextStatus = lotStatusForDisposition(deviation.disposition)
  let moved = 0

  if (nextStatus) {
    const { data: links } = await supabase
      .from('forge_food_deviation_lots')
      .select('lot_id, forge_food_lots(id, status)')
      .eq('deviation_id', deviation.id)

    for (const link of links || []) {
      const lot = link.forge_food_lots

      if (!lot || lot.status !== 'on_hold') continue

      // Another open deviation still holds it.
      if ((await openDeviationCountForLot(lot.id)) > 0) continue

      await supabase
        .from('forge_food_lots')
        .update({
          status: nextStatus,
          status_reason: `Disposition of deviation ${deviation.deviation_number}: ${deviation.disposition.replace(/_/g, ' ')}.`,
          status_changed_by: who.userId,
          status_changed_at: new Date().toISOString(),
          updated_at: new Date().toISOString()
        })
        .eq('id', lot.id)
        .eq('status', 'on_hold')
      await activity(
        who,
        'lot',
        lot.id,
        nextStatus,
        `${nextStatus === 'released' ? 'Released' : nextStatus === 'destroyed' ? 'Destroyed' : 'Rejected'} on closing deviation ${deviation.deviation_number}.`
      )
      moved += 1
    }
  }

  await audit(who, 'food_deviation.closed', 'food_deviation', deviation.id, { lots_moved: moved })
  await activity(
    who,
    'deviation',
    deviation.id,
    'closed',
    'Reviewed and closed.' + (moved ? ` ${moved} held lot(s) given their disposition.` : '')
  )

  return done('Deviation closed.' + (moved ? ` ${moved} lot${moved === 1 ? '' : 's'} updated.` : ''))
}

export const reopenDeviation = async (id: string, input: Record<string, unknown>): Promise<Result> => {
  const who = await withPermission('verify')

  if (!who) return denied('review deviations')

  const deviation = await deviationFor(who, id, 'verify')

  if (!deviation) return { error: NOT_FOUND }
  if (deviation.status !== 'corrected') return { error: 'Only a corrected deviation can be sent back.' }

  const reason = String(input.reason || '')
    .trim()
    .slice(0, 1000)

  if (!reason) return { error: 'Say what is missing.' }

  const { error } = await db()
    .from('forge_food_deviations')
    .update({ status: 'open', updated_at: new Date().toISOString() })
    .eq('id', deviation.id)
    .eq('status', 'corrected')

  if (error) return { error: friendly(error.message) }

  await audit(who, 'food_deviation.reopened', 'food_deviation', deviation.id, { reason })
  await activity(who, 'deviation', deviation.id, 'reopened', 'Sent back: ' + reason)

  return done('Sent back for more work.')
}

export const voidDeviation = async (id: string, input: Record<string, unknown>): Promise<Result> => {
  const who = await withPermission('approve')

  if (!who) return denied('void deviations')

  const deviation = await deviationFor(who, id, 'approve')

  if (!deviation) return { error: NOT_FOUND }
  if (deviation.status !== 'open') return { error: 'Only an open deviation can be voided.' }

  const reason = String(input.reason || '')
    .trim()
    .slice(0, 500)

  if (!reason) return { error: 'Give the reason (for example, recorded against the wrong control).' }

  const { error } = await db()
    .from('forge_food_deviations')
    .update({
      status: 'voided',
      void_reason: reason,
      voided_by: who.userId,
      voided_at: new Date().toISOString(),
      updated_at: new Date().toISOString()
    })
    .eq('id', deviation.id)
    .eq('status', 'open')

  if (error) return { error: friendly(error.message) }

  await audit(who, 'food_deviation.voided', 'food_deviation', deviation.id, { reason })
  await activity(
    who,
    'deviation',
    deviation.id,
    'voided',
    'Voided: ' + reason + ' Held lots stay on hold until someone releases them.'
  )

  return done('Deviation voided. Any held lots stay on hold until they are released.')
}

// ---------------------------------------------------------------------------
// Verification
// ---------------------------------------------------------------------------

export const recordVerification = async (input: Record<string, unknown>): Promise<Result> => {
  const who = await withPermission('verify')

  if (!who) return denied('record verification')

  const clean = cleanVerificationInput(input, todayIso())

  if ('error' in clean) return clean

  const plan = await planFor(who, clean.planId, 'verify')

  if (!plan || !['approved', 'superseded'].includes(plan.status))
    return { error: 'Pick an approved plan at one of your locations.' }

  if (clean.controlId) {
    const { data } = await db()
      .from('forge_food_controls')
      .select('id')
      .eq('plan_id', plan.id)
      .eq('id', clean.controlId)
      .maybeSingle()

    if (!data) return { error: 'Pick a control from this plan.' }
  }

  const row = {
    organization_id: who.organizationId,
    plan_id: plan.id,
    control_id: clean.controlId,
    location_id: plan.location_id,
    verification_type: clean.verificationType,
    performed_on: clean.performedOn,
    performed_by: who.userId,
    acceptable: clean.acceptable,
    findings: clean.findings
  }

  const { data, error } = await db().from('forge_food_verifications').insert(row).select('id').single()

  if (error || !data) return { error: friendly(error?.message || 'no record') }

  await audit(who, 'food_verification.recorded', 'food_verification', data.id, row)
  await activity(
    who,
    'plan',
    plan.id,
    'verification',
    `${clean.verificationType.replace(/_/g, ' ')} recorded: ${clean.acceptable ? 'acceptable' : 'not acceptable'}.`
  )

  if (!clean.acceptable) {
    const capa = await openFoodCapa({
      organizationId: who.organizationId,
      actorUserId: who.userId,
      sourceId: data.id,
      reference: `${plan.plan_number} verification`,
      title: `${plan.plan_number}: ${clean.verificationType.replace(/_/g, ' ')} not acceptable`,
      description: clean.findings || '',
      severity: 'high',
      locationId: plan.location_id
    })

    if (!('error' in capa)) await db().from('forge_food_verifications').update({ capa_id: capa.id }).eq('id', data.id)

    return done('Verification recorded. A Corrective Action was opened for the findings.', { id: data.id })
  }

  return done('Verification recorded.', { id: data.id })
}

// ---------------------------------------------------------------------------
// Lots, genealogy, shipments
// ---------------------------------------------------------------------------

const lotFor = async (who: Who, id: string, grant: keyof FoodRights) => {
  if (!isUuid(id)) return null

  const { data } = await db()
    .from('forge_food_lots')
    .select('*')
    .eq('organization_id', who.organizationId)
    .eq('id', id)
    .maybeSingle()

  return data && covers(who.rights[grant] as any, data.location_id) ? data : null
}

export const createLot = async (input: Record<string, unknown>): Promise<Result> => {
  const who = await withPermission('manage')

  if (!who) return denied('manage lots')

  const clean = cleanLotInput(input, todayIso())

  if ('error' in clean) return clean
  if (!covers(who.rights.manage, clean.locationId) || !(await locationValid(who, clean.locationId)))
    return { error: 'Pick one of your locations.' }

  const supabase = db()
  let supplierStatus: string | null = null

  if (clean.productId) {
    const { data } = await supabase
      .from('forge_food_products')
      .select('id')
      .eq('organization_id', who.organizationId)
      .eq('id', clean.productId)
      .is('archived_at', null)
      .maybeSingle()

    if (!data) return { error: 'Pick a product from the list.' }
  }

  if (clean.supplierId) {
    const { data } = await supabase
      .from('forge_food_suppliers')
      .select('id, status, name')
      .eq('organization_id', who.organizationId)
      .eq('id', clean.supplierId)
      .is('archived_at', null)
      .maybeSingle()

    if (!data) return { error: 'Pick a supplier from the list.' }
    supplierStatus = data.status
  }

  const status = initialLotStatus({ lotType: clean.lotType, supplierStatus })

  const row = {
    organization_id: who.organizationId,
    location_id: clean.locationId,
    lot_number: clean.lotNumber,
    lot_type: clean.lotType,
    product_id: clean.productId,
    material_name: clean.materialName,
    supplier_id: clean.supplierId,
    supplier_lot_number: clean.supplierLotNumber,
    quantity: clean.quantity,
    unit: clean.unit,
    produced_on: clean.producedOn,
    expires_on: clean.expiresOn,
    notes: clean.notes,
    status,
    status_reason: status === 'on_hold' ? 'Received from a supplier that is not approved.' : null,
    status_changed_by: status === 'on_hold' ? who.userId : null,
    status_changed_at: status === 'on_hold' ? new Date().toISOString() : null,
    created_by: who.userId,
    updated_by: who.userId
  }

  const { data, error } = await supabase.from('forge_food_lots').insert(row).select('id').single()

  if (error || !data) return { error: friendly(error?.message || 'no record') }

  await audit(who, 'food_lot.created', 'food_lot', data.id, row)
  await activity(
    who,
    'lot',
    data.id,
    'created',
    status === 'on_hold' ? 'Received and put on hold: the supplier is not approved.' : 'Lot recorded, pending release.'
  )

  return done(
    status === 'on_hold'
      ? `Lot ${clean.lotNumber} recorded and put ON HOLD: the supplier is not approved.`
      : `Lot ${clean.lotNumber} recorded.`,
    {
      id: data.id,
      redirect: '/food-safety/lots/' + data.id
    }
  )
}

/** Release, hold, reject or destroy a lot. Releasing a held lot needs approve permission at its location. */
export const changeLotStatus = async (lotId: string, input: Record<string, unknown>): Promise<Result> => {
  const to = String(input.status || '')
  const who = await withPermission('manage')

  if (!who) return denied('manage lots')

  const lot = await lotFor(who, lotId, 'manage')

  if (!lot) return { error: NOT_FOUND }
  if (to === 'released' && lot.status === 'on_hold' && !covers(who.rights.approve, lot.location_id))
    return denied('release held lots (approve permission is needed)')

  const reason =
    String(input.reason || '')
      .trim()
      .slice(0, 1000) || null

  const openDeviations = to === 'released' ? await openDeviationCountForLot(lot.id) : 0
  const check = lotMove({ from: lot.status, to, openDeviations, reason })

  if ('error' in check) return check

  if (to === 'released' && lot.supplier_id) {
    const { data: supplier } = await db()
      .from('forge_food_suppliers')
      .select('status')
      .eq('id', lot.supplier_id)
      .maybeSingle()

    if (supplier && !supplierUsable(supplier.status) && !covers(who.rights.approve, lot.location_id))
      return { error: "The supplier isn't approved. Someone with approve permission must release it." }
  }

  const change = {
    status: to,
    status_reason: reason,
    status_changed_by: who.userId,
    status_changed_at: new Date().toISOString(),
    updated_by: who.userId,
    updated_at: new Date().toISOString()
  }

  const { data, error } = await db()
    .from('forge_food_lots')
    .update(change)
    .eq('id', lot.id)
    .eq('status', lot.status)
    .select('id')

  if (error) return { error: friendly(error.message) }
  if (!data?.length) return { error: 'The lot changed meanwhile. Reload and try again.' }

  await audit(who, 'food_lot.status_changed', 'food_lot', lot.id, change, { status: lot.status })
  await activity(
    who,
    'lot',
    lot.id,
    to,
    `${lot.status.replace('_', ' ')} → ${to.replace('_', ' ')}${reason ? ': ' + reason : ''}.`
  )

  return done(`Lot ${lot.lot_number} is now ${to.replace('_', ' ')}.`)
}

/** Records an input lot consumed into this lot (one step back), refusing held material and loops. */
export const addLotInput = async (lotId: string, input: Record<string, unknown>): Promise<Result> => {
  const who = await withPermission('manage')

  if (!who) return denied('manage lots')

  const lot = await lotFor(who, lotId, 'manage')

  if (!lot) return { error: NOT_FOUND }
  if (lot.lot_type === 'ingredient' || lot.lot_type === 'packaging')
    return { error: 'Received materials have no inputs; record inputs on the WIP or finished lot.' }

  const clean = cleanLinkInput(input)

  if ('error' in clean) return clean

  const source = await lotFor(who, clean.inputLotId, 'view')

  if (!source) return { error: 'Pick an input lot you can see.' }
  if (!inputUsable(source.status))
    return {
      error: `Lot ${source.lot_number} is ${source.status.replace('_', ' ')}. Only released material can go into production.`
    }

  const edges = await allLotEdges(who.organizationId)

  if (createsCycle(edges, source.id, lot.id)) return { error: 'That would make a lot an ingredient of itself.' }

  const row = {
    organization_id: who.organizationId,
    input_lot_id: source.id,
    output_lot_id: lot.id,
    quantity: clean.quantity,
    created_by: who.userId
  }

  const { error } = await db().from('forge_food_lot_links').insert(row)

  if (error) return { error: friendly(error.message) }

  await audit(who, 'food_lot.input_added', 'food_lot', lot.id, row)
  await activity(
    who,
    'lot',
    lot.id,
    'input_added',
    `Input ${source.lot_number} recorded${clean.quantity ? ` (${clean.quantity} ${source.unit})` : ''}.`
  )

  return done(`${source.lot_number} recorded as an input.`)
}

export const addShipment = async (lotId: string, input: Record<string, unknown>): Promise<Result> => {
  const who = await withPermission('manage')

  if (!who) return denied('record shipments')

  const lot = await lotFor(who, lotId, 'manage')

  if (!lot) return { error: NOT_FOUND }
  if (!shippable(lot))
    return {
      error:
        lot.status !== 'released'
          ? `Lot ${lot.lot_number} is ${lot.status.replace('_', ' ')} and can't ship.`
          : 'Only finished or WIP product ships.'
    }

  const clean = cleanShipmentInput(input, todayIso())

  if ('error' in clean) return clean

  const row = {
    organization_id: who.organizationId,
    lot_id: lot.id,
    customer_name: clean.customerName,
    shipped_on: clean.shippedOn,
    quantity: clean.quantity,
    unit: clean.unit,
    reference: clean.reference,
    destination: clean.destination,
    created_by: who.userId
  }

  const { data, error } = await db().from('forge_food_shipments').insert(row).select('id').single()

  if (error || !data) return { error: friendly(error?.message || 'no record') }

  await audit(who, 'food_lot.shipped', 'food_lot', lot.id, row)
  await activity(who, 'lot', lot.id, 'shipped', `Shipped ${clean.quantity} ${clean.unit} to ${clean.customerName}.`)

  return done('Shipment recorded.')
}

export const voidShipment = async (
  lotId: string,
  shipmentId: string,
  input: Record<string, unknown>
): Promise<Result> => {
  const who = await withPermission('manage')

  if (!who) return denied('record shipments')

  const lot = await lotFor(who, lotId, 'manage')

  const reason = String(input.reason || '')
    .trim()
    .slice(0, 500)

  if (!lot || !isUuid(shipmentId)) return { error: NOT_FOUND }
  if (!reason) return { error: 'Give the reason.' }

  const { data, error } = await db()
    .from('forge_food_shipments')
    .update({ voided_at: new Date().toISOString(), voided_by: who.userId, void_reason: reason })
    .eq('id', shipmentId)
    .eq('lot_id', lot.id)
    .is('voided_at', null)
    .select('id')

  if (error) return { error: friendly(error.message) }
  if (!data?.length) return { error: NOT_FOUND }

  await audit(who, 'food_lot.shipment_voided', 'food_lot', lot.id, { shipment_id: shipmentId, reason })
  await activity(who, 'lot', lot.id, 'shipment_voided', 'Shipment voided: ' + reason)

  return done('Shipment voided.')
}

// ---------------------------------------------------------------------------
// Traces (mock and actual recalls)
// ---------------------------------------------------------------------------

export const startTrace = async (input: Record<string, unknown>): Promise<Result> => {
  const who = await withPermission('manage')

  if (!who) return denied('run traces')

  const lot = await lotFor(who, String(input.lotId || ''), 'view')
  const direction = String(input.direction || 'both')
  const kind = input.kind === 'actual' ? 'actual' : 'mock'

  if (!lot) return { error: 'Pick a lot you can see.' }
  if (!['forward', 'backward', 'both'].includes(direction)) return { error: 'Pick the direction.' }

  const settings = await loadSettings(who.organizationId)

  const row = {
    organization_id: who.organizationId,
    trace_number: await nextNumber(who.organizationId, 'trace'),
    kind,
    start_lot_id: lot.id,
    direction,
    started_by: who.userId,
    target_minutes: settings.mockRecallTargetMinutes
  }

  const { data, error } = await db().from('forge_food_trace_exercises').insert(row).select('id').single()

  if (error || !data) return { error: friendly(error?.message || 'no record') }

  await audit(who, 'food_trace.started', 'food_trace', data.id, row)
  await activity(
    who,
    'trace',
    data.id,
    'started',
    `${kind === 'actual' ? 'Recall trace' : 'Mock recall'} started from lot ${lot.lot_number}.`
  )

  if (kind === 'actual') {
    await notifyHolders(who, 'approve', null, {
      kind: 'recall_trace_started',
      resourceType: 'food_trace',
      resourceId: data.id,
      title: `Recall trace ${row.trace_number} started from lot ${lot.lot_number}`,
      body: 'An actual recall trace was started. Review the affected lots and customers.',
      link: '/food-safety/lots/traces/' + data.id
    })
  }

  return done('Trace started. The clock is running.', { id: data.id, redirect: '/food-safety/lots/traces/' + data.id })
}

/** Completes a trace: stores what it found (lots, customers, quantities) and whether it met the time target. */
export const completeTrace = async (traceId: string, input: Record<string, unknown>): Promise<Result> => {
  const who = await withPermission('manage')

  if (!who || !isUuid(traceId)) return denied('run traces')

  const supabase = db()

  const { data: trace } = await supabase
    .from('forge_food_trace_exercises')
    .select('*')
    .eq('organization_id', who.organizationId)
    .eq('id', traceId)
    .maybeSingle()

  if (!trace) return { error: NOT_FOUND }
  if (trace.completed_at) return { error: 'Already completed.' }

  const start = await lotFor(who, trace.start_lot_id, 'view')

  if (!start) return { error: NOT_FOUND }

  const result = await traceFrom(who.organizationId, who.rights, trace.start_lot_id, trace.direction)
  const completedAt = new Date().toISOString()

  const summary = recallSummary({
    lots: result.lots,
    shipments: result.shipments,
    startedAt: trace.started_at,
    completedAt,
    targetMinutes: trace.target_minutes
  })

  const change = {
    completed_at: completedAt,
    completed_by: who.userId,
    lot_ids: result.lots.map((lot: any) => lot.id),
    summary: {
      ...summary,
      hidden_lots: result.hiddenCount,
      lots: result.lots.map((lot: any) => ({
        id: lot.id,
        lot_number: lot.lot_number,
        lot_type: lot.lot_type,
        status: lot.status,
        depth: lot.depth
      }))
    },
    within_target: summary.withinTarget,
    notes:
      String(input.notes || '')
        .trim()
        .slice(0, 3000) || null
  }

  const { error } = await supabase
    .from('forge_food_trace_exercises')
    .update(change)
    .eq('id', trace.id)
    .is('completed_at', null)

  if (error) return { error: friendly(error.message) }

  await audit(who, 'food_trace.completed', 'food_trace', trace.id, {
    minutes: summary.minutes,
    within_target: summary.withinTarget,
    lots: summary.lotCount,
    customers: summary.customers.length
  })
  await activity(
    who,
    'trace',
    trace.id,
    'completed',
    `Completed in ${summary.minutes} minutes (${summary.withinTarget ? 'within' : 'over'} the ${trace.target_minutes}-minute target): ${summary.lotCount} lots, ${summary.customers.length} customers.`
  )

  return done(`Trace completed in ${summary.minutes} minutes.`)
}

// ---------------------------------------------------------------------------
// Prerequisite programs
// ---------------------------------------------------------------------------

const programFor = async (who: Who, id: string, grant: keyof FoodRights) => {
  if (!isUuid(id)) return null

  const { data } = await db()
    .from('forge_food_programs')
    .select('*')
    .eq('organization_id', who.organizationId)
    .eq('id', id)
    .is('archived_at', null)
    .maybeSingle()

  return data && covers(who.rights[grant] as any, data.location_id) ? data : null
}

export const saveProgram = async (input: Record<string, unknown>): Promise<Result> => {
  const who = await withPermission('manage')

  if (!who) return denied('manage programs')

  const existing = input.id ? await programFor(who, String(input.id), 'manage') : null

  if (input.id && !existing) return { error: NOT_FOUND }

  const clean = cleanProgramInput(existing ? { ...input, programType: existing.program_type } : input)

  if ('error' in clean) return clean
  if (!covers(who.rights.manage, clean.locationId) || !(await locationValid(who, clean.locationId)))
    return { error: 'Pick one of your locations.' }
  if (!(await memberValid(who, clean.ownerUserId)))
    return { error: 'The owner must be an active member of the company.' }

  const row = {
    organization_id: who.organizationId,
    location_id: clean.locationId,
    program_type: clean.programType,
    name: clean.name,
    description: clean.description,
    owner_user_id: clean.ownerUserId,
    updated_by: who.userId,
    updated_at: new Date().toISOString()
  }

  const { data, error } = existing
    ? await db().from('forge_food_programs').update(row).eq('id', existing.id).select('id').single()
    : await db()
        .from('forge_food_programs')
        .insert({ ...row, created_by: who.userId })
        .select('id')
        .single()

  if (error || !data) return { error: friendly(error?.message || 'no record') }

  await audit(who, existing ? 'food_program.updated' : 'food_program.created', 'food_program', data.id, row, existing)

  return done(existing ? 'Program saved.' : 'Program added.', {
    id: data.id,
    redirect: existing ? undefined : '/food-safety/programs/' + data.id
  })
}

export const archiveProgram = async (id: string): Promise<Result> => {
  const who = await withPermission('manage')

  if (!who) return denied('manage programs')

  const program = await programFor(who, id, 'manage')

  if (!program) return { error: NOT_FOUND }

  const { error } = await db()
    .from('forge_food_programs')
    .update({ archived_at: new Date().toISOString(), updated_by: who.userId, updated_at: new Date().toISOString() })
    .eq('id', program.id)

  if (error) return { error: friendly(error.message) }
  await audit(who, 'food_program.archived', 'food_program', program.id, null)

  return done('Program archived. Its records stay in the history.', { redirect: '/food-safety/programs' })
}

export const addScheduleTask = async (programId: string, input: Record<string, unknown>): Promise<Result> => {
  const who = await withPermission('manage')

  if (!who) return denied('manage programs')

  const program = await programFor(who, programId, 'manage')

  if (!program) return { error: NOT_FOUND }
  if (program.program_type === 'environmental_monitoring')
    return { error: 'Environmental monitoring programs use swab sites.' }

  const clean = cleanScheduleTaskInput(input)

  if ('error' in clean) return clean

  const supabase = db()

  if (clean.assetId) {
    const { data } = await supabase
      .from('forge_assets')
      .select('id')
      .eq('organization_id', who.organizationId)
      .eq('location_id', program.location_id)
      .eq('id', clean.assetId)
      .maybeSingle()

    if (!data) return { error: 'Pick equipment at this location.' }
  }

  if (clean.lotoProcedureId) {
    const { data } = await supabase
      .from('forge_loto_procedures')
      .select('id')
      .eq('organization_id', who.organizationId)
      .eq('id', clean.lotoProcedureId)
      .maybeSingle()

    if (!data) return { error: 'Pick a LOTO procedure from the list.' }
  }

  const row = {
    organization_id: who.organizationId,
    program_id: program.id,
    name: clean.name,
    area: clean.area,
    procedure: clean.procedure,
    frequency_days: clean.frequencyDays,
    next_due_on: clean.firstDueOn,
    asset_id: clean.assetId,
    loto_procedure_id: clean.lotoProcedureId,
    requires_verification: clean.requiresVerification,
    created_by: who.userId
  }

  const { data, error } = await supabase.from('forge_food_program_tasks').insert(row).select('id').single()

  if (error || !data) return { error: friendly(error?.message || 'no record') }

  await audit(who, 'food_program.task_added', 'food_program', program.id, row)

  return done('Scheduled.', { id: data.id })
}

export const archiveScheduleTask = async (programId: string, taskId: string): Promise<Result> => {
  const who = await withPermission('manage')

  if (!who) return denied('manage programs')

  const program = await programFor(who, programId, 'manage')

  if (!program || !isUuid(taskId)) return { error: NOT_FOUND }

  const { data, error } = await db()
    .from('forge_food_program_tasks')
    .update({ archived_at: new Date().toISOString(), updated_at: new Date().toISOString() })
    .eq('program_id', program.id)
    .eq('id', taskId)
    .is('archived_at', null)
    .select('id')

  if (error) return { error: friendly(error.message) }
  if (!data?.length) return { error: NOT_FOUND }
  await audit(who, 'food_program.task_archived', 'food_program', program.id, { task_id: taskId })

  return done('Removed from the schedule. Its history stays.')
}

/** Records a scheduled task as done (pass or fail). A failure opens a Corrective Action and keeps the task due. */
export const completeScheduleTask = async (taskId: string, input: Record<string, unknown>): Promise<Result> => {
  const who = await withPermission('record')

  if (!who || !isUuid(taskId)) return denied('record program tasks')

  const supabase = db()

  const { data: task } = await supabase
    .from('forge_food_program_tasks')
    .select('*, forge_food_programs(id, name, location_id, archived_at)')
    .eq('organization_id', who.organizationId)
    .eq('id', taskId)
    .is('archived_at', null)
    .maybeSingle()

  const program = task?.forge_food_programs

  if (!task || !program || program.archived_at || !covers(who.rights.record, program.location_id))
    return { error: NOT_FOUND }

  const clean = cleanCompletionInput(input, todayIso())

  if ('error' in clean) return clean

  const row = {
    organization_id: who.organizationId,
    task_id: task.id,
    completed_on: clean.completedOn,
    completed_by: who.userId,
    passed: clean.passed,
    pre_op_check: clean.preOpCheck,
    notes: clean.notes
  }

  const { data, error } = await supabase.from('forge_food_task_completions').insert(row).select('id').single()

  if (error || !data) return { error: friendly(error?.message || 'no record') }

  const nextDue = nextDueAfter({
    completedOn: clean.completedOn,
    frequencyDays: task.frequency_days,
    passed: clean.passed,
    currentDue: task.next_due_on
  })

  await supabase
    .from('forge_food_program_tasks')
    .update({ next_due_on: nextDue, updated_at: new Date().toISOString() })
    .eq('id', task.id)
  await audit(who, 'food_program.task_completed', 'food_program', program.id, { ...row, next_due_on: nextDue })

  if (!clean.passed) {
    const capa = await openFoodCapa({
      organizationId: who.organizationId,
      actorUserId: who.userId,
      sourceId: data.id,
      reference: `${program.name}: ${task.name}`,
      title: `Failed ${clean.preOpCheck ? 'pre-op' : 'program'} check: ${task.name}`,
      description: clean.notes || '',
      severity: clean.preOpCheck ? 'high' : 'moderate',
      locationId: program.location_id,
      containment: clean.preOpCheck
        ? 'Do not start production on the affected equipment until it is re-cleaned and passes.'
        : null,
      dueDays: clean.preOpCheck ? 1 : 7
    })

    if (!('error' in capa))
      await supabase.from('forge_food_task_completions').update({ capa_id: capa.id }).eq('id', data.id)

    return done('Recorded as failed. A Corrective Action was opened and the task stays due.')
  }

  return done(
    `Recorded. Next due ${nextDue}.${task.requires_verification ? ' It needs verification by someone else.' : ''}`
  )
}

export const verifyCompletion = async (completionId: string): Promise<Result> => {
  const who = await withPermission('verify')

  if (!who || !isUuid(completionId)) return denied('verify program tasks')

  const supabase = db()

  const { data: completion } = await supabase
    .from('forge_food_task_completions')
    .select('*, forge_food_program_tasks(forge_food_programs(location_id))')
    .eq('organization_id', who.organizationId)
    .eq('id', completionId)
    .maybeSingle()

  const locationId = completion?.forge_food_program_tasks?.forge_food_programs?.location_id

  if (!completion || !covers(who.rights.verify, locationId)) return { error: NOT_FOUND }
  if (completion.verified_at) return { error: 'Already verified.' }
  if (completion.completed_by === who.userId) return { error: "You can't verify your own work." }

  const { error } = await supabase
    .from('forge_food_task_completions')
    .update({ verified_by: who.userId, verified_at: new Date().toISOString() })
    .eq('id', completion.id)
    .is('verified_at', null)

  if (error) return { error: friendly(error.message) }
  await audit(who, 'food_program.completion_verified', 'food_task_completion', completion.id, null)

  return done('Verified.')
}

// Environmental monitoring -------------------------------------------------------------------------------

export const addEmpSite = async (programId: string, input: Record<string, unknown>): Promise<Result> => {
  const who = await withPermission('manage')

  if (!who) return denied('manage programs')

  const program = await programFor(who, programId, 'manage')

  if (!program) return { error: NOT_FOUND }
  if (program.program_type !== 'environmental_monitoring')
    return { error: 'Swab sites belong to an environmental monitoring program.' }

  const clean = cleanEmpSiteInput(input)

  if ('error' in clean) return clean

  const row = {
    organization_id: who.organizationId,
    program_id: program.id,
    site_code: clean.siteCode,
    zone: clean.zone,
    description: clean.description,
    tests: clean.tests,
    frequency_days: clean.frequencyDays,
    next_due_on: clean.firstDueOn,
    atp_limit: clean.atpLimit,
    created_by: who.userId
  }

  const { data, error } = await db().from('forge_food_emp_sites').insert(row).select('id').single()

  if (error || !data) return { error: friendly(error?.message || 'no record') }
  await audit(who, 'food_emp.site_added', 'food_program', program.id, row)

  return done(`Site ${clean.siteCode} added.`, { id: data.id })
}

const siteFor = async (who: Who, siteId: string, grant: keyof FoodRights) => {
  if (!isUuid(siteId)) return null

  const { data } = await db()
    .from('forge_food_emp_sites')
    .select('*, forge_food_programs(id, name, location_id, archived_at)')
    .eq('organization_id', who.organizationId)
    .eq('id', siteId)
    .is('archived_at', null)
    .maybeSingle()

  return data &&
    data.forge_food_programs &&
    !data.forge_food_programs.archived_at &&
    covers(who.rights[grant] as any, data.forge_food_programs.location_id)
    ? data
    : null
}

/** Records a swab as taken; ATP is read on the spot, so its result can be given at once. */
export const takeSample = async (siteId: string, input: Record<string, unknown>): Promise<Result> => {
  const who = await withPermission('record')

  if (!who) return denied('record swabs')

  const site = await siteFor(who, siteId, 'record')

  if (!site) return { error: NOT_FOUND }

  const clean = cleanSampleInput(input, site.tests)

  if ('error' in clean) return clean

  const sampledAt = clean.sampledAt || new Date().toISOString()

  const row = {
    organization_id: who.organizationId,
    site_id: site.id,
    test: clean.test,
    sampled_at: sampledAt,
    sampled_by: who.userId,
    lab_reference: clean.labReference
  }

  const { data, error } = await db().from('forge_food_emp_samples').insert(row).select('id').single()

  if (error || !data) return { error: friendly(error?.message || 'no record') }

  await db()
    .from('forge_food_emp_sites')
    .update({ next_due_on: addDays(sampledAt.slice(0, 10), site.frequency_days) })
    .eq('id', site.id)
  await audit(who, 'food_emp.sampled', 'food_program', site.program_id, row)

  if (clean.test === 'atp' && input.value !== undefined && input.value !== '')
    return resultSampleAs(who, site, data.id, input)

  return done('Swab recorded. Enter the result when it comes back.', { id: data.id })
}

const resultSampleAs = async (
  who: Who,
  site: any,
  sampleId: string,
  input: Record<string, unknown>
): Promise<Result> => {
  const supabase = db()

  const { data: sample } = await supabase
    .from('forge_food_emp_samples')
    .select('*')
    .eq('site_id', site.id)
    .eq('id', sampleId)
    .maybeSingle()

  if (!sample) return { error: NOT_FOUND }
  if (sample.result !== 'pending') return { error: 'Already resulted.' }

  const outcome = sampleResult({
    test: sample.test,
    value: input.value,
    result: input.result,
    atpLimit: site.atp_limit
  })

  if ('error' in outcome) return outcome

  const { error } = await supabase
    .from('forge_food_emp_samples')
    .update({
      result: outcome.result,
      value: outcome.value,
      resulted_at: new Date().toISOString(),
      resulted_by: who.userId
    })
    .eq('id', sample.id)
    .eq('result', 'pending')

  if (error) return { error: friendly(error.message) }

  await audit(who, 'food_emp.resulted', 'food_program', site.program_id, { sample_id: sample.id, ...outcome })

  const follow = empFollowUp({ zone: site.zone, test: sample.test, result: outcome.result })

  if (!follow.needsCapa) return done('Result recorded: negative / pass.')

  const capa = await openFoodCapa({
    organizationId: who.organizationId,
    actorUserId: who.userId,
    sourceId: sample.id,
    reference: `EMP ${site.site_code}`,
    title: `Environmental positive at ${site.site_code} (zone ${site.zone}, ${sample.test.replace(/_/g, ' ')})`,
    description: `${site.description}. ${follow.guidance}`,
    severity: follow.severity || 'high',
    locationId: site.forge_food_programs.location_id,
    containment: follow.holdProduct ? 'Hold product made on this line since the last negative result.' : null,
    dueDays: site.zone === 1 ? 1 : 3
  })

  if (!('error' in capa)) await supabase.from('forge_food_emp_samples').update({ capa_id: capa.id }).eq('id', sample.id)

  // Intensify: the site comes due again tomorrow.
  await supabase
    .from('forge_food_emp_sites')
    .update({ next_due_on: addDays(todayIso(), 1) })
    .eq('id', site.id)
  await activity(
    who,
    'program',
    site.program_id,
    'emp_positive',
    `Positive at ${site.site_code} (zone ${site.zone}). ${follow.guidance}`
  )
  await notifyHolders(who, 'manage', site.forge_food_programs.location_id, {
    kind: 'emp_positive',
    resourceType: 'food_program',
    resourceId: site.program_id,
    title: `Environmental positive at ${site.site_code} (zone ${site.zone})`,
    body: follow.guidance || '',
    link: '/food-safety/programs/' + site.program_id
  })

  return done(
    `Positive recorded. A Corrective Action was opened${follow.holdProduct ? '; hold product made on this line since the last negative' : ''}. The site is due again tomorrow.`
  )
}

export const resultSample = async (
  siteId: string,
  sampleId: string,
  input: Record<string, unknown>
): Promise<Result> => {
  const who = await withPermission('record')

  if (!who) return denied('record swab results')

  const site = await siteFor(who, siteId, 'record')

  if (!site || !isUuid(sampleId)) return { error: NOT_FOUND }

  return resultSampleAs(who, site, sampleId, input)
}

// ---------------------------------------------------------------------------
// Management of change
// ---------------------------------------------------------------------------

const changeFor = async (who: Who, id: string, grant: keyof FoodRights) => {
  if (!isUuid(id)) return null

  const { data } = await db()
    .from('forge_food_changes')
    .select('*')
    .eq('organization_id', who.organizationId)
    .eq('id', id)
    .maybeSingle()

  return data && covers(who.rights[grant] as any, data.location_id) ? data : null
}

export const saveChange = async (input: Record<string, unknown>): Promise<Result> => {
  const who = await withPermission('manage')

  if (!who) return denied('request changes')

  const existing = input.id ? await changeFor(who, String(input.id), 'manage') : null

  if (input.id && !existing) return { error: NOT_FOUND }
  if (existing && existing.status !== 'draft') return { error: 'Only a draft change can be edited.' }

  const clean = cleanChangeInput(input, todayIso())

  if ('error' in clean) return clean
  if (!covers(who.rights.manage, clean.locationId) || !(await locationValid(who, clean.locationId)))
    return { error: 'Pick one of your locations.' }

  if (clean.planId) {
    const { data: plan } = await db()
      .from('forge_food_plans')
      .select('id, location_id, status')
      .eq('organization_id', who.organizationId)
      .eq('id', clean.planId)
      .maybeSingle()

    if (!plan || plan.location_id !== clean.locationId) return { error: 'Pick a plan at the same location.' }
    if (clean.requiresPlanRevision && plan.status !== 'approved')
      return { error: 'Only the approved version of a plan can be revised.' }
  }

  const row = {
    organization_id: who.organizationId,
    location_id: clean.locationId,
    plan_id: clean.planId,
    title: clean.title,
    change_type: clean.changeType,
    description: clean.description,
    reason: clean.reason,
    risk_assessment: clean.riskAssessment,
    impact: clean.impact,
    requires_plan_revision: clean.requiresPlanRevision,
    temporary: clean.temporary,
    expires_on: clean.expiresOn,
    target_date: clean.targetDate,
    updated_at: new Date().toISOString()
  }

  const { data, error } = existing
    ? await db()
        .from('forge_food_changes')
        .update(row)
        .eq('id', existing.id)
        .eq('status', 'draft')
        .select('id')
        .single()
    : await db()
        .from('forge_food_changes')
        .insert({ ...row, change_number: await nextNumber(who.organizationId, 'change'), requested_by: who.userId })
        .select('id')
        .single()

  if (error || !data) return { error: friendly(error?.message || 'no record') }

  await audit(who, existing ? 'food_change.updated' : 'food_change.created', 'food_change', data.id, row, existing)
  if (!existing) await activity(who, 'change', data.id, 'created', 'Change request drafted.')

  return done(existing ? 'Saved.' : 'Change request drafted. Submit it for review when ready.', {
    id: data.id,
    redirect: existing ? undefined : '/food-safety/changes/' + data.id
  })
}

const CHANGE_GRANT: Record<string, keyof FoodRights> = {
  submitted: 'manage',
  draft: 'approve',
  approved: 'approve',
  rejected: 'approve',
  implemented: 'manage',
  verified: 'verify',
  canceled: 'manage'
}

/** Moves a change through review, decision, implementation and verification, with the checks for each step. */
export const moveChange = async (id: string, input: Record<string, unknown>): Promise<Result> => {
  const to = String(input.to || '')
  const grantKey = CHANGE_GRANT[to]

  if (!grantKey) return { error: 'Pick the next step.' }

  const who = await withPermission(grantKey)

  if (!who) return denied('do that')

  const change = await changeFor(who, id, grantKey)

  if (!change) return { error: NOT_FOUND }

  const reason =
    String(input.reason || '')
      .trim()
      .slice(0, 3000) || null

  let revisionStatus: string | null = null

  if (change.revision_plan_id) {
    const { data } = await db()
      .from('forge_food_plans')
      .select('status')
      .eq('id', change.revision_plan_id)
      .maybeSingle()

    revisionStatus = data?.status || null
  }

  const check = changeStep({
    from: change.status,
    to,
    actorId: who.userId,
    requestedBy: change.requested_by,
    reason,
    requiresPlanRevision: change.requires_plan_revision,
    revisionStatus
  })

  if ('error' in check) return check
  if (to === 'verified' && change.implemented_by === who.userId)
    return { error: 'Someone other than the person who implemented it must verify it.' }

  const now = new Date().toISOString()
  const fields: Record<string, unknown> = { status: to, updated_at: now }

  if (to === 'submitted') fields.submitted_at = now
  if (to === 'approved' || to === 'rejected')
    Object.assign(fields, { decided_by: who.userId, decided_at: now, decision_reason: reason })
  if (to === 'draft') fields.decision_reason = reason
  if (to === 'implemented') Object.assign(fields, { implemented_by: who.userId, implemented_at: now })
  if (to === 'verified')
    Object.assign(fields, { verified_by: who.userId, verified_at: now, verification_notes: reason })
  if (to === 'canceled') fields.decision_reason = reason

  const { data, error } = await db()
    .from('forge_food_changes')
    .update(fields)
    .eq('id', change.id)
    .eq('status', change.status)
    .select('id')

  if (error) return { error: friendly(error.message) }
  if (!data?.length) return { error: 'It changed meanwhile. Reload and try again.' }

  await audit(who, 'food_change.' + to, 'food_change', change.id, fields, { status: change.status })
  await activity(who, 'change', change.id, to, `${change.status} → ${to}${reason ? ': ' + reason : ''}.`)

  const link = '/food-safety/changes/' + change.id
  const answer = to === 'approved' || to === 'rejected' || to === 'draft' ? to : null

  if (to === 'submitted') {
    await notifyHolders(who, 'approve', change.location_id, {
      kind: 'change_submitted',
      resourceType: 'food_change',
      resourceId: change.id,
      title: `Change ${change.change_number} needs review`,
      body: change.title,
      link
    })
  } else if (change.requested_by && answer) {
    await notifyFood({
      organizationId: who.organizationId,
      recipients: [change.requested_by],
      actorUserId: who.userId,
      kind: 'change_' + answer,
      resourceType: 'food_change',
      resourceId: change.id,
      title: `Change ${change.change_number} ${to === 'draft' ? 'was sent back' : to}`,
      body: reason || change.title,
      link
    })
  }

  const messages: Record<string, string> = {
    submitted: 'Submitted for review.',
    draft: 'Sent back to draft.',
    approved: change.requires_plan_revision
      ? 'Approved. Start the plan revision next.'
      : 'Approved. It can be implemented.',
    rejected: 'Rejected.',
    implemented: 'Marked implemented. Someone else verifies it was effective.',
    verified: 'Verified and closed.',
    canceled: 'Canceled.'
  }

  return done(messages[to])
}

/** Starts the plan revision for an approved change (a new draft version of the plan, with its content copied). */
export const startPlanRevision = async (changeId: string): Promise<Result> => {
  const who = await withPermission('manage')

  if (!who) return denied('revise food safety plans')

  const change = await changeFor(who, changeId, 'manage')

  if (!change) return { error: NOT_FOUND }
  if (change.status !== 'approved' || !change.requires_plan_revision || !change.plan_id)
    return { error: 'The change must be approved and name the plan to revise.' }
  if (change.revision_plan_id)
    return {
      error: 'The revision has already been started.',
      redirect: '/food-safety/plans/' + change.revision_plan_id
    }

  const plan = await planFor(who, change.plan_id, 'manage')

  if (!plan) return { error: NOT_FOUND }

  const { data: newId, error } = await db().rpc('forge_food_revise_plan', {
    p_organization_id: who.organizationId,
    p_plan_id: plan.id,
    p_change_id: change.id,
    p_actor: who.userId
  })

  if (error || !newId) return { error: friendly(error?.message || 'no revision') }

  await audit(who, 'food_plan.revision_started', 'food_plan', newId, {
    from_plan_id: plan.id,
    change_id: change.id,
    version: plan.version + 1
  })
  await activity(
    who,
    'plan',
    newId,
    'revision_started',
    `Version ${plan.version + 1} drafted from version ${plan.version} for change ${change.change_number}.`
  )
  await activity(
    who,
    'change',
    change.id,
    'revision_started',
    `Plan ${plan.plan_number} version ${plan.version + 1} drafted.`
  )

  return done(`Version ${plan.version + 1} drafted. Make the change, then submit it for approval.`, {
    id: newId,
    redirect: '/food-safety/plans/' + newId
  })
}
