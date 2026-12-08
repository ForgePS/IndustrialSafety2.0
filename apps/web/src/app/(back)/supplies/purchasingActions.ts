'use server'

import { revalidatePath } from 'next/cache'

import { writeForgeAudit } from '@/lib/forgeAudit'
import type { Grant } from '@/lib/forgeSupplyAccess'
import { covers, loadItem, loadRoom, loadUnit, lowStock, supplyRpc } from '@/lib/forgeSupplyAccess'
import {
  loadCount,
  loadKit,
  loadOrder,
  loadPurchaseRequest,
  loadRecall,
  liveMatchLocations,
  loadRecallMatches,
  loadVendor,
  loadVendorItem
} from '@/lib/forgeSupplyPurchasing'
import {
  COUNT_TYPES,
  dateOrNull,
  friendly,
  INSPECTION_TYPES,
  isUuid,
  KIT_TYPES,
  numberList,
  numberText,
  pick,
  RECALL_ACTIONS,
  text,
  UNIT_CONDITIONS,
  uuidOrNull,
  vendorProblems
} from '@/lib/forgeSupplyRules'
import { supplySession } from '@/lib/forgeSupplyServer'
import type { SupplySession } from '@/lib/forgeSupplyServer'

/**
 * Port slice 28c: vendors, purchase requests and orders, receiving, reorder, counts, unit inspections, kits and recalls.
 * Every action finds the person's rights again and checks them against the record's location; writes go through the
 * database workflow functions (forge_supply_*), whose errors are plain language.
 *
 *   vendors                       supplies.purchase (any location) or company-wide supplies.manage
 *   purchase requests             raise: supplies.stock or supplies.purchase at the room; decide and order: supplies.purchase
 *   purchase orders, reorder      supplies.purchase at the ship-to room; receive: supplies.stock or supplies.purchase
 *   counts                        supplies.stock at the room; approve or send back: supplies.manage
 *   inspections, kit checks       supplies.inspect or supplies.stock at the location
 *   kits                          set up: supplies.manage; restock: supplies.stock
 *   recalls                       supplies.manage; dealing with what was found: supplies.stock or supplies.manage there
 */

type Result = { error?: string; message?: string; id?: string }

const NO_RIGHT = 'You do not have permission to do that here.'
const NOT_FOUND = "That record wasn't found, or you can't change it."

type RightName = 'view' | 'issue' | 'stock' | 'manage' | 'purchase' | 'inspect'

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

/** Whether any of the rights reaches the location. */
const can = (who: SupplySession, locationId: string | null | undefined, ...rights: RightName[]) =>
  rights.some(right => covers(who.rights[right] as Grant | null, locationId))

const run = async <T = any>(who: SupplySession, fn: string, params: Record<string, unknown>) => {
  const result = await supplyRpc<T>(fn, { ...actor(who), ...params })

  if (result.error) return { error: friendly(result.error) }

  return { data: result.data as T }
}

const roomAt = async (who: SupplySession, roomId: unknown, ...rights: RightName[]) => {
  if (!isUuid(roomId)) return null
  const room = await loadRoom(who.organizationId, roomId)

  return room && !room.archived_at && can(who, room.location_id, ...rights) ? room : null
}

// ---------------------------------------------------------------------------
// Vendors
// ---------------------------------------------------------------------------

const vendorRight = (who: SupplySession) => Boolean(who.rights.purchase) || who.rights.manage?.locations === null

export type VendorValues = Record<string, string>

const VENDOR_FIELDS = [
  'name',
  'account_number',
  'contact_name',
  'phone',
  'email',
  'website',
  'address_line1',
  'address_line2',
  'city',
  'region',
  'postal_code',
  'country',
  'payment_terms',
  'shipping_terms',
  'notes'
]

