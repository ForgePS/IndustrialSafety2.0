import { createServiceRoleClient } from '@repo/supabase/server'

import type { ReportDefinition, ReportLoadContext } from '@/lib/forgeReportCatalog'
import {
  addDays as addReportDays,
  resolveReportPeriod,
  type ReportPreset,
  type ReportRecord
} from '@/lib/forgeReportRules'
import { fetchAllRows } from '@/lib/forgeFetchAll'
import { selectInChunks } from '@/lib/forgeInChunks'
import type { Grant } from '@/lib/forgeSupplyAccess'
import {
  companyTimeZone,
  inScope,
  listAssignments,
  listLots,
  listStock,
  loadSupplySettings,
  nameMaps,
  supplyRights,
  viewGrant
} from '@/lib/forgeSupplyAccess'
import { listOrders, listVendors } from '@/lib/forgeSupplyPurchasing'
import { departmentUsage, itemUsage, round2, type UsageMovement } from '@/lib/forgeSupplyReportRules'
import {
  expiryState,
  EXPIRY_STATE_LABELS,
  MOVEMENT_LABELS,
  PO_STATUS_LABELS,
  replacementState,
  STOCK_STATE_LABELS,
  stockState,
  todayIn,
  type MovementKind
} from '@/lib/forgeSupplyRules'

/**
 * Port slice 28d: Safety Supplies in Reporting. 1.0 had five report types (transactions, usage summary, inventory on
 * hand, PPE assignments, expiring lots) and the monthly "issued and transferred by department" email; these bring all of
 * them, plus purchase orders and unit inspections, into the shared catalog, so they filter, group, export and schedule
 * like every other report. Each reads only the locations the person's supplies grants reach, as the module does.
 */

const db = () => createServiceRoleClient() as any

const grantFor = async ({ organizationId, userId, permission, access }: ReportLoadContext): Promise<Grant | null> =>
  viewGrant(await supplyRights(organizationId, userId, access ?? { effective: [permission] }))

const itemCells = (maps: Awaited<ReturnType<typeof nameMaps>>, itemId: string, variantId: string | null) => {
  const item = maps.items.get(itemId)

  return {
    item_number: item?.item_number ?? null,
    item: item?.name ?? null,
    size: variantId ? (maps.variants.get(variantId) ?? null) : null,
    unit: item?.unit_of_measure ?? null
  }
}

/** Movements from a day on (a day early, so the company's time zone can't cut the first day short). */
const loadMovements = async (organizationId: string, grant: Grant, from: string | null) =>
  (
    await fetchAllRows(() => {
      let query = db()
        .from('forge_supply_movements')
        .select(
          'id, kind, item_id, variant_id, supply_location_id, location_id, quantity, on_hand_after, lot_id, personnel_id, department_id, unit_cost, reason, performed_by, created_at'
        )
        .eq('organization_id', organizationId)
        .not('kind', 'in', '(reserve,release)')

      if (from) query = query.gte('created_at', addReportDays(from, -1))

      return inScope(query, grant).order('created_at').order('id')
    }, 'Unable to load stock movements')
  ).map((row: any) => ({
    ...row,
    quantity: Number(row.quantity),
    on_hand_after: Number(row.on_hand_after),
    unit_cost: row.unit_cost === null ? null : Number(row.unit_cost)
  }))

const usageInputs = async (context: ReportLoadContext, fallback: ReportPreset) => {
  const grant = await grantFor(context)

  if (!grant) return null
  const period = resolveReportPeriod(context.params, context.today, fallback)

  const [timeZone, rows, maps] = await Promise.all([
    companyTimeZone(context.organizationId),
    loadMovements(context.organizationId, grant, period.from),
    nameMaps(context.organizationId)
  ])

  const movements: UsageMovement[] = rows.map((row: any) => ({
    ...row,
    day: todayIn(timeZone, new Date(row.created_at))
  }))

  // Aggregated rows carry a day inside the period, so the shared period filter keeps them.
  return { period, movements, maps, day: period.from ?? period.to ?? context.today }
}

