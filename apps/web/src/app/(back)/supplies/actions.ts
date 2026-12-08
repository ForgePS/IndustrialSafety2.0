'use server'

import { revalidatePath } from 'next/cache'

import { createServiceRoleClient } from '@repo/supabase/server'

import { writeForgeAudit } from '@/lib/forgeAudit'
import {
  companyWide,
  covers,
  loadAssignment,
  loadItem,
  loadLot,
  loadRoom,
  loadUnit,
  supplyRpc,
  trainingMissing
} from '@/lib/forgeSupplyAccess'
import type { Room } from '@/lib/forgeSupplyAccess'
import type { SupplySettings } from '@/lib/forgeSupplyRules'
import {
  dateOrNull,
  flag,
  friendly,
  INVENTORY_TYPES,
  isUuid,
  normalizeSupplySettings,
  numberText,
  pick,
  RETURN_CONDITIONS,
  ROOM_KINDS,
  supplySettingsProblems,
  text,
  uuidOrNull
} from '@/lib/forgeSupplyRules'
import { syncMonthlyDepartmentReport } from '@/lib/forgeSupplyReminders'
import { supplySession } from '@/lib/forgeSupplyServer'
import type { SupplySession } from '@/lib/forgeSupplyServer'

/**
 * Port slice 28: Safety Supplies actions. Every action finds the signed-in person's rights again and checks them against
 * the supply room's location, whatever the page showed. Writes go through the database workflow functions, whose errors
 * are plain language and shown as-is.
 */

type Result = { error?: string; message?: string; id?: string }

const NO_RIGHT = 'You do not have permission to do that here.'
const NOT_FOUND = "That record wasn't found, or you can't change it."

const serviceDb = () => createServiceRoleClient() as any

const audit = (
  who: SupplySession,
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
    afterValue,
    reason: null
  }).catch(() => {})

const refresh = () => revalidatePath('/supplies', 'layout')

const actor = (who: SupplySession) => ({ p_organization_id: who.organizationId, p_actor_user_id: who.userId })

/** The supply room, if it exists and the grant reaches its location. */
const roomFor = async (
  who: SupplySession,
  roomId: unknown,
  right: keyof SupplySession['rights']
): Promise<Room | null> => {
  if (!isUuid(roomId)) return null
  const room = await loadRoom(who.organizationId, roomId)

  if (!room || room.archived_at || !covers(who.rights[right] as any, room.location_id)) return null

  return room
}

const run = async (who: SupplySession, fn: string, params: Record<string, unknown>, fallback: string) => {
  const result = await supplyRpc<any>(fn, { ...actor(who), ...params })

  if (result.error) return { error: friendly(result.error) }
  if (result.data === undefined) return { error: fallback }

  return { data: result.data }
}

// ---------------------------------------------------------------------------
// Catalog: categories, items, sizes (company-wide managers)
// ---------------------------------------------------------------------------

export const saveCategory = async (
  categoryId: string | null,
  values: { name?: string; archived?: boolean }
): Promise<Result> => {
  const who = await supplySession()

  if (!who || !companyWide(who.rights.manage)) return { error: NO_RIGHT }

  const result = await run(
    who,
    'forge_supply_category_save',
    {
      p_category_id: uuidOrNull(categoryId),
      p_data: { name: text(values.name, 80), archived: values.archived === true }
    },
    'Unable to save the category.'
  )

  if (result.error) return result
  await audit(
    who,
    values.archived ? 'supply_category.archived' : categoryId ? 'supply_category.updated' : 'supply_category.created',
    'forge_supply_category',
    result.data,
    { name: values.name }
  )
  refresh()

  return { id: result.data, message: values.archived ? 'Category archived.' : 'Category saved.' }
}

export type ItemValues = Record<string, unknown>