export const saveVendor = async (vendorId: string | null, values: VendorValues): Promise<Result> => {
  const who = await supplySession()

  if (!who || !vendorRight(who)) return { error: NO_RIGHT }
  if (vendorId && !(isUuid(vendorId) && (await loadVendor(who.organizationId, vendorId)))) return { error: NOT_FOUND }

  const data: Record<string, unknown> = Object.fromEntries(
    VENDOR_FIELDS.map(key => [key, text(values[key], key === 'notes' ? 2000 : 200)])
  )

  data.status = values.status === 'inactive' ? 'inactive' : 'active'
  const problems = vendorProblems({ name: String(data.name || ''), email: data.email as string | null })

  if (problems.length) return { error: problems[0] }
  const result = await run<string>(who, 'forge_supply_vendor_save', { p_vendor_id: vendorId, p_data: data })

  if (result.error) return result
  await audit(
    who,
    vendorId ? 'supply_vendor.updated' : 'supply_vendor.created',
    'forge_supply_vendor',
    result.data!,
    data
  )
  refresh()

  return { id: result.data, message: 'Vendor saved.' }
}

export type VendorItemValues = {
  vendor_id?: string
  item_id?: string
  variant_id?: string
  vendor_part_number?: string
  package_size?: string
  unit_cost?: string
  minimum_order?: string
  lead_time_days?: string
  preferred?: boolean
  notes?: string
}

export const saveVendorItem = async (vendorItemId: string | null, values: VendorItemValues): Promise<Result> => {
  const who = await supplySession()

  if (!who || !vendorRight(who)) return { error: NO_RIGHT }
  if (vendorItemId && !(isUuid(vendorItemId) && (await loadVendorItem(who.organizationId, vendorItemId))))
    return { error: NOT_FOUND }
  if (!vendorItemId && !uuidOrNull(values.item_id)) return { error: 'Choose the item.' }

  const data = {
    vendor_id: uuidOrNull(values.vendor_id),
    item_id: uuidOrNull(values.item_id),
    variant_id: uuidOrNull(values.variant_id),
    vendor_part_number: text(values.vendor_part_number, 80),
    package_size: numberText(values.package_size),
    unit_cost: numberText(values.unit_cost),
    minimum_order: numberText(values.minimum_order),
    lead_time_days: numberText(values.lead_time_days),
    preferred: values.preferred === true,
    notes: text(values.notes, 500)
  }

  const result = await run<string>(who, 'forge_supply_vendor_item_save', {
    p_vendor_item_id: vendorItemId,
    p_data: data
  })

  if (result.error) return result
  await audit(who, 'supply_vendor_item.saved', 'forge_supply_vendor_item', result.data!, data)
  refresh()

  return { id: result.data, message: 'Saved.' }
}

export const removeVendorItem = async (vendorItemId: string): Promise<Result> => {
  const who = await supplySession()

  if (!who || !vendorRight(who)) return { error: NO_RIGHT }
  const line = isUuid(vendorItemId) ? await loadVendorItem(who.organizationId, vendorItemId) : null

  if (!line) return { error: NOT_FOUND }
  const result = await run(who, 'forge_supply_vendor_item_remove', { p_vendor_item_id: line.id })

  if (result.error) return result
  await audit(who, 'supply_vendor_item.removed', 'forge_supply_vendor_item', line.id, null, line)
  refresh()

  return { message: 'Removed from the vendor.' }
}

// ---------------------------------------------------------------------------
// Purchase orders
// ---------------------------------------------------------------------------

export type OrderLineValues = {
  id?: string | null
  item_id?: string | null
  variant_id?: string | null
  description?: string
  quantity?: string
  unit_cost?: string
  note?: string
}

export type OrderValues = {
  vendor_id?: string
  supply_location_id?: string
  expected_on?: string
  vendor_reference?: string
  notes?: string
  tax?: string
  shipping?: string
  lines?: OrderLineValues[]
}

const cleanLines = (lines: OrderLineValues[] = []) =>
  lines.slice(0, 200).map(line => ({
    id: uuidOrNull(line.id),
    item_id: uuidOrNull(line.item_id),
    variant_id: uuidOrNull(line.variant_id),
    description: text(line.description, 300),
    quantity: numberText(line.quantity),
    unit_cost: numberText(line.unit_cost),
    note: text(line.note, 300)
  }))