const userNames = async (ids: string[]) => {
  const unique = [...new Set(ids.filter(Boolean))]

  if (!unique.length) return new Map<string, string>()
  const { data } = await selectInChunks<any>(unique, chunk => db().from('users').select('user_id, name, email').in('user_id', chunk).order('user_id'))

  return new Map<string, string>(((data || []) as any[]).map(row => [row.user_id, row.name || row.email]))
}

const MOVEMENT_STATUS_KEYS: MovementKind[] = [
  'receive',
  'issue',
  'return',
  'ppe_return',
  'transfer_out',
  'transfer_in',
  'adjust',
  'kit_restock'
]

export const SUPPLY_REPORTS: ReportDefinition[] = [
  {
    key: 'supplies.on_hand',
    name: 'Supplies on hand',
    description:
      'What each supply room holds now: on hand, reserved, available, reorder point and value. Pick "Low" for what needs ordering.',
    module: 'Safety Supplies',
    permission: 'supplies.view',
    columns: [
      { key: 'item_number', label: 'Item no.', type: 'text' },
      { key: 'item', label: 'Item', type: 'text' },
      { key: 'size', label: 'Size', type: 'text' },
      { key: 'room', label: 'Supply room', type: 'text' },
      { key: 'location', label: 'Location', type: 'text' },
      { key: 'on_hand', label: 'On hand', type: 'number' },
      { key: 'reserved', label: 'Reserved', type: 'number' },
      { key: 'available', label: 'Available', type: 'number' },
      { key: 'unit', label: 'Unit', type: 'text' },
      { key: 'reorder_point', label: 'Reorder point', type: 'number' },
      { key: 'stock_state', label: 'Stock', type: 'text' },
      { key: 'average_cost', label: 'Average cost', type: 'number' },
      { key: 'value', label: 'Value', type: 'number' },
      { key: 'last_counted_at', label: 'Last counted', type: 'date' }
    ],
    defaultPreset: 'all',
    statuses: (['out', 'low', 'ok'] as const).map(key => ({ key, label: STOCK_STATE_LABELS[key] })),
    groupable: ['item', 'room', 'location', 'stock_state'],
    load: async context => {
      const grant = await grantFor(context)

      if (!grant) return []

      const [rows, maps] = await Promise.all([
        listStock(context.organizationId, grant),
        nameMaps(context.organizationId)
      ])

      return rows
        .filter(row => row.on_hand !== 0 || row.reserved !== 0 || row.reorder_point !== null)
        .map((row): ReportRecord => {
          const state = stockState(row.available, row.reorder_point)

          return {
            day: null,
            locationId: row.location_id,
            status: state,
            cells: {
              ...itemCells(maps, row.item_id, row.variant_id),
              room: maps.rooms.get(row.supply_location_id) ?? null,
              location: maps.locations.get(row.location_id) ?? null,
              on_hand: row.on_hand,
              reserved: row.reserved,
              available: row.available,
              reorder_point: row.reorder_point,
              stock_state: STOCK_STATE_LABELS[state],
              average_cost: row.average_cost,
              value: row.average_cost === null ? null : round2(row.on_hand * row.average_cost),
              last_counted_at: row.last_counted_at
            }
          }
        })
    }
  },
  {
    key: 'supplies.movements',
    name: 'Supply movements',
    description:
      'Every receipt, issue, return, move, adjustment and kit restock in the period, with who it was for and who did it.',
    module: 'Safety Supplies',
    permission: 'supplies.view',
    columns: [
      { key: 'created_at', label: 'When', type: 'datetime' },
      { key: 'kind', label: 'Movement', type: 'text' },
      { key: 'item_number', label: 'Item no.', type: 'text' },
      { key: 'item', label: 'Item', type: 'text' },
      { key: 'size', label: 'Size', type: 'text' },
      { key: 'room', label: 'Supply room', type: 'text' },
      { key: 'location', label: 'Location', type: 'text' },
      { key: 'quantity', label: 'Quantity', type: 'number' },
      { key: 'on_hand_after', label: 'On hand after', type: 'number' },
      { key: 'person', label: 'Person', type: 'text' },
      { key: 'department', label: 'Department', type: 'text' },
      { key: 'unit_cost', label: 'Unit cost', type: 'number' },
      { key: 'reason', label: 'Reason / note', type: 'text' },
      { key: 'performed_by', label: 'By', type: 'text' }
    ],
    dateLabel: 'When',
    defaultPreset: '30d',
    statuses: MOVEMENT_STATUS_KEYS.map(key => ({ key, label: MOVEMENT_LABELS[key] })),
    groupable: ['kind', 'item', 'room', 'location', 'person', 'department', 'performed_by'],
    load: async context => {
      const grant = await grantFor(context)

      if (!grant) return []
      const period = resolveReportPeriod(context.params, context.today, '30d')

      const [timeZone, rows, maps] = await Promise.all([
        companyTimeZone(context.organizationId),
        loadMovements(context.organizationId, grant, period.from),
        nameMaps(context.organizationId)
      ])

      const users = await userNames(rows.map((row: any) => row.performed_by))

      return rows.map(
        (row: any): ReportRecord => ({
          day: todayIn(timeZone, new Date(row.created_at)),
          locationId: row.location_id,
          status: row.kind,
          cells: {
            created_at: row.created_at,
            kind: MOVEMENT_LABELS[row.kind as MovementKind] ?? row.kind,
            ...itemCells(maps, row.item_id, row.variant_id),
            room: maps.rooms.get(row.supply_location_id) ?? null,
            location: maps.locations.get(row.location_id) ?? null,
            quantity: row.quantity,
            on_hand_after: row.on_hand_after,
            person: row.personnel_id ? (maps.people.get(row.personnel_id) ?? null) : null,
            department: row.department_id ? (maps.departments.get(row.department_id) ?? null) : null,
            unit_cost: row.unit_cost,
            reason: row.reason,
            performed_by: row.performed_by ? (users.get(row.performed_by) ?? null) : null
          }
        })
      )
    }
  },
  {
    key: 'supplies.usage',
    name: 'Supply usage summary',
    description:
      'Per item and location: received, issued, returned, moved, adjusted and restocked into kits in the period, and the net change.',
    module: 'Safety Supplies',
    permission: 'supplies.view',
    columns: [
      { key: 'item_number', label: 'Item no.', type: 'text' },
      { key: 'item', label: 'Item', type: 'text' },
      { key: 'size', label: 'Size', type: 'text' },
      { key: 'location', label: 'Location', type: 'text' },
      { key: 'received', label: 'Received', type: 'number' },
      { key: 'issued', label: 'Issued', type: 'number' },
      { key: 'returned', label: 'Returned', type: 'number' },
      { key: 'moved_in', label: 'Moved in', type: 'number' },
      { key: 'moved_out', label: 'Moved out', type: 'number' },
      { key: 'adjusted', label: 'Adjusted', type: 'number' },
      { key: 'kit_restock', label: 'Into kits', type: 'number' },
      { key: 'net_change', label: 'Net change', type: 'number' },
      { key: 'unit', label: 'Unit', type: 'text' }
    ],
    dateLabel: 'Movements in',
    defaultPreset: '30d',
    groupable: ['item', 'location'],
    load: async context => {
      const inputs = await usageInputs(context, '30d')

      if (!inputs) return []

      return itemUsage(inputs.movements, inputs.period.from, inputs.period.to).map(
        (row): ReportRecord => ({
          day: inputs.day,
          locationId: row.location_id,
          status: null,
          cells: {
            ...itemCells(inputs.maps, row.item_id, row.variant_id),
            location: inputs.maps.locations.get(row.location_id) ?? null,
            received: row.received,
            issued: row.issued,
            returned: row.returned,
            moved_in: row.moved_in,
            moved_out: row.moved_out,
            adjusted: row.adjusted,
            kit_restock: row.kit_restock,
            net_change: row.net_change
          }
        })
      )
    }
  },
  {
    key: 'supplies.department_usage',
    name: 'Supplies by department',
    description:
      'Issued, returned and moved per department, item and location, with the cost of what was issued. 1.0 sent it monthly to safety directors; turn that on in Safety Supplies settings.',
    module: 'Safety Supplies',
    permission: 'supplies.view',
    columns: [
      { key: 'department', label: 'Department', type: 'text' },
      { key: 'item_number', label: 'Item no.', type: 'text' },
      { key: 'item', label: 'Item', type: 'text' },
      { key: 'size', label: 'Size', type: 'text' },
      { key: 'location', label: 'Location', type: 'text' },
      { key: 'issued', label: 'Issued', type: 'number' },
      { key: 'returned', label: 'Returned', type: 'number' },
      { key: 'net', label: 'Used (issued less returned)', type: 'number' },
      { key: 'moved_out', label: 'Moved out', type: 'number' },
      { key: 'moved_in', label: 'Moved in', type: 'number' },
      { key: 'cost', label: 'Cost issued', type: 'number' },
      { key: 'unit', label: 'Unit', type: 'text' }
    ],
    dateLabel: 'Movements in',
    defaultPreset: 'last_month',
    groupable: ['department', 'item', 'location'],
    load: async context => {
      const inputs = await usageInputs(context, 'last_month')

      if (!inputs) return []

      return departmentUsage(inputs.movements, inputs.period.from, inputs.period.to).map(
        (row): ReportRecord => ({
          day: inputs.day,
          locationId: row.location_id,
          status: null,
          cells: {
            department: row.department_id ? (inputs.maps.departments.get(row.department_id) ?? null) : 'No department',
            ...itemCells(inputs.maps, row.item_id, row.variant_id),
            location: inputs.maps.locations.get(row.location_id) ?? null,
            issued: row.issued,
            returned: row.returned,
            net: row.net,
            moved_out: row.moved_out,
            moved_in: row.moved_in,
            cost: row.cost
          }
        })
      )
    }
  },
  {
    key: 'supplies.ppe_assignments',
    name: 'PPE assignments',
    description:
      'PPE issued to people to keep, with replacement and return dates. Pick "Assigned" for what people hold now.',
    module: 'Safety Supplies',
    permission: 'supplies.view',
    columns: [
      { key: 'person', label: 'Person', type: 'text' },
      { key: 'item_number', label: 'Item no.', type: 'text' },
      { key: 'item', label: 'Item', type: 'text' },
      { key: 'size', label: 'Size', type: 'text' },
      { key: 'quantity', label: 'Quantity', type: 'number' },
      { key: 'location', label: 'Location', type: 'text' },
      { key: 'issued_on', label: 'Issued', type: 'date' },
      { key: 'replacement_due_on', label: 'Replace by', type: 'date' },
      { key: 'replacement', label: 'Replacement', type: 'text' },
      { key: 'expected_return_on', label: 'Return by', type: 'date' },
      { key: 'status', label: 'Status', type: 'text' },
      { key: 'returned_at', label: 'Returned', type: 'date' },
      { key: 'return_condition', label: 'Returned condition', type: 'text' }
    ],
    dateLabel: 'Issued',
    defaultPreset: 'all',
    statuses: [
      { key: 'assigned', label: 'Assigned' },
      { key: 'returned', label: 'Returned' }
    ],
    groupable: ['person', 'item', 'location', 'replacement', 'status'],
    load: async context => {
      const grant = await grantFor(context)

      if (!grant) return []

      const [rows, maps, settings] = await Promise.all([
        listAssignments(context.organizationId, grant, { open: false }),
        nameMaps(context.organizationId),
        loadSupplySettings(context.organizationId)
      ])

      return rows.map((row): ReportRecord => {
        const state =
          row.status === 'assigned'
            ? replacementState(row.replacement_due_on, context.today, settings.ppe_replacement_warning_days)
            : null

        return {
          day: row.issued_on,
          locationId: row.location_id,
          status: row.status,
          cells: {
            person: maps.people.get(row.personnel_id) ?? null,
            ...itemCells(maps, row.item_id, row.variant_id),
            quantity: row.quantity,
            location: maps.locations.get(row.location_id) ?? null,
            issued_on: row.issued_on,
            replacement_due_on: row.replacement_due_on,
            replacement: state
              ? { expired: 'Overdue', expiring: 'Due soon', ok: 'In date', none: 'No date' }[state]
              : null,
            expected_return_on: row.expected_return_on,
            status: row.status === 'assigned' ? 'Assigned' : 'Returned',
            returned_at: row.returned_at,
            return_condition: row.return_condition
          }
        }
      })
    }
  },
  {
    key: 'supplies.lots',
    name: 'Supply lots and expiry',
    description:
      'Lots in stock with their expiry against the company\'s warning window. Pick "Expiring soon" or "Expired" for what to pull.',
    module: 'Safety Supplies',
    permission: 'supplies.view',
    columns: [
      { key: 'item_number', label: 'Item no.', type: 'text' },
      { key: 'item', label: 'Item', type: 'text' },
      { key: 'size', label: 'Size', type: 'text' },
      { key: 'lot_number', label: 'Lot', type: 'text' },
      { key: 'manufacturer_lot', label: 'Maker lot', type: 'text' },
      { key: 'room', label: 'Supply room', type: 'text' },
      { key: 'location', label: 'Location', type: 'text' },
      { key: 'quantity', label: 'Quantity', type: 'number' },
      { key: 'unit', label: 'Unit', type: 'text' },
      { key: 'received_on', label: 'Received', type: 'date' },
      { key: 'expires_on', label: 'Expires', type: 'date' },
      { key: 'days_left', label: 'Days left', type: 'number' },
      { key: 'expiry', label: 'Expiry', type: 'text' },
      { key: 'lot_status', label: 'Lot status', type: 'text' }
    ],
    defaultPreset: 'all',
    statuses: (['expired', 'expiring', 'ok', 'none'] as const).map(key => ({ key, label: EXPIRY_STATE_LABELS[key] })),
    groupable: ['item', 'room', 'location', 'expiry'],
    load: async context => {
      const grant = await grantFor(context)

      if (!grant) return []

      const [rows, maps, settings] = await Promise.all([
        listLots(context.organizationId, grant),
        nameMaps(context.organizationId),
        loadSupplySettings(context.organizationId)
      ])

      return rows.map((row): ReportRecord => {
        const state = expiryState(row.expires_on, context.today, settings.expiry_warning_days)

        return {
          day: null,
          locationId: row.location_id,
          status: state,
          cells: {
            ...itemCells(maps, row.item_id, row.variant_id),
            lot_number: row.lot_number,
            manufacturer_lot: row.manufacturer_lot,
            room: maps.rooms.get(row.supply_location_id) ?? null,
            location: maps.locations.get(row.location_id) ?? null,
            quantity: row.quantity,
            received_on: row.received_on,
            expires_on: row.expires_on,
            days_left: row.expires_on
              ? Math.round(
                  (Date.parse(row.expires_on + 'T00:00:00Z') - Date.parse(context.today + 'T00:00:00Z')) / 86_400_000
                )
              : null,
            expiry: EXPIRY_STATE_LABELS[state],
            lot_status: row.status === 'quarantined' ? 'Quarantined' : row.status === 'current' ? 'Current' : row.status
          }
        }
      })
    }
  },
  {
    key: 'supplies.purchase_orders',
    name: 'Supply purchase orders',
    description:
      'Purchase orders written in the period with vendor, ship-to room, status, totals and when they were received.',
    module: 'Safety Supplies',
    permission: 'supplies.view',
    columns: [
      { key: 'po_number', label: 'PO', type: 'text' },
      { key: 'vendor', label: 'Vendor', type: 'text' },
      { key: 'room', label: 'Ship to', type: 'text' },
      { key: 'location', label: 'Location', type: 'text' },
      { key: 'status', label: 'Status', type: 'text' },
      { key: 'created_at', label: 'Written', type: 'date' },
      { key: 'order_date', label: 'Ordered', type: 'date' },
      { key: 'expected_on', label: 'Expected', type: 'date' },
      { key: 'subtotal', label: 'Subtotal', type: 'number' },
      { key: 'total', label: 'Total', type: 'number' },
      { key: 'received_at', label: 'Received', type: 'date' },
      { key: 'vendor_reference', label: 'Vendor reference', type: 'text' }
    ],
    dateLabel: 'Written',
    defaultPreset: '90d',
    statuses: Object.entries(PO_STATUS_LABELS).map(([key, label]) => ({ key, label })),
    groupable: ['vendor', 'room', 'location', 'status'],
    load: async context => {
      const grant = await grantFor(context)

      if (!grant) return []

      const [timeZone, rows, vendors, maps] = await Promise.all([
        companyTimeZone(context.organizationId),
        listOrders(context.organizationId, grant),
        listVendors(context.organizationId),
        nameMaps(context.organizationId)
      ])

      const vendorNames = new Map(vendors.map(vendor => [vendor.id, vendor.name]))

      return rows.map(
        (row): ReportRecord => ({
          day: todayIn(timeZone, new Date(row.created_at)),
          locationId: row.location_id,
          status: row.status,
          cells: {
            po_number: row.po_number,
            vendor: vendorNames.get(row.vendor_id) ?? null,
            room: maps.rooms.get(row.supply_location_id) ?? null,
            location: maps.locations.get(row.location_id) ?? null,
            status: PO_STATUS_LABELS[row.status as keyof typeof PO_STATUS_LABELS] ?? row.status,
            created_at: row.created_at,
            order_date: row.order_date,
            expected_on: row.expected_on,
            subtotal: row.subtotal,
            total: row.total,
            received_at: row.received_at,
            vendor_reference: row.vendor_reference
          }
        })
      )
    }
  },
  {
    key: 'supplies.inspections',
    name: 'Supply unit inspections',
    description:
      'Inspections of serialized units (harnesses, monitors and the like) in the period, with the result and the next one due.',
    module: 'Safety Supplies',
    permission: 'supplies.view',
    columns: [
      { key: 'inspected_on', label: 'Inspected', type: 'date' },
      { key: 'asset_number', label: 'Unit', type: 'text' },
      { key: 'item', label: 'Item', type: 'text' },
      { key: 'location', label: 'Location', type: 'text' },
      { key: 'inspection_type', label: 'Type', type: 'text' },
      { key: 'result', label: 'Result', type: 'text' },
      { key: 'condition', label: 'Condition', type: 'text' },
      { key: 'inspector', label: 'Inspector', type: 'text' },
      { key: 'deficiencies', label: 'Deficiencies', type: 'text' },
      { key: 'next_inspection_on', label: 'Next due', type: 'date' }
    ],
    dateLabel: 'Inspected',
    defaultPreset: '90d',
    statuses: [
      { key: 'pass', label: 'Pass' },
      { key: 'fail', label: 'Fail' }
    ],
    groupable: ['item', 'location', 'result', 'inspector'],
    load: async context => {
      const grant = await grantFor(context)

      if (!grant) return []

      const [rows, maps] = await Promise.all([
        fetchAllRows(
          () =>
            inScope(
              db()
                .from('forge_supply_inspections')
                .select(
                  'id, serial_id, item_id, location_id, inspection_type, inspected_on, inspector_name, result, condition, deficiencies, next_inspection_on, forge_supply_serials(asset_number)'
                )
                .eq('organization_id', context.organizationId),
              grant
            )
              .order('inspected_on')
              .order('id'),
          'Unable to load inspections'
        ),
        nameMaps(context.organizationId)
      ])

      return (rows as any[]).map(
        (row): ReportRecord => ({
          day: row.inspected_on,
          locationId: row.location_id,
          status: row.result,
          cells: {
            inspected_on: row.inspected_on,
            asset_number: row.forge_supply_serials?.asset_number ?? null,
            item: maps.items.get(row.item_id)?.name ?? null,
            location: row.location_id ? (maps.locations.get(row.location_id) ?? null) : null,
            inspection_type: String(row.inspection_type).replace(/_/g, ' '),
            result: row.result === 'pass' ? 'Pass' : 'Fail',
            condition: row.condition,
            inspector: row.inspector_name,
            deficiencies: row.deficiencies,
            next_inspection_on: row.next_inspection_on
          }
        })
      )
    }
  }
]