const cleanItem = (values: ItemValues) => ({
  item_number: text(values.item_number, 40),
  name: text(values.name, 160),
  description: text(values.description, 2000),
  category_id: uuidOrNull(values.category_id),
  inventory_type: pick(values.inventory_type, INVENTORY_TYPES, 'consumable'),
  lot_tracking: flag(values.lot_tracking),
  expiration_tracking: flag(values.expiration_tracking),
  serial_tracking: flag(values.serial_tracking),
  assign_to_employee: flag(values.assign_to_employee),
  unit_of_measure: text(values.unit_of_measure, 12) || 'EA',
  package_quantity: numberText(values.package_quantity),
  sku: text(values.sku, 80),
  barcode: text(values.barcode, 80),
  upc: text(values.upc, 40),
  manufacturer: text(values.manufacturer, 120),
  model: text(values.model, 120),
  ppe_category: text(values.ppe_category, 80),
  standards: text(values.standards, 300),
  min_quantity: numberText(values.min_quantity),
  max_quantity: numberText(values.max_quantity),
  reorder_point: numberText(values.reorder_point),
  reorder_quantity: numberText(values.reorder_quantity),
  lead_time_days: numberText(values.lead_time_days),
  standard_cost: numberText(values.standard_cost),
  replace_after_days: numberText(values.replace_after_days),
  inspection_interval_days: numberText(values.inspection_interval_days),
  required_course_ids: Array.isArray(values.required_course_ids) ? values.required_course_ids.filter(isUuid) : [],
  allow_requests: values.allow_requests === undefined ? true : flag(values.allow_requests),
  max_per_request: numberText(values.max_per_request),
  primary_supply_location_id: uuidOrNull(values.primary_supply_location_id),
  notes: text(values.notes, 2000)
})

export const saveItem = async (itemId: string | null, values: ItemValues): Promise<Result> => {
  const who = await supplySession()

  if (!who || !companyWide(who.rights.manage)) return { error: NO_RIGHT }
  let before: Record<string, unknown> | null = null

  if (itemId) {
    const item = await loadItem(who.organizationId, itemId)

    if (!item || item.archived_at) return { error: NOT_FOUND }
    before = item as unknown as Record<string, unknown>
  }

  const data = cleanItem(values)

  const result = await run(
    who,
    'forge_supply_item_save',
    { p_item_id: itemId, p_data: data },
    'Unable to save the item.'
  )

  if (result.error) return result
  await audit(
    who,
    itemId ? 'supply_item.updated' : 'supply_item.created',
    'forge_supply_item',
    result.data,
    data,
    before
  )
  refresh()

  return { id: result.data, message: itemId ? 'Item saved.' : 'Item added.' }
}

export const archiveItem = async (itemId: string, restore = false): Promise<Result> => {
  const who = await supplySession()

  if (!who || !companyWide(who.rights.manage)) return { error: NO_RIGHT }
  const item = await loadItem(who.organizationId, itemId)

  if (!item) return { error: NOT_FOUND }
  const result = await supplyRpc('forge_supply_item_archive', { ...actor(who), p_item_id: item.id, p_restore: restore })

  if (result.error) return { error: friendly(result.error) }
  await audit(who, restore ? 'supply_item.restored' : 'supply_item.archived', 'forge_supply_item', item.id, {
    archived: !restore
  })
  refresh()

  return { id: item.id, message: restore ? 'Item restored.' : 'Item archived.' }
}

export const saveVariant = async (
  itemId: string,
  variantId: string | null,
  values: { name?: string; code?: string; sku?: string; barcode?: string; archived?: boolean }
): Promise<Result> => {
  const who = await supplySession()

  if (!who || !companyWide(who.rights.manage)) return { error: NO_RIGHT }
  if (!isUuid(itemId)) return { error: NOT_FOUND }

  const data = {
    name: text(values.name, 60),
    code: text(values.code, 20),
    sku: text(values.sku, 80),
    barcode: text(values.barcode, 80),
    archived: values.archived === true
  }

  const result = await run(
    who,
    'forge_supply_variant_save',
    { p_item_id: itemId, p_variant_id: uuidOrNull(variantId), p_data: data },
    'Unable to save the size.'
  )

  if (result.error) return result
  await audit(
    who,
    values.archived ? 'supply_variant.removed' : variantId ? 'supply_variant.updated' : 'supply_variant.created',
    'forge_supply_item',
    itemId,
    data
  )
  refresh()

  return { id: result.data, message: values.archived ? 'Size removed.' : 'Size saved.' }
}