export const saveOrder = async (orderId: string | null, values: OrderValues): Promise<Result> => {
  const who = await supplySession()

  if (!who) return { error: NO_RIGHT }

  if (orderId) {
    const order = isUuid(orderId) ? await loadOrder(who.organizationId, orderId) : null

    if (!order || !can(who, order.location_id, 'purchase')) return { error: NOT_FOUND }
  }

  if (!(await roomAt(who, values.supply_location_id, 'purchase'))) return { error: NO_RIGHT }

  const data = {
    vendor_id: uuidOrNull(values.vendor_id),
    supply_location_id: uuidOrNull(values.supply_location_id),
    expected_on: dateOrNull(values.expected_on),
    vendor_reference: text(values.vendor_reference, 80),
    notes: text(values.notes, 2000),
    tax: numberText(values.tax),
    shipping: numberText(values.shipping),
    lines: cleanLines(values.lines)
  }

  const result = await run<string>(who, 'forge_supply_po_save', { p_po_id: orderId, p_data: data })

  if (result.error) return result
  await audit(
    who,
    orderId ? 'supply_po.updated' : 'supply_po.created',
    'forge_supply_purchase_order',
    result.data!,
    data
  )
  refresh()

  return { id: result.data, message: 'Purchase order saved.' }
}

const orderStep = async (
  orderId: string,
  rights: RightName[],
  fn: string,
  params: Record<string, unknown>,
  auditAction: string,
  message: string
): Promise<Result> => {
  const who = await supplySession()

  if (!who) return { error: NO_RIGHT }
  const order = isUuid(orderId) ? await loadOrder(who.organizationId, orderId) : null

  if (!order || !can(who, order.location_id, ...rights)) return { error: NOT_FOUND }
  const result = await run(who, fn, { p_po_id: order.id, ...params })

  if (result.error) return result
  await audit(
    who,
    auditAction,
    'forge_supply_purchase_order',
    order.id,
    { ...params, result: result.data ?? null },
    {
      status: order.status
    }
  )
  refresh()

  return {
    id: typeof result.data === 'object' && result.data ? (result.data as any).id : order.id,
    message: typeof message === 'string' ? message : 'Done.'
  }
}

export const approveOrder = async (orderId: string) =>
  orderStep(orderId, ['purchase', 'manage'], 'forge_supply_po_approve', {}, 'supply_po.approved', 'Order approved.')

export const placeOrder = async (
  orderId: string,
  values: { order_date?: string; expected_on?: string; vendor_reference?: string }
) =>
  orderStep(
    orderId,
    ['purchase'],
    'forge_supply_po_order',
    {
      p_data: {
        order_date: dateOrNull(values.order_date),
        expected_on: dateOrNull(values.expected_on),
        vendor_reference: text(values.vendor_reference, 80)
      }
    },
    'supply_po.ordered',
    'Marked as ordered.'
  )

export const closeOrder = async (orderId: string, reason: string) =>
  orderStep(
    orderId,
    ['purchase'],
    'forge_supply_po_close',
    { p_data: { reason: text(reason, 300) } },
    'supply_po.closed',
    'Order closed short.'
  )

export const cancelOrder = async (orderId: string, reason: string) =>
  orderStep(
    orderId,
    ['purchase'],
    'forge_supply_po_cancel',
    { p_data: { reason: text(reason, 300) } },
    'supply_po.cancelled',
    'Order cancelled.'
  )

export type ReceiveLineValues = {
  line_id: string
  quantity?: string
  unit_cost?: string
  lot_number?: string
  manufacturer_lot?: string
  expires_on?: string
  serials?: string[]
}

export const receiveOrder = async (
  orderId: string,
  values: { received_on?: string; packing_slip?: string; note?: string; lines: ReceiveLineValues[] }
): Promise<Result> => {
  const who = await supplySession()

  if (!who) return { error: NO_RIGHT }
  const order = isUuid(orderId) ? await loadOrder(who.organizationId, orderId) : null

  if (!order || !can(who, order.location_id, 'stock', 'purchase')) return { error: NOT_FOUND }

  const data = {
    received_on: dateOrNull(values.received_on),
    packing_slip: text(values.packing_slip, 80),
    note: text(values.note, 1000),
    lines: (values.lines || []).slice(0, 200).map(line => ({
      line_id: uuidOrNull(line.line_id),
      quantity: numberText(line.quantity),
      unit_cost: numberText(line.unit_cost),
      lot_number: text(line.lot_number, 80),
      manufacturer_lot: text(line.manufacturer_lot, 80),
      expires_on: dateOrNull(line.expires_on),
      serials: (line.serials || []).slice(0, 500).map(serial => text(serial, 80) || '')
    }))
  }

  const result = await run<{ id: string; receipt_number: string }>(who, 'forge_supply_po_receive', {
    p_po_id: order.id,
    p_data: data
  })

  if (result.error) return result
  await audit(who, 'supply_po.received', 'forge_supply_purchase_order', order.id, {
    ...data,
    receipt: result.data
  })
  refresh()

  return { id: order.id, message: `${result.data!.receipt_number} recorded.` }
}

