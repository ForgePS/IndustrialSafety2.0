import { createServiceRoleClient } from '@repo/supabase/server'

import type { EffectivePermission } from '@/lib/forgeEffectiveAccess'
import { fetchAllRows } from '@/lib/forgeFetchAll'
import { byColumns, selectAllPages, selectInChunks } from '@/lib/forgeInChunks'
import { getTenantScopeAssignments } from '@/lib/forgeScope'
import type { SupplySettings } from '@/lib/forgeSupplyRules'
import { normalizeSupplySettings } from '@/lib/forgeSupplyRules'

/**
 * Port slice 28: server-side access to Safety Supplies. Everything goes through the service role with the checks made
 * here. Supply rooms belong to a company location, and stock, lots, units, issues and assignments carry it, so every
 * right is checked against a location. The catalog (items, sizes, categories) is company-wide: anyone with a supplies
 * permission sees it, and company-wide managers change it. Every write goes through the database workflow functions
 * (rpc forge_supply_*).
 */

const db = () => createServiceRoleClient() as any

type Access = { effective: EffectivePermission[] }

export type Grant = { locations: string[] | null }

export const SUPPLY_KEYS = {
  view: 'supplies.view',
  issue: 'supplies.issue',
  stock: 'supplies.stock',
  manage: 'supplies.manage',
  purchase: 'supplies.purchase',
  inspect: 'supplies.inspect'
} as const

type RightName = keyof typeof SUPPLY_KEYS

const grantOf = (access: Access, key: string) =>
  access.effective.find(item => item.permissionKey === key && item.allowed) || null

/** What the person can do in Safety Supplies, with the locations behind each grant (null = everywhere). */
export const supplyRights = async (organizationId: string, userId: string, access: Access) => {
  let assigned: string[] | undefined

  const locationsFor = async (grant: EffectivePermission | null): Promise<Grant | null> => {
    if (!grant) return null
    if (grant.scope === 'organization') return { locations: null }
    if (!assigned)
      assigned = ((await getTenantScopeAssignments({ organizationId, userId })).locationIds || []) as string[]

    return { locations: assigned }
  }

  const entries = await Promise.all(
    Object.entries(SUPPLY_KEYS).map(async ([name, key]) => [name, await locationsFor(grantOf(access, key))] as const)
  )

  return { userId, organizationId, ...(Object.fromEntries(entries) as Record<RightName, Grant | null>) }
}

export type SupplyRights = Awaited<ReturnType<typeof supplyRights>>

/** Whether a grant reaches a location. A null location is reached only by a company-wide grant. */
export const covers = (grant: Grant | null, locationId: string | null | undefined) =>
  Boolean(grant) &&
  (grant!.locations === null || (Boolean(locationId) && grant!.locations!.includes(locationId as string)))

export const companyWide = (grant: Grant | null) => Boolean(grant) && grant!.locations === null

/** The flags for one location (view is implied by any of the others). */
export const rightsAt = (rights: SupplyRights, locationId: string | null | undefined) => {
  const flags = Object.fromEntries(
    (Object.keys(SUPPLY_KEYS) as RightName[]).map(name => [name, covers(rights[name], locationId)])
  ) as Record<RightName, boolean>

  return { ...flags, view: (Object.keys(SUPPLY_KEYS) as RightName[]).some(name => flags[name]) }
}

/** The widest of the person's grants, for listing. */
export const viewGrant = (rights: SupplyRights): Grant | null => {
  const grants = (Object.keys(SUPPLY_KEYS) as RightName[]).map(name => rights[name]).filter(Boolean) as Grant[]

  if (!grants.length) return null
  if (grants.some(grant => grant.locations === null)) return { locations: null }

  return { locations: [...new Set(grants.flatMap(grant => grant.locations || []))] }
}

const NO_ROWS = '00000000-0000-0000-0000-000000000000'

/** Apply a grant's location list to a query on a column holding a location id. */
export const inScope = (query: any, grant: Grant, column = 'location_id') =>
  grant.locations === null ? query : query.in(column, grant.locations.length ? grant.locations : [NO_ROWS])

export const supplyRpc = async <T = unknown>(
  name: string,
  params: Record<string, unknown>
): Promise<{ data?: T; error?: string }> => {
  const { data, error } = await db().rpc(name, params)

  if (error) return { error: error.message || 'Something went wrong.' }

  return { data: data as T }
}

