import { createServiceRoleClient } from '@repo/supabase/server'

import { fetchAllRows } from '@/lib/forgeFetchAll'
import { fetchInChunks, selectAllPages, selectInChunks } from '@/lib/forgeInChunks'
import type { Grant } from '@/lib/forgeSupplyAccess'
import { inScope } from '@/lib/forgeSupplyAccess'

/**
 * Port slice 28c: reads for vendors, purchase requests and orders, receipts, counts, inspections, kits and recalls
 * (service role; the pages and actions check rights). Vendors and recalls are company-wide; orders, requests, counts,
 * kits and inspections belong to a location and are listed through the person's grant.
 */

const db = () => createServiceRoleClient() as any

const numbers = <T extends Record<string, any>>(row: T, keys: string[]): T => {
  const out: Record<string, any> = { ...row }

  for (const key of keys) out[key] = row[key] === null || row[key] === undefined ? null : Number(row[key])

  return out as T
}

// ---------------------------------------------------------------------------
// Vendors
// ---------------------------------------------------------------------------

export type Vendor = {
  id: string
  vendor_number: string
  name: string
  account_number: string | null
  contact_name: string | null
  phone: string | null
  email: string | null
  website: string | null
  address_line1: string | null
  address_line2: string | null
  city: string | null
  region: string | null
  postal_code: string | null
  country: string | null
  payment_terms: string | null
  shipping_terms: string | null
  notes: string | null
  status: 'active' | 'inactive'
  created_at: string
}

const VENDOR_COLUMNS =
  'id, vendor_number, name, account_number, contact_name, phone, email, website, address_line1, address_line2, city, region, postal_code, country, payment_terms, shipping_terms, notes, status, created_at'

export const listVendors = async (organizationId: string, { activeOnly = false }: { activeOnly?: boolean } = {}) => {
  let query = db().from('forge_supply_vendors').select(VENDOR_COLUMNS).eq('organization_id', organizationId)

  if (activeOnly) query = query.eq('status', 'active')
  const { data } = await query.order('name')

  return (data || []) as Vendor[]
}

export const loadVendor = async (organizationId: string, vendorId: string) => {
  const { data } = await db()
    .from('forge_supply_vendors')
    .select(VENDOR_COLUMNS)
    .eq('organization_id', organizationId)
    .eq('id', vendorId)
    .maybeSingle()

  return (data || null) as Vendor | null
}

export type VendorItem = {
  id: string
  vendor_id: string
  item_id: string
  variant_id: string | null
  vendor_part_number: string | null
  package_size: number | null
  unit_cost: number | null
  minimum_order: number | null
  lead_time_days: number | null
  preferred: boolean
  last_purchased_on: string | null
  last_cost: number | null
  notes: string | null
}

export const listVendorItems = async (
  organizationId: string,
  { vendorId, itemId }: { vendorId?: string; itemId?: string } = {}
) => {
  // A builder is changed by each call on it, so every page starts a fresh query.
  const { data } = await selectAllPages<any>((from, to) => {
    let query = db()
      .from('forge_supply_vendor_items')
      .select(
        'id, vendor_id, item_id, variant_id, vendor_part_number, package_size, unit_cost, minimum_order, lead_time_days, preferred, last_purchased_on, last_cost, notes'
      )
      .eq('organization_id', organizationId)

    if (vendorId) query = query.eq('vendor_id', vendorId)
    if (itemId) query = query.eq('item_id', itemId)

    return query.order('created_at').order('id').range(from, to)
  })

  return ((data || []) as any[]).map(row =>
    numbers(row, ['package_size', 'unit_cost', 'minimum_order', 'last_cost'])
  ) as VendorItem[]
}

export const loadVendorItem = async (organizationId: string, vendorItemId: string) => {
  const { data } = await db()
    .from('forge_supply_vendor_items')
    .select('id, vendor_id, item_id, variant_id')
    .eq('organization_id', organizationId)
    .eq('id', vendorItemId)
    .maybeSingle()

  return (data || null) as Pick<VendorItem, 'id' | 'vendor_id' | 'item_id' | 'variant_id'> | null
}

// ---------------------------------------------------------------------------
// Purchase orders and receipts
// ---------------------------------------------------------------------------