/** Low stock to draft orders with the preferred vendor, for the stock rows the person may order for. */
export const reorderLowStock = async (stockIds: string[]): Promise<Result & { orders?: number }> => {
  const who = await supplySession()

  if (!who || !who.rights.purchase) return { error: NO_RIGHT }
  const rows = await lowStock(who.organizationId, who.rights.purchase)
  const allowed = new Set(rows.map(row => row.stock_id))
  const ids = [...new Set((stockIds || []).filter(id => isUuid(id) && allowed.has(id)))]

  if (!ids.length) return { error: 'Choose the stock to reorder.' }

  const result = await run<{
    orders: { id: string; po_number: string }[]
    skipped: { stock_id: string; reason: string }[]
  }>(who, 'forge_supply_reorder', { p_data: { stock_ids: ids } })

  if (result.error) return result
  const { orders, skipped } = result.data!

  for (const order of orders)
    await audit(who, 'supply_po.reorder', 'forge_supply_purchase_order', order.id, { stock_ids: ids })
  refresh()
  const noVendor = skipped.filter(skip => skip.reason === 'No preferred vendor').length
  const onOrder = skipped.filter(skip => skip.reason === 'Already on order').length

  const parts = [
    orders.length
      ? `${orders.length === 1 ? 'Draft order' : 'Draft orders'} ${orders.map(order => order.po_number).join(', ')} ready.`
      : 'No orders made.',
    noVendor ? `${noVendor} without a preferred vendor.` : '',
    onOrder ? `${onOrder} already on order.` : ''
  ]

  return {
    ...(orders.length ? {} : { error: parts.filter(Boolean).join(' ') }),
    message: parts.filter(Boolean).join(' '),
    id: orders.length === 1 ? orders[0].id : undefined,
    orders: orders.length
  }
}

// ---------------------------------------------------------------------------
// Purchase requests
// ---------------------------------------------------------------------------

export const submitPurchaseRequest = async (values: {
  supply_location_id?: string
  vendor_id?: string
  needed_by?: string
  reason?: string
  lines?: (OrderLineValues & { estimated_unit_cost?: string })[]
}): Promise<Result> => {
  const who = await supplySession()

  if (!who) return { error: NO_RIGHT }
  if (!(await roomAt(who, values.supply_location_id, 'stock', 'purchase'))) return { error: NO_RIGHT }

  const data = {
    supply_location_id: uuidOrNull(values.supply_location_id),
    vendor_id: uuidOrNull(values.vendor_id),
    needed_by: dateOrNull(values.needed_by),
    reason: text(values.reason, 1000),
    lines: (values.lines || []).slice(0, 100).map(line => ({
      item_id: uuidOrNull(line.item_id),
      variant_id: uuidOrNull(line.variant_id),
      description: text(line.description, 300),
      quantity: numberText(line.quantity),
      estimated_unit_cost: numberText(line.estimated_unit_cost ?? line.unit_cost),
      note: text(line.note, 300)
    }))
  }

  const result = await run<{ id: string; request_number: string }>(who, 'forge_supply_pr_submit', { p_data: data })

  if (result.error) return result
  await audit(who, 'supply_purchase_request.submitted', 'forge_supply_purchase_request', result.data!.id, data)
  refresh()

  return { id: result.data!.id, message: `${result.data!.request_number} submitted.` }
}