// ---------------------------------------------------------------------------
// Company lookups
// ---------------------------------------------------------------------------

export const companyTimeZone = async (organizationId: string) => {
  const { data } = await db().from('organizations').select('timezone').eq('id', organizationId).maybeSingle()

  return (data?.timezone as string) || 'America/Chicago'
}

export const loadSupplySettings = async (organizationId: string): Promise<SupplySettings> => {
  const { data } = await db()
    .from('forge_supply_settings')
    .select(
      'allow_negative_stock, require_signature, allow_training_override, expiry_warning_days, require_count_approval, blind_counts, require_po_approval, enable_purchase_requests, inspection_warning_days, reminders_enabled, ppe_replacement_warning_days, monthly_department_report'
    )
    .eq('organization_id', organizationId)
    .maybeSingle()

  return normalizeSupplySettings(data)
}

export const companyLocations = async (organizationId: string) => {
  const { data } = await db()
    .from('locations')
    .select('id, name')
    .eq('organization_id', organizationId)
    .eq('is_active', true)
    .order('name')

  return (data || []) as { id: string; name: string }[]
}

export type PersonChoice = {
  id: string
  name: string
  employee_number: string | null
  department_id: string | null
  location_id: string | null
}

/** Active personnel, for the issue form and the custodian of a supply room. */
export const personnelChoices = async (organizationId: string): Promise<PersonChoice[]> => {
  const rows = await fetchAllRows(
    () =>
      db()
        .from('forge_personnel')
        .select('id, first_name, last_name, employee_number, department_id, location_id')
        .eq('organization_id', organizationId)
        .eq('employment_status', 'active')
        .is('archived_at', null)
        .order('last_name')
        .order('id'),
    'Unable to load personnel'
  )

  return rows.map((row: any) => ({
    id: row.id,
    name: [row.first_name, row.last_name].filter(Boolean).join(' ') || 'Unnamed',
    employee_number: row.employee_number || null,
    department_id: row.department_id || null,
    location_id: row.location_id || null
  }))
}

export const departmentChoices = async (organizationId: string) => {
  const { data } = await db()
    .from('forge_departments')
    .select('id, name')
    .eq('organization_id', organizationId)
    .eq('is_active', true)
    .order('name')

  return (data || []) as { id: string; name: string }[]
}

export const courseChoices = async (organizationId: string) => {
  const { data } = await db()
    .from('forge_training_courses')
    .select('id, title, is_active')
    .eq('organization_id', organizationId)
    .order('title')

  return (data || []) as { id: string; title: string; is_active: boolean }[]
}

// ---------------------------------------------------------------------------
// Catalog
// ---------------------------------------------------------------------------

export type Category = { id: string; code: string; name: string; is_system: boolean; sort_order: number }

export const listCategories = async (organizationId: string): Promise<Category[]> => {
  await supplyRpc('forge_supply_ensure_categories', { p_organization_id: organizationId })

  const { data } = await db()
    .from('forge_supply_categories')
    .select('id, code, name, is_system, sort_order')
    .eq('organization_id', organizationId)
    .is('archived_at', null)
    .order('sort_order')
    .order('name')

  return (data || []) as Category[]
}

const ITEM_COLUMNS =
  'id, item_number, name, description, category_id, inventory_type, lot_tracking, expiration_tracking, serial_tracking, assign_to_employee, unit_of_measure, package_quantity, sku, barcode, upc, manufacturer, model, ppe_category, standards, min_quantity, max_quantity, reorder_point, reorder_quantity, lead_time_days, standard_cost, last_cost, average_cost, replace_after_days, inspection_interval_days, required_course_ids, allow_requests, max_per_request, primary_supply_location_id, notes, archived_at, created_at, updated_at'

export type SupplyItem = {
  id: string
  item_number: string
  name: string
  description: string | null
  category_id: string | null
  inventory_type: string
  lot_tracking: boolean
  expiration_tracking: boolean
  serial_tracking: boolean
  assign_to_employee: boolean
  unit_of_measure: string
  package_quantity: number | null
  sku: string | null
  barcode: string | null
  upc: string | null
  manufacturer: string | null
  model: string | null
  ppe_category: string | null
  standards: string | null
  min_quantity: number | null
  max_quantity: number | null
  reorder_point: number | null
  reorder_quantity: number | null
  lead_time_days: number | null
  standard_cost: number | null
  last_cost: number | null
  average_cost: number | null
  replace_after_days: number | null
  inspection_interval_days: number | null
  required_course_ids: string[]
  allow_requests: boolean
  max_per_request: number | null
  primary_supply_location_id: string | null
  notes: string | null
  archived_at: string | null
  created_at: string
  updated_at: string
}