// ---------------------------------------------------------------------------
// Supply rooms (managers at the location)
// ---------------------------------------------------------------------------

export type RoomValues = {
  location_id?: string
  parent_id?: string
  code?: string
  name?: string
  kind?: string
  custodian_personnel_id?: string
  notes?: string
}

export const saveRoom = async (roomId: string | null, values: RoomValues): Promise<Result> => {
  const who = await supplySession()

  if (!who) return { error: NO_RIGHT }

  const data = {
    location_id: uuidOrNull(values.location_id),
    parent_id: uuidOrNull(values.parent_id),
    code: text(values.code, 30),
    name: text(values.name, 120),
    kind: pick(values.kind, ROOM_KINDS, 'supply_room'),
    custodian_personnel_id: uuidOrNull(values.custodian_personnel_id),
    notes: text(values.notes, 1000)
  }

  if (!covers(who.rights.manage, data.location_id)) return { error: "You can't manage supplies at that location." }
  let before: Record<string, unknown> | null = null

  if (roomId) {
    const room = await roomFor(who, roomId, 'manage')

    if (!room) return { error: NOT_FOUND }
    before = room as unknown as Record<string, unknown>
  }

  const result = await run(
    who,
    'forge_supply_location_save',
    { p_supply_location_id: roomId, p_data: data },
    'Unable to save the supply room.'
  )

  if (result.error) return result
  await audit(
    who,
    roomId ? 'supply_location.updated' : 'supply_location.created',
    'forge_supply_location',
    result.data,
    data,
    before
  )
  refresh()

  return { id: result.data, message: roomId ? 'Supply room saved.' : 'Supply room added.' }
}

export const archiveRoom = async (roomId: string): Promise<Result> => {
  const who = await supplySession()

  if (!who) return { error: NO_RIGHT }
  const room = await roomFor(who, roomId, 'manage')

  if (!room) return { error: NOT_FOUND }
  const result = await supplyRpc('forge_supply_location_archive', { ...actor(who), p_supply_location_id: room.id })

  if (result.error) return { error: friendly(result.error) }
  await audit(who, 'supply_location.archived', 'forge_supply_location', room.id, { archived: true })
  refresh()

  return { id: room.id, message: 'Supply room archived.' }
}

export const setStockLevels = async (
  itemId: string,
  variantId: string | null,
  roomId: string,
  values: { min_quantity?: string; max_quantity?: string; reorder_point?: string }
): Promise<Result> => {
  const who = await supplySession()

  if (!who) return { error: NO_RIGHT }
  const room = await roomFor(who, roomId, 'manage')

  if (!room || !isUuid(itemId)) return { error: NOT_FOUND }

  const data = {
    min_quantity: numberText(values.min_quantity),
    max_quantity: numberText(values.max_quantity),
    reorder_point: numberText(values.reorder_point)
  }

  const result = await supplyRpc('forge_supply_stock_levels', {
    ...actor(who),
    p_item_id: itemId,
    p_variant_id: uuidOrNull(variantId),
    p_supply_location_id: room.id,
    p_data: data
  })

  if (result.error) return { error: friendly(result.error) }
  await audit(who, 'supply_stock.levels', 'forge_supply_item', itemId, {
    ...data,
    supply_location_id: room.id,
    variant_id: variantId
  })
  refresh()

  return { message: 'Stocking levels saved.' }
}

// ---------------------------------------------------------------------------
// Stock: receive, transfer, adjust, lots, units (supplies.stock)
// ---------------------------------------------------------------------------

export type ReceiveValues = {
  item_id?: string
  variant_id?: string
  supply_location_id?: string
  quantity?: string
  unit_cost?: string
  lot_number?: string
  manufacturer_lot?: string
  expires_on?: string
  received_on?: string
  serials?: string[]
  reason?: string
}