const requestStep = async (
  requestId: string,
  fn: string,
  data: Record<string, unknown>,
  auditAction: string,
  message: string,
  { requesterMay = false }: { requesterMay?: boolean } = {}
): Promise<Result> => {
  const who = await supplySession()

  if (!who) return { error: NO_RIGHT }
  const request = isUuid(requestId) ? await loadPurchaseRequest(who.organizationId, requestId) : null

  if (!request) return { error: NOT_FOUND }
  if (!can(who, request.location_id, 'purchase') && !(requesterMay && request.requested_by === who.userId))
    return { error: NOT_FOUND }
  const result = await run(who, fn, { p_request_id: request.id, p_data: data })

  if (result.error) return result
  await audit(who, auditAction, 'forge_supply_purchase_request', request.id, data, { status: request.status })
  refresh()

  return { id: typeof result.data === 'string' ? result.data : request.id, message }
}

export const decidePurchaseRequest = async (requestId: string, approve: boolean, note: string) =>
  requestStep(
    requestId,
    'forge_supply_pr_decide',
    { approve, note: text(note, 1000) },
    approve ? 'supply_purchase_request.approved' : 'supply_purchase_request.rejected',
    approve ? 'Request approved.' : 'Request rejected.'
  )

export const orderPurchaseRequest = async (
  requestId: string,
  values: { vendor_id?: string; purchase_order_id?: string }
): Promise<Result> => {
  const who = await supplySession()

  if (!who) return { error: NO_RIGHT }

  if (isUuid(values.purchase_order_id)) {
    const order = await loadOrder(who.organizationId, values.purchase_order_id)

    if (!order || !can(who, order.location_id, 'purchase')) return { error: NOT_FOUND }
  }

  return requestStep(
    requestId,
    'forge_supply_pr_order',
    { vendor_id: uuidOrNull(values.vendor_id), purchase_order_id: uuidOrNull(values.purchase_order_id) },
    'supply_purchase_request.ordered',
    'Put on a purchase order.'
  )
}

export const cancelPurchaseRequest = async (requestId: string, reason: string) =>
  requestStep(
    requestId,
    'forge_supply_pr_cancel',
    { reason: text(reason, 300) },
    'supply_purchase_request.cancelled',
    'Request cancelled.',
    { requesterMay: true }
  )

// ---------------------------------------------------------------------------
// Counts
// ---------------------------------------------------------------------------

export const startCount = async (values: {
  supply_location_id?: string
  category_id?: string
  count_type?: string
  blind?: boolean
  note?: string
}): Promise<Result> => {
  const who = await supplySession()

  if (!who) return { error: NO_RIGHT }
  if (!(await roomAt(who, values.supply_location_id, 'stock'))) return { error: NO_RIGHT }

  const data = {
    supply_location_id: uuidOrNull(values.supply_location_id),
    category_id: uuidOrNull(values.category_id),
    count_type: pick(values.count_type, COUNT_TYPES, 'cycle'),
    blind: values.blind === true,
    note: text(values.note, 1000)
  }

  const result = await run<{ id: string; count_number: string }>(who, 'forge_supply_count_start', { p_data: data })

  if (result.error) return result
  await audit(who, 'supply_count.started', 'forge_supply_count', result.data!.id, data)
  refresh()

  return { id: result.data!.id, message: `${result.data!.count_number} started.` }
}

const countStep = async (
  countId: string,
  rights: RightName[],
  fn: string,
  data: Record<string, unknown> | undefined,
  auditAction: string,
  message: (result: any) => string
): Promise<Result> => {
  const who = await supplySession()

  if (!who) return { error: NO_RIGHT }
  const count = isUuid(countId) ? await loadCount(who.organizationId, countId) : null

  if (!count || !can(who, count.location_id, ...rights)) return { error: NOT_FOUND }
  const result = await run(who, fn, { p_count_id: count.id, ...(data === undefined ? {} : { p_data: data }) })

  if (result.error) return result
  if (auditAction)
    await audit(who, auditAction, 'forge_supply_count', count.id, { ...(data || {}), result: result.data ?? null })
  refresh()

  return { id: count.id, message: message(result.data) }
}

export const recordCount = async (countId: string, lines: { line_id: string; counted: string; note?: string }[]) =>
  countStep(
    countId,
    ['stock'],
    'forge_supply_count_record',
    {
      lines: (lines || []).slice(0, 2000).map(line => ({
        line_id: uuidOrNull(line.line_id),
        counted: numberText(line.counted),
        note: text(line.note, 300)
      }))
    },
    '',
    () => 'Counts saved.'
  )