export type PurchaseOrder = {
  id: string
  po_number: string
  vendor_id: string
  supply_location_id: string
  location_id: string
  status: string
  order_date: string | null
  expected_on: string | null
  vendor_reference: string | null
  notes: string | null
  subtotal: number
  tax: number
  shipping: number
  total: number
  created_by: string | null
  approved_by: string | null
  approved_at: string | null
  ordered_by: string | null
  ordered_at: string | null
  received_at: string | null
  closed_by: string | null
  closed_at: string | null
  close_reason: string | null
  created_at: string
}

const PO_COLUMNS =
  'id, po_number, vendor_id, supply_location_id, location_id, status, order_date, expected_on, vendor_reference, notes, subtotal, tax, shipping, total, created_by, approved_by, approved_at, ordered_by, ordered_at, received_at, closed_by, closed_at, close_reason, created_at'

const toOrder = (row: any) => numbers(row, ['subtotal', 'tax', 'shipping', 'total']) as PurchaseOrder

export const listOrders = async (
  organizationId: string,
  grant: Grant | null,
  { statuses, vendorId }: { statuses?: string[]; vendorId?: string } = {}
) => {
  if (!grant) return [] as PurchaseOrder[]

  const rows = await fetchAllRows(() => {
    let query = db().from('forge_supply_purchase_orders').select(PO_COLUMNS).eq('organization_id', organizationId)

    if (statuses) query = query.in('status', statuses)
    if (vendorId) query = query.eq('vendor_id', vendorId)

    return inScope(query, grant).order('created_at', { ascending: false }).order('id')
  }, 'Unable to load purchase orders')

  return rows.map(toOrder)
}

export const loadOrder = async (organizationId: string, orderId: string) => {
  const { data } = await db()
    .from('forge_supply_purchase_orders')
    .select(PO_COLUMNS)
    .eq('organization_id', organizationId)
    .eq('id', orderId)
    .maybeSingle()

  return data ? toOrder(data) : null
}

export type PoLine = {
  id: string
  purchase_order_id: string
  line_number: number
  item_id: string | null
  variant_id: string | null
  description: string | null
  vendor_part_number: string | null
  quantity_ordered: number
  quantity_received: number
  unit_cost: number
  line_total: number
  purchase_request_line_id: string | null
  note: string | null
}

export const orderLines = async (orderIds: string[]) => {
  const out = new Map<string, PoLine[]>()

  if (!orderIds.length) return out

  // Grouped by order below, and each order's lines come from one slice, so each order keeps its line order.
  const rows = await fetchInChunks(
    orderIds,
    chunk =>
      db()
        .from('forge_supply_purchase_order_lines')
        .select(
          'id, purchase_order_id, line_number, item_id, variant_id, description, vendor_part_number, quantity_ordered, quantity_received, unit_cost, line_total, purchase_request_line_id, note'
        )
        .in('purchase_order_id', chunk)
        .order('line_number')
        .order('id'),
    'Unable to load order lines'
  )

  for (const row of rows) {
    const line = numbers(row, ['quantity_ordered', 'quantity_received', 'unit_cost', 'line_total']) as PoLine

    out.set(line.purchase_order_id, [...(out.get(line.purchase_order_id) || []), line])
  }

  return out
}

export type Receipt = {
  id: string
  receipt_number: string
  purchase_order_id: string
  received_on: string
  packing_slip: string | null
  note: string | null
  received_by: string | null
  created_at: string
  lines: {
    id: string
    purchase_order_line_id: string
    item_id: string | null
    variant_id: string | null
    quantity: number
    unit_cost: number | null
    lot_id: string | null
    lot_number: string | null
    expires_on: string | null
    serial_ids: string[]
  }[]
}

export const receiptsFor = async (organizationId: string, orderId: string) => {
  const { data } = await db()
    .from('forge_supply_receipts')
    .select('id, receipt_number, purchase_order_id, received_on, packing_slip, note, received_by, created_at')
    .eq('organization_id', organizationId)
    .eq('purchase_order_id', orderId)
    .order('created_at')

  const receipts = (data || []) as Omit<Receipt, 'lines'>[]

  if (!receipts.length) return [] as Receipt[]

  const { data: lines } = await db()
    .from('forge_supply_receipt_lines')
    .select(
      'id, receipt_id, purchase_order_line_id, item_id, variant_id, quantity, unit_cost, lot_id, lot_number, expires_on, serial_ids'
    )
    .in(
      'receipt_id',
      receipts.map(receipt => receipt.id)
    )
    .order('created_at')

  return receipts.map(receipt => ({
    ...receipt,
    lines: ((lines || []) as any[])
      .filter(line => line.receipt_id === receipt.id)
      .map(line => ({ ...numbers(line, ['quantity', 'unit_cost']), serial_ids: line.serial_ids || [] }))
  })) as Receipt[]
}