const NUMERIC_ITEM = [
  'package_quantity',
  'min_quantity',
  'max_quantity',
  'reorder_point',
  'reorder_quantity',
  'standard_cost',
  'last_cost',
  'average_cost',
  'max_per_request'
] as const

const toItem = (row: any): SupplyItem => {
  const item = { ...row, required_course_ids: row.required_course_ids || [] }

  for (const key of NUMERIC_ITEM) item[key] = row[key] === null || row[key] === undefined ? null : Number(row[key])

  return item as SupplyItem
}

export const listItems = async (
  organizationId: string,
  { q, categoryId, archived = false }: { q?: string | null; categoryId?: string | null; archived?: boolean } = {}
) => {
  const rows = await fetchAllRows(() => {
    let query = db().from('forge_supply_items').select(ITEM_COLUMNS).eq('organization_id', organizationId)

    query = archived ? query.not('archived_at', 'is', null) : query.is('archived_at', null)
    if (categoryId) query = query.eq('category_id', categoryId)

    if (q) {
      const term = q.replace(/[%,()]/g, ' ').trim()

      if (term)
        query = query.or(
          `name.ilike.%${term}%,item_number.ilike.%${term}%,sku.ilike.%${term}%,barcode.eq.${term},manufacturer.ilike.%${term}%`
        )
    }

    return query.order('name').order('id')
  }, 'Unable to load supply items')

  return rows.map(toItem)
}

export const loadItem = async (organizationId: string, itemId: string) => {
  const { data } = await db()
    .from('forge_supply_items')
    .select(ITEM_COLUMNS)
    .eq('organization_id', organizationId)
    .eq('id', itemId)
    .maybeSingle()

  return data ? toItem(data) : null
}

export type Variant = {
  id: string
  item_id: string
  code: string
  name: string
  sku: string | null
  barcode: string | null
  sort_order: number
}

export const listVariants = async (organizationId: string, itemIds?: string[]) => {
  const query = () =>
    db()
      .from('forge_supply_variants')
      .select('id, item_id, code, name, sku, barcode, sort_order')
      .eq('organization_id', organizationId)
      .is('archived_at', null)

  const { data } = itemIds
    ? await selectInChunks<Variant>(
        itemIds,
        chunk => query().in('item_id', chunk).order('sort_order').order('name').order('id'),
        byColumns('sort_order', 'name', 'id')
      )
    : await selectAllPages<Variant>((from, to) => query().order('sort_order').order('name').order('id').range(from, to))

  return (data || []) as Variant[]
}

// ---------------------------------------------------------------------------
// Supply rooms
// ---------------------------------------------------------------------------

export type Room = {
  id: string
  location_id: string
  parent_id: string | null
  code: string
  name: string
  kind: string
  custodian_personnel_id: string | null
  notes: string | null
  archived_at: string | null
}

export const listRooms = async (
  organizationId: string,
  grant: Grant | null,
  { archived = false }: { archived?: boolean } = {}
) => {
  if (!grant) return [] as Room[]
  let query = db()
    .from('forge_supply_locations')
    .select('id, location_id, parent_id, code, name, kind, custodian_personnel_id, notes, archived_at')
    .eq('organization_id', organizationId)

  query = archived ? query.not('archived_at', 'is', null) : query.is('archived_at', null)
  const { data } = await inScope(query, grant).order('name')

  return (data || []) as Room[]
}

export const loadRoom = async (organizationId: string, roomId: string) => {
  const { data } = await db()
    .from('forge_supply_locations')
    .select('id, location_id, parent_id, code, name, kind, custodian_personnel_id, notes, archived_at')
    .eq('organization_id', organizationId)
    .eq('id', roomId)
    .maybeSingle()

  return (data || null) as Room | null
}

// ---------------------------------------------------------------------------
// Stock, lots, units
// ---------------------------------------------------------------------------

export type StockRow = {
  id: string
  item_id: string
  variant_id: string | null
  supply_location_id: string
  location_id: string
  on_hand: number
  reserved: number
  available: number
  min_quantity: number | null
  max_quantity: number | null
  reorder_point: number | null
  average_cost: number | null
  last_counted_at: string | null
  last_movement_at: string | null
}