export const submitCount = async (countId: string) =>
  countStep(countId, ['stock'], 'forge_supply_count_submit', undefined, 'supply_count.submitted', result =>
    result?.status === 'submitted'
      ? 'Submitted for approval.'
      : `Count completed${result?.adjusted ? `: ${result.adjusted} adjusted` : ': no differences'}.`
  )

export const approveCount = async (countId: string, note: string) =>
  countStep(
    countId,
    ['manage'],
    'forge_supply_count_approve',
    { note: text(note, 1000) },
    'supply_count.approved',
    result => `Count approved${result?.adjusted ? `: ${result.adjusted} adjusted` : ''}.`
  )

export const reopenCount = async (countId: string, note: string) =>
  countStep(
    countId,
    ['manage'],
    'forge_supply_count_reopen',
    { note: text(note, 1000) },
    'supply_count.reopened',
    () => 'Sent back to be recounted.'
  )

export const cancelCount = async (countId: string, reason: string) =>
  countStep(
    countId,
    ['stock', 'manage'],
    'forge_supply_count_cancel',
    { reason: text(reason, 300) },
    'supply_count.cancelled',
    () => 'Count cancelled.'
  )

// ---------------------------------------------------------------------------
// Inspections
// ---------------------------------------------------------------------------

export type InspectionValues = {
  inspection_type?: string
  inspected_on?: string
  inspector_personnel_id?: string
  inspector_name?: string
  result?: string
  condition?: string
  checklist?: { label: string; ok: boolean }[]
  deficiencies?: string
  corrective_action?: string
  next_inspection_on?: string
  return_to_service?: boolean
}

export const inspectUnit = async (unitId: string, values: InspectionValues): Promise<Result> => {
  const who = await supplySession()

  if (!who) return { error: NO_RIGHT }
  const unit = isUuid(unitId) ? await loadUnit(who.organizationId, unitId) : null

  if (!unit || !can(who, unit.location_id, 'inspect', 'stock')) return { error: NOT_FOUND }

  const data = {
    inspection_type: pick(values.inspection_type, INSPECTION_TYPES, 'periodic'),
    inspected_on: dateOrNull(values.inspected_on),
    inspector_personnel_id: uuidOrNull(values.inspector_personnel_id),
    inspector_name: text(values.inspector_name, 120),
    result: values.result === 'pass' || values.result === 'fail' ? values.result : null,
    condition: pick(values.condition, UNIT_CONDITIONS, values.result === 'fail' ? 'damaged' : 'good'),
    checklist: (values.checklist || [])
      .slice(0, 50)
      .map(entry => ({ label: text(entry.label, 120) || '', ok: entry.ok === true }))
      .filter(entry => entry.label),
    deficiencies: text(values.deficiencies, 2000),
    corrective_action: text(values.corrective_action, 2000),
    next_inspection_on: dateOrNull(values.next_inspection_on),
    return_to_service: values.return_to_service === true
  }

  const result = await run<string>(who, 'forge_supply_inspect', { p_serial_id: unit.id, p_data: data })

  if (result.error) return result
  await audit(
    who,
    'supply_inspection.recorded',
    'forge_supply_serial',
    unit.id,
    { ...data, inspection_id: result.data },
    {
      status: unit.status,
      condition: unit.condition
    }
  )
  refresh()

  return {
    id: result.data,
    message:
      data.result === 'fail'
        ? unit.status === 'available'
          ? `${unit.asset_number} failed and is out of service.`
          : `${unit.asset_number} failed.`
        : `${unit.asset_number} passed.`
  }
}

// ---------------------------------------------------------------------------
// Kits
// ---------------------------------------------------------------------------

export type KitValues = {
  name?: string
  kit_type?: string
  supply_location_id?: string
  placement?: string
  check_interval_days?: string
  notes?: string
  contents?: { item_id?: string; variant_id?: string; expected_quantity?: string }[]
}