/** What is on order and still to come, by item, size and ship-to room ("item|size|room"). */
export const onOrder = async (organizationId: string) => {
  const { data } = await db().rpc('forge_supply_on_order', { p_organization_id: organizationId })

  return new Map<string, number>(
    ((data || []) as any[]).map(row => [
      `${row.item_id}|${row.variant_id || ''}|${row.supply_location_id}`,
      Number(row.quantity)
    ])
  )
}

// ---------------------------------------------------------------------------
// Purchase requests
// ---------------------------------------------------------------------------

export type PurchaseRequest = {
  id: string
  request_number: string
  supply_location_id: string
  location_id: string
  vendor_id: string | null
  needed_by: string | null
  reason: string | null
  status: string
  purchase_order_id: string | null
  requested_by: string | null
  submitted_at: string
  decided_by: string | null
  decided_at: string | null
  decision_note: string | null
}

const PR_COLUMNS =
  'id, request_number, supply_location_id, location_id, vendor_id, needed_by, reason, status, purchase_order_id, requested_by, submitted_at, decided_by, decided_at, decision_note'

export const listPurchaseRequests = async (
  organizationId: string,
  grant: Grant | null,
  { statuses }: { statuses?: string[] } = {}
) => {
  if (!grant) return [] as PurchaseRequest[]

  const rows = await fetchAllRows(() => {
    let query = db().from('forge_supply_purchase_requests').select(PR_COLUMNS).eq('organization_id', organizationId)

    if (statuses) query = query.in('status', statuses)

    return inScope(query, grant).order('submitted_at', { ascending: false }).order('id')
  }, 'Unable to load purchase requests')

  return rows as PurchaseRequest[]
}

export const loadPurchaseRequest = async (organizationId: string, requestId: string) => {
  const { data } = await db()
    .from('forge_supply_purchase_requests')
    .select(PR_COLUMNS)
    .eq('organization_id', organizationId)
    .eq('id', requestId)
    .maybeSingle()

  return (data || null) as PurchaseRequest | null
}

export type PrLine = {
  id: string
  purchase_request_id: string
  line_number: number
  item_id: string | null
  variant_id: string | null
  description: string | null
  quantity: number
  estimated_unit_cost: number | null
  note: string | null
}

export const purchaseRequestLines = async (requestIds: string[]) => {
  const out = new Map<string, PrLine[]>()

  if (!requestIds.length) return out

  const { data } = await selectInChunks<any>(requestIds, chunk =>
    db()
      .from('forge_supply_purchase_request_lines')
      .select(
        'id, purchase_request_id, line_number, item_id, variant_id, description, quantity, estimated_unit_cost, note'
      )
      .in('purchase_request_id', chunk)
      .order('line_number')
      .order('id')
  )

  for (const row of (data || []) as any[]) {
    const line = numbers(row, ['quantity', 'estimated_unit_cost']) as PrLine

    out.set(line.purchase_request_id, [...(out.get(line.purchase_request_id) || []), line])
  }

  return out
}

// ---------------------------------------------------------------------------
// Counts
// ---------------------------------------------------------------------------

export type Count = {
  id: string
  count_number: string
  supply_location_id: string
  location_id: string
  category_id: string | null
  count_type: string
  blind: boolean
  status: string
  note: string | null
  started_by: string | null
  started_at: string
  submitted_by: string | null
  submitted_at: string | null
  approved_by: string | null
  completed_at: string | null
  cancelled_at: string | null
  cancel_reason: string | null
  review_note: string | null
}

const COUNT_COLUMNS =
  'id, count_number, supply_location_id, location_id, category_id, count_type, blind, status, note, started_by, started_at, submitted_by, submitted_at, approved_by, completed_at, cancelled_at, cancel_reason, review_note'