const toStock = (row: any): StockRow => ({
  ...row,
  on_hand: Number(row.on_hand),
  reserved: Number(row.reserved),
  available: Number(row.available),
  min_quantity: row.min_quantity === null ? null : Number(row.min_quantity),
  max_quantity: row.max_quantity === null ? null : Number(row.max_quantity),
  reorder_point: row.reorder_point === null ? null : Number(row.reorder_point),
  average_cost: row.average_cost === null ? null : Number(row.average_cost)
})

export const listStock = async (
  organizationId: string,
  grant: Grant | null,
  { itemId, roomId }: { itemId?: string | null; roomId?: string | null } = {}
) => {
  if (!grant) return [] as StockRow[]

  const rows = await fetchAllRows(() => {
    let query = db()
      .from('forge_supply_stock')
      .select(
        'id, item_id, variant_id, supply_location_id, location_id, on_hand, reserved, available, min_quantity, max_quantity, reorder_point, average_cost, last_counted_at, last_movement_at'
      )
      .eq('organization_id', organizationId)

    if (itemId) query = query.eq('item_id', itemId)
    if (roomId) query = query.eq('supply_location_id', roomId)

    return inScope(query, grant).order('id')
  }, 'Unable to load stock')

  return rows.map(toStock)
}

export type Lot = {
  id: string
  item_id: string
  variant_id: string | null
  supply_location_id: string
  location_id: string
  lot_number: string
  manufacturer_lot: string | null
  quantity: number
  expires_on: string | null
  received_on: string | null
  status: string
  quarantine_reason: string | null
}

export const listLots = async (
  organizationId: string,
  grant: Grant | null,
  { itemId, roomId, withStock = true }: { itemId?: string | null; roomId?: string | null; withStock?: boolean } = {}
) => {
  if (!grant) return [] as Lot[]

  const rows = await fetchAllRows(() => {
    let query = db()
      .from('forge_supply_lots')
      .select(
        'id, item_id, variant_id, supply_location_id, location_id, lot_number, manufacturer_lot, quantity, expires_on, received_on, status, quarantine_reason'
      )
      .eq('organization_id', organizationId)

    if (itemId) query = query.eq('item_id', itemId)
    if (roomId) query = query.eq('supply_location_id', roomId)
    if (withStock) query = query.gt('quantity', 0)

    return inScope(query, grant).order('expires_on', { nullsFirst: false }).order('id')
  }, 'Unable to load lots')

  return rows.map((row: any) => ({ ...row, quantity: Number(row.quantity) })) as Lot[]
}

export type Unit = {
  id: string
  item_id: string
  variant_id: string | null
  asset_number: string
  manufacturer_serial: string | null
  supply_location_id: string | null
  location_id: string | null
  status: string
  condition: string
  assigned_personnel_id: string | null
  received_on: string | null
  last_inspected_on: string | null
  next_inspection_on: string | null
  status_note: string | null
}

/** Serialized units the grant reaches: those at its locations (a unit with a person keeps the location it was issued at). */
export const listUnits = async (
  organizationId: string,
  grant: Grant | null,
  { itemId, roomId, statuses }: { itemId?: string | null; roomId?: string | null; statuses?: string[] } = {}
) => {
  if (!grant) return [] as Unit[]

  const rows = await fetchAllRows(() => {
    let query = db()
      .from('forge_supply_serials')
      .select(
        'id, item_id, variant_id, asset_number, manufacturer_serial, supply_location_id, location_id, status, condition, assigned_personnel_id, received_on, last_inspected_on, next_inspection_on, status_note'
      )
      .eq('organization_id', organizationId)

    if (itemId) query = query.eq('item_id', itemId)
    if (roomId) query = query.eq('supply_location_id', roomId)
    if (statuses) query = query.in('status', statuses)

    return inScope(query, grant).order('asset_number').order('id')
  }, 'Unable to load units')

  return rows as Unit[]
}

export const loadUnit = async (organizationId: string, unitId: string) => {
  const { data } = await db()
    .from('forge_supply_serials')
    .select(
      'id, item_id, variant_id, asset_number, manufacturer_serial, supply_location_id, location_id, status, condition, assigned_personnel_id, received_on, last_inspected_on, next_inspection_on, status_note'
    )
    .eq('organization_id', organizationId)
    .eq('id', unitId)
    .maybeSingle()

  return (data || null) as Unit | null
}