export const receiveStock = async (values: ReceiveValues): Promise<Result> => {
  const who = await supplySession()

  if (!who) return { error: NO_RIGHT }
  const room = await roomFor(who, values.supply_location_id, 'stock')

  if (!room) return { error: "You can't receive stock into that supply room." }

  const data = {
    item_id: uuidOrNull(values.item_id),
    variant_id: uuidOrNull(values.variant_id),
    supply_location_id: room.id,
    quantity: numberText(values.quantity),
    unit_cost: numberText(values.unit_cost),
    lot_number: text(values.lot_number, 60),
    manufacturer_lot: text(values.manufacturer_lot, 60),
    expires_on: dateOrNull(values.expires_on),
    received_on: dateOrNull(values.received_on),
    serials: Array.isArray(values.serials)
      ? values.serials.map(value => (typeof value === 'string' ? value.trim().slice(0, 80) : ''))
      : [],
    reason: text(values.reason, 300)
  }

  const result = await run(who, 'forge_supply_receive', { p_data: data }, 'Unable to receive the stock.')

  if (result.error) return result
  await audit(who, 'supply_stock.received', 'forge_supply_item', data.item_id as string, data)
  refresh()

  return { message: 'Stock received.' }
}

export type TransferValues = {
  from_supply_location_id?: string
  to_supply_location_id?: string
  department_id?: string
  note?: string
  lines?: LineValues[]
}

export type LineValues = {
  item_id?: string
  variant_id?: string | null
  quantity?: string
  lot_id?: string | null
  serial_ids?: string[]
  assign?: boolean
  replacement_due_on?: string
  expected_return_on?: string
}

const cleanLines = (lines: unknown) =>
  (Array.isArray(lines) ? lines : []).slice(0, 100).map((line: LineValues) => ({
    item_id: uuidOrNull(line?.item_id),
    variant_id: uuidOrNull(line?.variant_id),
    quantity: numberText(line?.quantity),
    lot_id: uuidOrNull(line?.lot_id),
    serial_ids: Array.isArray(line?.serial_ids) ? line.serial_ids.filter(isUuid) : [],
    ...(line?.assign === undefined ? {} : { assign: line.assign === true }),
    replacement_due_on: dateOrNull(line?.replacement_due_on),
    expected_return_on: dateOrNull(line?.expected_return_on)
  }))

export const transferStock = async (values: TransferValues): Promise<Result> => {
  const who = await supplySession()

  if (!who) return { error: NO_RIGHT }

  const [from, to] = await Promise.all([
    roomFor(who, values.from_supply_location_id, 'stock'),
    roomFor(who, values.to_supply_location_id, 'stock')
  ])

  if (!from || !to) return { error: "You can't move stock between those supply rooms." }

  const data = {
    from_supply_location_id: from.id,
    to_supply_location_id: to.id,
    department_id: uuidOrNull(values.department_id),
    note: text(values.note, 500),
    lines: cleanLines(values.lines)
  }

  const result = await run(who, 'forge_supply_transfer', { p_data: data }, 'Unable to move the stock.')

  if (result.error) return result
  await audit(who, 'supply_stock.transferred', 'forge_supply_transfer', result.data, data)
  refresh()

  return { id: result.data, message: 'Stock moved.' }
}

export type AdjustValues = {
  item_id?: string
  variant_id?: string
  supply_location_id?: string
  quantity?: string
  lot_id?: string
  reason?: string
  counted?: boolean
}

export const adjustStock = async (values: AdjustValues): Promise<Result> => {
  const who = await supplySession()

  if (!who) return { error: NO_RIGHT }
  const room = await roomFor(who, values.supply_location_id, 'stock')

  if (!room) return { error: "You can't adjust stock in that supply room." }

  const data = {
    item_id: uuidOrNull(values.item_id),
    variant_id: uuidOrNull(values.variant_id),
    supply_location_id: room.id,
    quantity: numberText(values.quantity),
    lot_id: uuidOrNull(values.lot_id),
    reason: text(values.reason, 300),
    counted: values.counted === true
  }

  const result = await supplyRpc<string | null>('forge_supply_adjust', { ...actor(who), p_data: data })

  if (result.error) return { error: friendly(result.error) }
  if (!result.data) return { message: 'The quantity was already right: nothing changed.' }
  await audit(who, 'supply_stock.adjusted', 'forge_supply_item', data.item_id as string, data)
  refresh()

  return { message: 'Stock adjusted.' }
}

