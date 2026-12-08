import type { Grant, NameMaps } from '@/lib/forgeSupplyAccess'
import { listItems, listRooms, listVariants } from '@/lib/forgeSupplyAccess'

/** Port slice 28c: choices for the purchasing, count, kit and recall forms (server only). */

export type ItemChoice = {
  id: string
  name: string
  item_number: string
  unit_of_measure: string
  serialized: boolean
  lot_tracking: boolean
  expiration_tracking: boolean
  cost: number | null
  variants: { id: string; name: string }[]
}

export const itemChoices = async (organizationId: string): Promise<ItemChoice[]> => {
  const [items, variants] = await Promise.all([listItems(organizationId), listVariants(organizationId)])

  return items.map(item => ({
    id: item.id,
    name: item.name,
    item_number: item.item_number,
    unit_of_measure: item.unit_of_measure,
    serialized: item.serial_tracking,
    lot_tracking: item.lot_tracking,
    expiration_tracking: item.expiration_tracking,
    cost: item.last_cost ?? item.standard_cost,
    variants: variants
      .filter(variant => variant.item_id === item.id)
      .map(variant => ({ id: variant.id, name: variant.name }))
  }))
}

export type RoomChoice = { id: string; name: string; location_name: string | null }

/** Supply rooms a grant reaches, with their location for the label. */
export const roomChoices = async (
  organizationId: string,
  grant: Grant | null,
  names: NameMaps
): Promise<RoomChoice[]> =>
  (await listRooms(organizationId, grant)).map(room => ({
    id: room.id,
    name: room.name,
    location_name: names.locations.get(room.location_id) || null
  }))

/** An item and size for a line: "Gloves (Large)". */
export const itemLabel = (
  names: NameMaps,
  itemId: string | null,
  variantId: string | null,
  description?: string | null
) =>
  itemId
    ? (names.items.get(itemId)?.name || 'Item') + (variantId ? ` (${names.variants.get(variantId) || 'size'})` : '')
    : description || ''