export const loadLot = async (organizationId: string, lotId: string) => {
  const { data } = await db()
    .from('forge_supply_lots')
    .select(
      'id, item_id, variant_id, supply_location_id, location_id, lot_number, manufacturer_lot, quantity, expires_on, received_on, status, quarantine_reason'
    )
    .eq('organization_id', organizationId)
    .eq('id', lotId)
    .maybeSingle()

  return data ? ({ ...data, quantity: Number(data.quantity) } as Lot) : null
}

export type LowStockRow = {
  stock_id: string
  item_id: string
  item_number: string
  item_name: string
  variant_id: string | null
  variant_name: string | null
  supply_location_id: string
  supply_location_name: string
  location_id: string
  on_hand: number
  reserved: number
  available: number
  reorder_point: number
  max_quantity: number | null
  suggested: number
  unit_of_measure: string
}

export const lowStock = async (organizationId: string, grant: Grant | null) => {
  if (!grant) return [] as LowStockRow[]

  const result = await supplyRpc<any[]>('forge_supply_low_stock', {
    p_organization_id: organizationId,
    p_location_ids: grant.locations
  })

  return (result.data || []).map(row => ({
    ...row,
    on_hand: Number(row.on_hand),
    reserved: Number(row.reserved),
    available: Number(row.available),
    reorder_point: Number(row.reorder_point),
    max_quantity: row.max_quantity === null ? null : Number(row.max_quantity),
    suggested: Number(row.suggested)
  })) as LowStockRow[]
}

// ---------------------------------------------------------------------------
// Issues, assignments, movements
// ---------------------------------------------------------------------------

export type Movement = {
  id: string
  kind: string
  item_id: string
  variant_id: string | null
  supply_location_id: string
  location_id: string
  quantity: number
  reserved_change: number
  on_hand_before: number
  on_hand_after: number
  lot_id: string | null
  serial_id: string | null
  issue_id: string | null
  transfer_id: string | null
  assignment_id: string | null
  personnel_id: string | null
  department_id: string | null
  unit_cost: number | null
  reason: string | null
  performed_by: string | null
  created_at: string
}

const MOVEMENT_COLUMNS =
  'id, kind, item_id, variant_id, supply_location_id, location_id, quantity, reserved_change, on_hand_before, on_hand_after, lot_id, serial_id, issue_id, transfer_id, assignment_id, personnel_id, department_id, unit_cost, reason, performed_by, created_at'

const toMovement = (row: any): Movement => ({
  ...row,
  quantity: Number(row.quantity),
  reserved_change: Number(row.reserved_change),
  on_hand_before: Number(row.on_hand_before),
  on_hand_after: Number(row.on_hand_after),
  unit_cost: row.unit_cost === null ? null : Number(row.unit_cost)
})

export type MovementFilter = {
  itemId?: string | null
  roomId?: string | null
  personnelId?: string | null
  kind?: string | null
  from?: string | null
  to?: string | null
  issueId?: string | null
  transferId?: string | null
}

export const listMovements = async (
  organizationId: string,
  grant: Grant | null,
  filter: MovementFilter = {},
  limit = 500
) => {
  if (!grant) return [] as Movement[]
  let query = db()
    .from('forge_supply_movements')
    .select(MOVEMENT_COLUMNS)
    .eq('organization_id', organizationId)
    .neq('kind', 'reserve')
    .neq('kind', 'release')

  if (filter.itemId) query = query.eq('item_id', filter.itemId)
  if (filter.roomId) query = query.eq('supply_location_id', filter.roomId)
  if (filter.personnelId) query = query.eq('personnel_id', filter.personnelId)
  if (filter.kind) query = query.eq('kind', filter.kind)
  if (filter.issueId) query = query.eq('issue_id', filter.issueId)
  if (filter.transferId) query = query.eq('transfer_id', filter.transferId)
  if (filter.from) query = query.gte('created_at', filter.from)
  if (filter.to) query = query.lt('created_at', filter.to)
  const { data } = await inScope(query, grant).order('created_at', { ascending: false }).order('id').limit(limit)

  return ((data || []) as any[]).map(toMovement)
}

export type Issue = {
  id: string
  issue_number: string
  supply_location_id: string
  location_id: string
  personnel_id: string | null
  department_id: string | null
  recipient_name: string
  signature_data_url: string | null
  signed_at: string | null
  training_override_reason: string | null
  note: string | null
  issued_by: string | null
  issued_at: string
}

