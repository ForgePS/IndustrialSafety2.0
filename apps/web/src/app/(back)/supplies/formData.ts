import type { Grant, SupplyRights } from '@/lib/forgeSupplyAccess'
import {
  companyTimeZone,
  listItems,
  listLots,
  listRooms,
  listStock,
  listUnits,
  listVariants
} from '@/lib/forgeSupplyAccess'
import { todayIn } from '@/lib/forgeSupplyRules'

import type { CatalogItem } from '@/components/supplies/StockForms'

/**
 * Port slice 28: what the stock forms need: the catalog with sizes, the supply rooms the person may use for this kind
 * of work, and the stock, in-date lots and units in those rooms.
 */
export const stockFormData = async (organizationId: string, rights: SupplyRights, right: 'issue' | 'stock') => {
  const grant = rights[right] as Grant | null

  const [timeZone, items, variants, rooms, stock, lots, units] = await Promise.all([
    companyTimeZone(organizationId),
    listItems(organizationId),
    listVariants(organizationId),
    listRooms(organizationId, grant),
    listStock(organizationId, grant),
    listLots(organizationId, grant),
    listUnits(organizationId, grant, { statuses: ['available', 'issued'] })
  ])

  const catalog: CatalogItem[] = items.map(item => ({
    id: item.id,
    name: item.name,
    item_number: item.item_number,
    unit_of_measure: item.unit_of_measure,
    serial_tracking: item.serial_tracking,
    lot_tracking: item.lot_tracking,
    expiration_tracking: item.expiration_tracking,
    assign_to_employee: item.assign_to_employee,
    has_training: item.required_course_ids.length > 0,
    variants: variants
      .filter(variant => variant.item_id === item.id)
      .map(variant => ({ id: variant.id, name: variant.name }))
  }))

  return {
    items: catalog,
    rooms: rooms.map(room => ({ id: room.id, name: room.name, location_id: room.location_id })),
    stock: stock.map(row => ({
      item_id: row.item_id,
      variant_id: row.variant_id,
      supply_location_id: row.supply_location_id,
      on_hand: row.on_hand,
      available: row.available
    })),
    lots: lots.map(lot => ({
      id: lot.id,
      item_id: lot.item_id,
      variant_id: lot.variant_id,
      supply_location_id: lot.supply_location_id,
      lot_number: lot.lot_number,
      quantity: lot.quantity,
      expires_on: lot.expires_on,
      received_on: lot.received_on,
      status: lot.status
    })),
    units: units.map(unit => ({
      id: unit.id,
      item_id: unit.item_id,
      variant_id: unit.variant_id,
      supply_location_id: unit.supply_location_id,
      asset_number: unit.asset_number,
      manufacturer_serial: unit.manufacturer_serial,
      status: unit.status,
      assigned_personnel_id: unit.assigned_personnel_id
    })),
    today: todayIn(timeZone)
  }
}