export const listCounts = async (
  organizationId: string,
  grant: Grant | null,
  { statuses }: { statuses?: string[] } = {}
) => {
  if (!grant) return [] as Count[]

  const rows = await fetchAllRows(() => {
    let query = db().from('forge_supply_counts').select(COUNT_COLUMNS).eq('organization_id', organizationId)

    if (statuses) query = query.in('status', statuses)

    return inScope(query, grant).order('started_at', { ascending: false }).order('id')
  }, 'Unable to load counts')

  return rows as Count[]
}

export const loadCount = async (organizationId: string, countId: string) => {
  const { data } = await db()
    .from('forge_supply_counts')
    .select(COUNT_COLUMNS)
    .eq('organization_id', organizationId)
    .eq('id', countId)
    .maybeSingle()

  return (data || null) as Count | null
}

export type CountLine = {
  id: string
  line_number: number
  item_id: string
  variant_id: string | null
  lot_id: string | null
  expected: number
  counted: number | null
  variance: number | null
  note: string | null
  counted_by: string | null
  counted_at: string | null
  adjusted: boolean
}

export const countLines = async (countIds: string[]) => {
  const out = new Map<string, CountLine[]>()

  if (!countIds.length) return out

  const rows = await fetchInChunks(
    countIds,
    chunk =>
      db()
        .from('forge_supply_count_lines')
        .select(
          'id, count_id, line_number, item_id, variant_id, lot_id, expected, counted, variance, note, counted_by, counted_at, adjusted'
        )
        .in('count_id', chunk)
        .order('line_number')
        .order('id'),
    'Unable to load count lines'
  )

  for (const row of rows) {
    const line = numbers(row, ['expected', 'counted', 'variance']) as CountLine & { count_id: string }

    out.set(line.count_id, [...(out.get(line.count_id) || []), line])
  }

  return out
}

// ---------------------------------------------------------------------------
// Inspections
// ---------------------------------------------------------------------------

export type Inspection = {
  id: string
  serial_id: string
  item_id: string
  location_id: string | null
  inspection_type: string
  inspected_on: string
  inspector_user_id: string | null
  inspector_personnel_id: string | null
  inspector_name: string | null
  result: 'pass' | 'fail'
  condition: string
  checklist: { label: string; ok: boolean }[]
  deficiencies: string | null
  corrective_action: string | null
  next_inspection_on: string | null
  status_before: string | null
  status_after: string | null
  created_at: string
}

const INSPECTION_COLUMNS =
  'id, serial_id, item_id, location_id, inspection_type, inspected_on, inspector_user_id, inspector_personnel_id, inspector_name, result, condition, checklist, deficiencies, corrective_action, next_inspection_on, status_before, status_after, created_at'

export const listInspections = async (
  organizationId: string,
  grant: Grant | null,
  { serialId, limit = 100 }: { serialId?: string; limit?: number } = {}
) => {
  if (!grant) return [] as Inspection[]
  let query = db().from('forge_supply_inspections').select(INSPECTION_COLUMNS).eq('organization_id', organizationId)

  if (serialId) query = query.eq('serial_id', serialId)

  const { data } = await inScope(query, grant)
    .order('inspected_on', { ascending: false })
    .order('created_at', { ascending: false })
    .limit(limit)

  return (data || []) as Inspection[]
}

export const loadInspection = async (organizationId: string, inspectionId: string) => {
  const { data } = await db()
    .from('forge_supply_inspections')
    .select(INSPECTION_COLUMNS)
    .eq('organization_id', organizationId)
    .eq('id', inspectionId)
    .maybeSingle()

  return (data || null) as Inspection | null
}

// ---------------------------------------------------------------------------
// Kits
// ---------------------------------------------------------------------------

export type Kit = {
  id: string
  kit_number: string
  name: string
  kit_type: string
  supply_location_id: string
  location_id: string
  placement: string | null
  status: string
  status_note: string | null
  check_interval_days: number | null
  last_checked_on: string | null
  next_check_on: string | null
  notes: string | null
}

const KIT_COLUMNS =
  'id, kit_number, name, kit_type, supply_location_id, location_id, placement, status, status_note, check_interval_days, last_checked_on, next_check_on, notes'