export const loadIssue = async (organizationId: string, issueId: string) => {
  const { data } = await db()
    .from('forge_supply_issues')
    .select(
      'id, issue_number, supply_location_id, location_id, personnel_id, department_id, recipient_name, signature_data_url, signed_at, training_override_reason, note, issued_by, issued_at'
    )
    .eq('organization_id', organizationId)
    .eq('id', issueId)
    .maybeSingle()

  return (data || null) as Issue | null
}

export const listIssues = async (
  organizationId: string,
  grant: Grant | null,
  { personnelId, limit = 200 }: { personnelId?: string | null; limit?: number } = {}
) => {
  if (!grant) return [] as Omit<Issue, 'signature_data_url'>[]
  let query = db()
    .from('forge_supply_issues')
    .select(
      'id, issue_number, supply_location_id, location_id, personnel_id, department_id, recipient_name, signed_at, training_override_reason, note, issued_by, issued_at'
    )
    .eq('organization_id', organizationId)

  if (personnelId) query = query.eq('personnel_id', personnelId)
  const { data } = await inScope(query, grant).order('issued_at', { ascending: false }).limit(limit)

  return (data || []) as Omit<Issue, 'signature_data_url'>[]
}

export type Assignment = {
  id: string
  personnel_id: string
  item_id: string
  variant_id: string | null
  serial_id: string | null
  lot_id: string | null
  issue_id: string | null
  location_id: string
  quantity: number
  issued_on: string
  replacement_due_on: string | null
  expected_return_on: string | null
  status: string
  returned_at: string | null
  return_condition: string | null
  return_disposition: string | null
  return_note: string | null
}

const ASSIGNMENT_COLUMNS =
  'id, personnel_id, item_id, variant_id, serial_id, lot_id, issue_id, location_id, quantity, issued_on, replacement_due_on, expected_return_on, status, returned_at, return_condition, return_disposition, return_note'

export const listAssignments = async (
  organizationId: string,
  grant: Grant | null,
  { personnelId, open = true, itemId }: { personnelId?: string | null; open?: boolean; itemId?: string | null } = {}
) => {
  if (!grant) return [] as Assignment[]

  const rows = await fetchAllRows(() => {
    let query = db().from('forge_supply_assignments').select(ASSIGNMENT_COLUMNS).eq('organization_id', organizationId)

    if (open) query = query.eq('status', 'assigned')
    if (personnelId) query = query.eq('personnel_id', personnelId)
    if (itemId) query = query.eq('item_id', itemId)

    return inScope(query, grant).order('issued_on', { ascending: false }).order('id')
  }, 'Unable to load assignments')

  return rows.map((row: any) => ({ ...row, quantity: Number(row.quantity) })) as Assignment[]
}

export const loadAssignment = async (organizationId: string, assignmentId: string) => {
  const { data } = await db()
    .from('forge_supply_assignments')
    .select(ASSIGNMENT_COLUMNS)
    .eq('organization_id', organizationId)
    .eq('id', assignmentId)
    .maybeSingle()

  return data ? ({ ...data, quantity: Number(data.quantity) } as Assignment) : null
}

/** Names for ids on a page: items, sizes, rooms, locations, people, departments, users. */
export const nameMaps = async (organizationId: string) => {
  const [items, variants, rooms, locations, people, departments] = await Promise.all([
    fetchAllRows(
      () =>
        db()
          .from('forge_supply_items')
          .select('id, name, item_number, unit_of_measure')
          .eq('organization_id', organizationId)
          .order('id'),
      'Unable to load items'
    ),
    fetchAllRows(
      () => db().from('forge_supply_variants').select('id, name').eq('organization_id', organizationId).order('id'),
      'Unable to load sizes'
    ),
    db().from('forge_supply_locations').select('id, name').eq('organization_id', organizationId),
    db().from('locations').select('id, name').eq('organization_id', organizationId),
    fetchAllRows(
      () =>
        db()
          .from('forge_personnel')
          .select('id, first_name, last_name, employee_number')
          .eq('organization_id', organizationId)
          .order('id'),
      'Unable to load personnel'
    ),
    db().from('forge_departments').select('id, name').eq('organization_id', organizationId)
  ])

  return {
    items: new Map<string, { name: string; item_number: string; unit_of_measure: string }>(
      (items as any[]).map(row => [row.id, row])
    ),
    variants: new Map<string, string>((variants as any[]).map(row => [row.id, row.name])),
    rooms: new Map<string, string>(((rooms.data || []) as any[]).map(row => [row.id, row.name])),
    locations: new Map<string, string>(((locations.data || []) as any[]).map(row => [row.id, row.name])),
    people: new Map<string, string>(
      (people as any[]).map(row => [
        row.id,
        [row.first_name, row.last_name].filter(Boolean).join(' ') +
          (row.employee_number ? ` (${row.employee_number})` : '')
      ])
    ),
    departments: new Map<string, string>(((departments.data || []) as any[]).map(row => [row.id, row.name]))
  }
}