export const quarantineLot = async (lotId: string, quarantined: boolean, reason?: string): Promise<Result> => {
  const who = await supplySession()

  if (!who) return { error: NO_RIGHT }
  const lot = isUuid(lotId) ? await loadLot(who.organizationId, lotId) : null

  if (!lot || !covers(who.rights.stock, lot.location_id)) return { error: NOT_FOUND }

  const result = await supplyRpc('forge_supply_lot_quarantine', {
    ...actor(who),
    p_lot_id: lot.id,
    p_data: { quarantined, reason: text(reason, 300) }
  })

  if (result.error) return { error: friendly(result.error) }
  await audit(who, quarantined ? 'supply_lot.quarantined' : 'supply_lot.released', 'forge_supply_lot', lot.id, {
    quarantined,
    reason
  })
  refresh()

  return { message: quarantined ? 'Lot quarantined.' : 'Lot released.' }
}

export const setUnitStatus = async (unitId: string, status: string, note?: string): Promise<Result> => {
  const who = await supplySession()

  if (!who) return { error: NO_RIGHT }
  const unit = isUuid(unitId) ? await loadUnit(who.organizationId, unitId) : null

  if (!unit || !covers(who.rights.stock, unit.location_id)) return { error: NOT_FOUND }

  const result = await supplyRpc('forge_supply_serial_status', {
    ...actor(who),
    p_serial_id: unit.id,
    p_data: { status, note: text(note, 300) }
  })

  if (result.error) return { error: friendly(result.error) }
  await audit(who, 'supply_unit.status', 'forge_supply_serial', unit.id, { status, note }, { status: unit.status })
  refresh()

  return { message: 'Unit updated.' }
}

// ---------------------------------------------------------------------------
// Issue and returns (supplies.issue)
// ---------------------------------------------------------------------------

export type IssueValues = {
  supply_location_id?: string
  personnel_id?: string
  department_id?: string
  recipient_name?: string
  signature_data_url?: string | null
  note?: string
  training_override_reason?: string
  lines?: LineValues[]
}

export const issueSupplies = async (values: IssueValues): Promise<Result> => {
  const who = await supplySession()

  if (!who) return { error: NO_RIGHT }
  const room = await roomFor(who, values.supply_location_id, 'issue')

  if (!room) return { error: "You can't issue supplies from that supply room." }
  const override = text(values.training_override_reason, 500)

  if (override && !covers(who.rights.manage, room.location_id))
    return { error: 'Only a supplies manager here can issue without the required training.' }

  const signature =
    typeof values.signature_data_url === 'string' && values.signature_data_url.startsWith('data:image/')
      ? values.signature_data_url
      : null

  const data = {
    supply_location_id: room.id,
    personnel_id: uuidOrNull(values.personnel_id),
    department_id: uuidOrNull(values.department_id),
    recipient_name: text(values.recipient_name, 160),
    signature_data_url: signature,
    note: text(values.note, 1000),
    training_override_reason: override,
    lines: cleanLines(values.lines)
  }

  const result = await run(who, 'forge_supply_issue', { p_data: data }, 'Unable to issue the supplies.')

  if (result.error) return result
  await audit(who, 'supply_issue.created', 'forge_supply_issue', result.data, {
    ...data,
    signature_data_url: signature ? '(signed)' : null
  })
  refresh()

  return { id: result.data, message: 'Supplies issued.' }
}

/** For the issue form: the courses the chosen person still needs, per item. */
export const checkIssueTraining = async (
  personnelId: string,
  itemIds: string[]
): Promise<{ missing: Record<string, string[]> }> => {
  const who = await supplySession()

  if (!who || !who.rights.issue || !isUuid(personnelId)) return { missing: {} }
  const missing = await trainingMissing(who.organizationId, personnelId, (itemIds || []).filter(isUuid).slice(0, 100))

  return { missing: Object.fromEntries(missing) }
}

export type ReturnValues = {
  item_id?: string
  variant_id?: string
  supply_location_id?: string
  quantity?: string
  lot_number?: string
  serial_ids?: string[]
  personnel_id?: string
  condition?: string
  reason?: string
}