export const listKits = async (organizationId: string, grant: Grant | null, { archived = false } = {}) => {
  if (!grant) return [] as Kit[]
  const { data } = await selectAllPages<any>((from, to) => {
    const query = db().from('forge_supply_kits').select(KIT_COLUMNS).eq('organization_id', organizationId)

    return inScope(archived ? query.eq('status', 'archived') : query.neq('status', 'archived'), grant)
      .order('name')
      .order('id')
      .range(from, to)
  })

  return (data || []) as Kit[]
}

export const loadKit = async (organizationId: string, kitId: string) => {
  const { data } = await db()
    .from('forge_supply_kits')
    .select(KIT_COLUMNS)
    .eq('organization_id', organizationId)
    .eq('id', kitId)
    .maybeSingle()

  return (data || null) as Kit | null
}

export type KitContent = {
  id: string
  kit_id: string
  item_id: string
  variant_id: string | null
  expected_quantity: number
  current_quantity: number
  expires_on: string | null
}

export const kitContents = async (kitIds: string[]) => {
  const out = new Map<string, KitContent[]>()

  if (!kitIds.length) return out

  const { data } = await selectInChunks<any>(kitIds, chunk =>
    db()
      .from('forge_supply_kit_contents')
      .select('id, kit_id, item_id, variant_id, expected_quantity, current_quantity, expires_on')
      .in('kit_id', chunk)
      .order('id')
  )

  for (const row of (data || []) as any[]) {
    const content = numbers(row, ['expected_quantity', 'current_quantity']) as KitContent

    out.set(content.kit_id, [...(out.get(content.kit_id) || []), content])
  }

  return out
}

export type KitCheck = {
  id: string
  kind: 'check' | 'restock'
  checked_on: string
  status_after: string
  lines: Record<string, any>[]
  notes: string | null
  supply_location_id: string | null
  checked_by: string | null
  created_at: string
}

export const kitChecks = async (kitId: string, limit = 50) => {
  const { data } = await db()
    .from('forge_supply_kit_checks')
    .select('id, kind, checked_on, status_after, lines, notes, supply_location_id, checked_by, created_at')
    .eq('kit_id', kitId)
    .order('created_at', { ascending: false })
    .limit(limit)

  return (data || []) as KitCheck[]
}

// ---------------------------------------------------------------------------
// Recalls
// ---------------------------------------------------------------------------

export type Recall = {
  id: string
  recall_number: string
  title: string
  manufacturer: string | null
  reference: string | null
  notice_date: string | null
  item_id: string
  model: string | null
  lot_numbers: string[]
  serial_numbers: string[]
  description: string | null
  action_required: string | null
  status: 'open' | 'closed'
  closed_at: string | null
  close_note: string | null
  created_at: string
}

const RECALL_COLUMNS =
  'id, recall_number, title, manufacturer, reference, notice_date, item_id, model, lot_numbers, serial_numbers, description, action_required, status, closed_at, close_note, created_at'

export const listRecalls = async (organizationId: string, { status }: { status?: 'open' | 'closed' } = {}) => {
  let query = db().from('forge_supply_recalls').select(RECALL_COLUMNS).eq('organization_id', organizationId)

  if (status) query = query.eq('status', status)
  const { data } = await query.order('created_at', { ascending: false })

  return (data || []) as Recall[]
}

export const loadRecall = async (organizationId: string, recallId: string) => {
  const { data } = await db()
    .from('forge_supply_recalls')
    .select(RECALL_COLUMNS)
    .eq('organization_id', organizationId)
    .eq('id', recallId)
    .maybeSingle()

  return (data || null) as Recall | null
}

export type RecallMatch = {
  id: string
  recall_id: string
  match_kind: 'lot' | 'serial' | 'stock' | 'assignment'
  lot_id: string | null
  serial_id: string | null
  stock_id: string | null
  assignment_id: string | null
  item_id: string
  variant_id: string | null
  supply_location_id: string | null
  location_id: string | null
  personnel_id: string | null
  quantity: number | null
  status: string
  note: string | null
  resolved_by: string | null
  resolved_at: string | null
}