export const saveKit = async (kitId: string | null, values: KitValues): Promise<Result> => {
  const who = await supplySession()

  if (!who) return { error: NO_RIGHT }

  if (kitId) {
    const kit = isUuid(kitId) ? await loadKit(who.organizationId, kitId) : null

    if (!kit || kit.status === 'archived' || !can(who, kit.location_id, 'manage')) return { error: NOT_FOUND }
  }

  if (!(await roomAt(who, values.supply_location_id, 'manage'))) return { error: NO_RIGHT }

  const data = {
    name: text(values.name, 160),
    kit_type: pick(values.kit_type, KIT_TYPES, 'first_aid'),
    supply_location_id: uuidOrNull(values.supply_location_id),
    placement: text(values.placement, 200),
    check_interval_days: numberText(values.check_interval_days),
    notes: text(values.notes, 2000),
    contents: (values.contents || [])
      .slice(0, 100)
      .filter(content => isUuid(content.item_id))
      .map(content => ({
        item_id: content.item_id,
        variant_id: uuidOrNull(content.variant_id),
        expected_quantity: numberText(content.expected_quantity)
      }))
  }

  const result = await run<string>(who, 'forge_supply_kit_save', { p_kit_id: kitId, p_data: data })

  if (result.error) return result
  await audit(who, kitId ? 'supply_kit.updated' : 'supply_kit.created', 'forge_supply_kit', result.data!, data)
  refresh()

  return { id: result.data, message: 'Kit saved.' }
}

const kitStep = async (
  kitId: string,
  rights: RightName[],
  fn: string,
  data: Record<string, unknown>,
  auditAction: string
): Promise<Result & { status?: string }> => {
  const who = await supplySession()

  if (!who) return { error: NO_RIGHT }
  const kit = isUuid(kitId) ? await loadKit(who.organizationId, kitId) : null

  if (!kit || kit.status === 'archived' || !can(who, kit.location_id, ...rights)) return { error: NOT_FOUND }
  if (
    fn === 'forge_supply_kit_restock' &&
    data.supply_location_id &&
    !(await roomAt(who, data.supply_location_id, 'stock'))
  )
    return { error: NO_RIGHT }
  const result = await run<string>(who, fn, { p_kit_id: kit.id, p_data: data })

  if (result.error) return result
  await audit(who, auditAction, 'forge_supply_kit', kit.id, { ...data, status: result.data }, { status: kit.status })
  refresh()

  return { id: kit.id, status: result.data, message: `Kit ${String(result.data || '').replace(/_/g, ' ')}.` }
}

export const checkKit = async (
  kitId: string,
  values: { checked_on?: string; notes?: string; lines: { content_id: string; found: string; expires_on?: string }[] }
) =>
  kitStep(
    kitId,
    ['inspect', 'stock'],
    'forge_supply_kit_check',
    {
      checked_on: dateOrNull(values.checked_on),
      notes: text(values.notes, 1000),
      lines: (values.lines || []).slice(0, 100).map(line => ({
        content_id: uuidOrNull(line.content_id),
        found: numberText(line.found),
        expires_on: dateOrNull(line.expires_on)
      }))
    },
    'supply_kit.checked'
  )

export const restockKit = async (
  kitId: string,
  values: {
    supply_location_id?: string
    notes?: string
    lines: { content_id: string; quantity: string; lot_id?: string; expires_on?: string }[]
  }
) =>
  kitStep(
    kitId,
    ['stock'],
    'forge_supply_kit_restock',
    {
      supply_location_id: uuidOrNull(values.supply_location_id),
      notes: text(values.notes, 1000),
      lines: (values.lines || []).slice(0, 100).map(line => ({
        content_id: uuidOrNull(line.content_id),
        quantity: numberText(line.quantity),
        lot_id: uuidOrNull(line.lot_id),
        expires_on: dateOrNull(line.expires_on)
      }))
    },
    'supply_kit.restocked'
  )

export const setKitStatus = async (
  kitId: string,
  status: 'out_of_service' | 'in_service' | 'archived',
  note?: string
) =>
  kitStep(
    kitId,
    status === 'archived' ? ['manage'] : ['manage', 'inspect', 'stock'],
    'forge_supply_kit_status',
    {
      status: pick(status, ['out_of_service', 'in_service', 'archived'] as const, 'out_of_service'),
      note: text(note, 300)
    },
    'supply_kit.' + status
  )

// ---------------------------------------------------------------------------
// Recalls
// ---------------------------------------------------------------------------

export type RecallValues = {
  title?: string
  manufacturer?: string
  reference?: string
  notice_date?: string
  item_id?: string
  model?: string
  lot_numbers?: string
  serial_numbers?: string
  description?: string
  action_required?: string
}