export const returnSupplies = async (values: ReturnValues): Promise<Result> => {
  const who = await supplySession()

  if (!who) return { error: NO_RIGHT }
  const room = await roomFor(who, values.supply_location_id, 'issue')

  if (!room) return { error: "You can't return supplies to that supply room." }

  const data = {
    item_id: uuidOrNull(values.item_id),
    variant_id: uuidOrNull(values.variant_id),
    supply_location_id: room.id,
    quantity: numberText(values.quantity),
    lot_number: text(values.lot_number, 60),
    serial_ids: Array.isArray(values.serial_ids) ? values.serial_ids.filter(isUuid) : [],
    personnel_id: uuidOrNull(values.personnel_id),
    condition: text(values.condition, 20),
    reason: text(values.reason, 300)
  }

  const result = await supplyRpc('forge_supply_return', { ...actor(who), p_data: data })

  if (result.error) return { error: friendly(result.error) }
  await audit(who, 'supply_stock.returned', 'forge_supply_item', data.item_id as string, data)
  refresh()

  return { message: 'Return recorded.' }
}

export const returnAssignment = async (
  assignmentId: string,
  values: { condition?: string; disposition?: string; supply_location_id?: string; note?: string }
): Promise<Result> => {
  const who = await supplySession()

  if (!who) return { error: NO_RIGHT }
  const assignment = isUuid(assignmentId) ? await loadAssignment(who.organizationId, assignmentId) : null

  if (!assignment || !covers(who.rights.issue, assignment.location_id)) return { error: NOT_FOUND }
  const condition = pick(values.condition, RETURN_CONDITIONS, 'good')
  let roomId: string | null = null

  if (values.supply_location_id) {
    const room = await roomFor(who, values.supply_location_id, 'issue')

    if (!room) return { error: "You can't return supplies to that supply room." }
    roomId = room.id
  }

  const data = {
    condition: values.condition ? condition : null,
    disposition: values.disposition === 'scrap' ? 'scrap' : 'return_to_stock',
    supply_location_id: roomId,
    note: text(values.note, 500)
  }

  const result = await supplyRpc('forge_supply_assignment_return', {
    ...actor(who),
    p_assignment_id: assignment.id,
    p_data: data
  })

  if (result.error) return { error: friendly(result.error) }
  await audit(who, 'supply_assignment.returned', 'forge_supply_assignment', assignment.id, data, {
    status: assignment.status
  })
  refresh()

  return { message: 'Return recorded.' }
}

// ---------------------------------------------------------------------------
// Settings (company-wide managers)
// ---------------------------------------------------------------------------

export const saveSupplySettings = async (values: Partial<SupplySettings>): Promise<Result> => {
  const who = await supplySession()

  if (!who || !companyWide(who.rights.manage)) return { error: NO_RIGHT }

  const settings = normalizeSupplySettings({
    ...values,
    expiry_warning_days: Number(values.expiry_warning_days),
    inspection_warning_days: Number(values.inspection_warning_days),
    ppe_replacement_warning_days: Number(values.ppe_replacement_warning_days)
  })

  const problems = supplySettingsProblems(settings)

  if (problems.length) return { error: problems[0] }

  // Port slice 28d: the monthly department report is a scheduled saved report in Reporting.
  const { data: current } = await serviceDb()
    .from('forge_supply_settings')
    .select('monthly_report_id')
    .eq('organization_id', who.organizationId)
    .maybeSingle()

  const monthly = await syncMonthlyDepartmentReport({
    organizationId: who.organizationId,
    userId: who.userId,
    enabled: settings.monthly_department_report,
    savedReportId: current?.monthly_report_id ?? null
  })

  if (monthly.error) return { error: monthly.error }

  const result = await supplyRpc('forge_supply_save_settings', {
    ...actor(who),
    p_data: { ...settings, monthly_report_id: monthly.savedReportId }
  })

  if (result.error) return { error: friendly(result.error) }
  await audit(who, 'supply_settings.updated', 'forge_supply_settings', who.organizationId, settings)
  refresh()
  revalidatePath('/reporting')

  return { message: 'Settings saved.' }
}