/** What a recall found, at the person's locations (a match without a location is shown to company-wide grants only). */
export const recallMatches = async (recallIds: string[], grant: Grant | null) => {
  const out = new Map<string, RecallMatch[]>()

  if (!grant || !recallIds.length) return out

  // Grouped by recall below, and each recall's matches come from one slice, so each recall keeps its order.
  const rows = await fetchInChunks(
    recallIds,
    chunk =>
      inScope(
        db()
          .from('forge_supply_recall_matches')
          .select(
            'id, recall_id, match_kind, lot_id, serial_id, stock_id, assignment_id, item_id, variant_id, supply_location_id, location_id, personnel_id, quantity, status, note, resolved_by, resolved_at'
          )
          .in('recall_id', chunk),
        grant
      )
        .order('created_at')
        .order('id'),
    'Unable to load recall matches'
  )

  for (const row of rows) {
    const match = numbers(row, ['quantity']) as RecallMatch

    out.set(match.recall_id, [...(out.get(match.recall_id) || []), match])
  }

  return out
}

/** Matches as stored, for the actions (any location). */
export const loadRecallMatches = async (organizationId: string, recallId: string, matchIds: string[]) => {
  if (!matchIds.length) return [] as RecallMatch[]

  const { data } = await selectInChunks<any>(matchIds, chunk =>
    db()
      .from('forge_supply_recall_matches')
      .select('id, recall_id, match_kind, location_id, lot_id, serial_id, stock_id, assignment_id, status')
      .eq('organization_id', organizationId)
      .eq('recall_id', recallId)
      .in('id', chunk)
      .order('id')
  )

  return (data || []) as RecallMatch[]
}

/**
 * Where each recall match is now. A match keeps the location it was found at, but a unit can be transferred and a
 * supply room moved to another location since, so rights are checked against the unit, lot or stock row as it is.
 * Assignments stay at the location they were issued from.
 */
export const liveMatchLocations = async (
  organizationId: string,
  matches: Pick<RecallMatch, 'id' | 'location_id' | 'lot_id' | 'serial_id' | 'stock_id'>[]
) => {
  const ids = (key: 'lot_id' | 'serial_id' | 'stock_id') =>
    [...new Set(matches.map(match => match[key]).filter(Boolean))] as string[]

  const read = async (table: string, list: string[]) =>
    list.length
      ? new Map(
          (
            ((
              await selectInChunks<any>(list, chunk =>
                db().from(table).select('id, location_id').eq('organization_id', organizationId).in('id', chunk).order('id')
              )
            ).data || []) as any[]
          ).map(row => [row.id as string, row.location_id as string | null])
        )
      : new Map<string, string | null>()

  const [lots, serials, stock] = await Promise.all([
    read('forge_supply_lots', ids('lot_id')),
    read('forge_supply_serials', ids('serial_id')),
    read('forge_supply_stock', ids('stock_id'))
  ])

  return new Map(
    matches.map(match => [
      match.id,
      match.serial_id && serials.has(match.serial_id)
        ? serials.get(match.serial_id)!
        : match.lot_id && lots.has(match.lot_id)
          ? lots.get(match.lot_id)!
          : match.stock_id && stock.has(match.stock_id)
            ? stock.get(match.stock_id)!
            : match.location_id
    ])
  )
}

/** Current status of the units and assignments a recall found (whether a person still holds them). */
export const heldStatus = async (organizationId: string, matches: RecallMatch[]) => {
  const serialIds = matches.map(match => match.serial_id).filter(Boolean) as string[]
  const assignmentIds = matches.map(match => match.assignment_id).filter(Boolean) as string[]

  const [serials, assignments] = await Promise.all([
    selectInChunks<any>(serialIds, chunk =>
      db().from('forge_supply_serials').select('id, status, asset_number').eq('organization_id', organizationId).in('id', chunk).order('id')
    ),
    selectInChunks<any>(assignmentIds, chunk =>
      db().from('forge_supply_assignments').select('id, status').eq('organization_id', organizationId).in('id', chunk).order('id')
    )
  ])

  const held = new Set<string>()

  for (const row of (serials.data || []) as any[])
    if (row.status === 'issued' || row.status === 'assigned') held.add(row.id)
  for (const row of (assignments.data || []) as any[]) if (row.status === 'assigned') held.add(row.id)

  return {
    held: (match: RecallMatch) => held.has(match.serial_id || match.assignment_id || ''),
    serialLabels: new Map<string, string>(((serials.data || []) as any[]).map(row => [row.id, row.asset_number]))
  }
}