export type NameMaps = Awaited<ReturnType<typeof nameMaps>>

export const userNames = async (userIds: string[]) => {
  const ids = [...new Set(userIds.filter(Boolean))]

  if (!ids.length) return new Map<string, string>()
  const { data } = await selectInChunks<any>(ids, chunk => db().from('users').select('user_id, name, email').in('user_id', chunk).order('user_id'))

  return new Map<string, string>(((data || []) as any[]).map(row => [row.user_id, row.name || row.email || 'Someone']))
}

/** Training courses a person still needs before each item can be issued to them. */
export const trainingMissing = async (organizationId: string, personnelId: string, itemIds: string[]) => {
  const out = new Map<string, string[]>()

  await Promise.all(
    [...new Set(itemIds)].map(async itemId => {
      const result = await supplyRpc<string[]>('forge_supply_training_missing', {
        p_organization_id: organizationId,
        p_personnel_id: personnelId,
        p_item_id: itemId
      })

      if (result.data?.length) out.set(itemId, result.data)
    })
  )

  return out
}

export const supplyActivity = async (organizationId: string, kind: string, subjectId: string, limit = 50) => {
  const { data } = await db()
    .from('forge_supply_activity')
    .select('id, action, message, actor_user_id, created_at')
    .eq('organization_id', organizationId)
    .eq('subject_kind', kind)
    .eq('subject_id', subjectId)
    .order('created_at', { ascending: false })
    .limit(limit)

  return (data || []) as {
    id: string
    action: string
    message: string
    actor_user_id: string | null
    created_at: string
  }[]
}

/** Asset numbers of units and lot numbers of lots, for issue and movement lines. */
export const unitAndLotLabels = async (organizationId: string, unitIds: string[], lotIds: string[]) => {
  const units = [...new Set(unitIds.filter(Boolean))]
  const lots = [...new Set(lotIds.filter(Boolean))]

  const [unitRows, lotRows] = await Promise.all([
    selectInChunks<any>(units, chunk =>
      db()
        .from('forge_supply_serials')
        .select('id, asset_number, manufacturer_serial')
        .eq('organization_id', organizationId)
        .in('id', chunk)
        .order('id')
    ),
    selectInChunks<any>(lots, chunk =>
      db().from('forge_supply_lots').select('id, lot_number, expires_on').eq('organization_id', organizationId).in('id', chunk).order('id')
    )
  ])

  return {
    units: new Map<string, string>(
      ((unitRows.data || []) as any[]).map(row => [
        row.id,
        row.asset_number + (row.manufacturer_serial ? ` (${row.manufacturer_serial})` : '')
      ])
    ),
    lots: new Map<string, string>(((lotRows.data || []) as any[]).map(row => [row.id, 'Lot ' + row.lot_number]))
  }
}

/** Item and size names for a handful of ids (the personnel card), without loading the whole catalog. */
export const itemLabels = async (organizationId: string, itemIds: string[], variantIds: string[]) => {
  const items = [...new Set(itemIds.filter(Boolean))]
  const variants = [...new Set(variantIds.filter(Boolean))]

  const [itemRows, variantRows] = await Promise.all([
    selectInChunks<any>(items, chunk =>
      db().from('forge_supply_items').select('id, name').eq('organization_id', organizationId).in('id', chunk).order('id')
    ),
    selectInChunks<any>(variants, chunk =>
      db().from('forge_supply_variants').select('id, name').eq('organization_id', organizationId).in('id', chunk).order('id')
    )
  ])

  return {
    items: new Map<string, string>(((itemRows.data || []) as any[]).map(row => [row.id, row.name])),
    variants: new Map<string, string>(((variantRows.data || []) as any[]).map(row => [row.id, row.name]))
  }
}