export const saveRecall = async (recallId: string | null, values: RecallValues): Promise<Result> => {
  const who = await supplySession()

  if (!who || !who.rights.manage) return { error: NO_RIGHT }
  if (recallId && !(isUuid(recallId) && (await loadRecall(who.organizationId, recallId)))) return { error: NOT_FOUND }
  const item = isUuid(values.item_id) ? await loadItem(who.organizationId, values.item_id) : null

  const data = {
    title: text(values.title, 200),
    manufacturer: text(values.manufacturer, 120),
    reference: text(values.reference, 120),
    notice_date: dateOrNull(values.notice_date),
    item_id: item?.id || null,
    model: text(values.model, 120),
    lot_numbers: numberList(values.lot_numbers || '').slice(0, 200),
    serial_numbers: numberList(values.serial_numbers || '').slice(0, 500),
    description: text(values.description, 4000),
    action_required: text(values.action_required, 2000)
  }

  const result = await run<string>(who, 'forge_supply_recall_save', { p_recall_id: recallId, p_data: data })

  if (result.error) return result

  // A new recall looks for what it affects at once.
  if (!recallId) await run(who, 'forge_supply_recall_scan', { p_recall_id: result.data })
  await audit(
    who,
    recallId ? 'supply_recall.updated' : 'supply_recall.created',
    'forge_supply_recall',
    result.data!,
    data
  )
  refresh()

  return { id: result.data, message: 'Recall saved.' }
}

export const scanRecall = async (recallId: string): Promise<Result> => {
  const who = await supplySession()

  if (!who || !who.rights.manage) return { error: NO_RIGHT }
  const recall = isUuid(recallId) ? await loadRecall(who.organizationId, recallId) : null

  if (!recall) return { error: NOT_FOUND }
  const result = await run<number>(who, 'forge_supply_recall_scan', { p_recall_id: recall.id })

  if (result.error) return result
  await audit(who, 'supply_recall.scanned', 'forge_supply_recall', recall.id, { found: result.data })
  refresh()

  return { id: recall.id, message: result.data ? `${result.data} more found.` : 'Nothing new found.' }
}

export const actOnRecall = async (
  recallId: string,
  matchIds: string[],
  action: string,
  note: string
): Promise<Result> => {
  const who = await supplySession()

  if (!who) return { error: NO_RIGHT }
  const recall = isUuid(recallId) ? await loadRecall(who.organizationId, recallId) : null

  if (!recall) return { error: NOT_FOUND }
  const matches = await loadRecallMatches(who.organizationId, recall.id, (matchIds || []).filter(isUuid).slice(0, 500))

  if (!matches.length) return { error: 'Choose what the action applies to.' }

  // Rights where each unit, lot or stock row is now, not where the recall found it: it may have moved since.
  const live = await liveMatchLocations(who.organizationId, matches)

  if (matches.some(match => !can(who, live.get(match.id), 'stock', 'manage'))) return { error: NO_RIGHT }

  const data = {
    match_ids: matches.map(match => match.id),
    action: pick(action, RECALL_ACTIONS, 'clear'),
    note: text(note, 1000)
  }

  const result = await run<number>(who, 'forge_supply_recall_act', { p_recall_id: recall.id, p_data: data })

  if (result.error) return result
  await audit(who, 'supply_recall.' + data.action, 'forge_supply_recall', recall.id, data)
  refresh()

  return { id: recall.id, message: `${result.data} updated.` }
}

export const closeRecall = async (recallId: string, note: string): Promise<Result> => {
  const who = await supplySession()

  if (!who || !who.rights.manage) return { error: NO_RIGHT }
  const recall = isUuid(recallId) ? await loadRecall(who.organizationId, recallId) : null

  if (!recall) return { error: NOT_FOUND }

  const result = await run(who, 'forge_supply_recall_close', {
    p_recall_id: recall.id,
    p_data: { note: text(note, 1000) }
  })

  if (result.error) return result
  await audit(who, 'supply_recall.closed', 'forge_supply_recall', recall.id, { note }, { status: recall.status })
  refresh()

  return { id: recall.id, message: 'Recall closed.' }
}
