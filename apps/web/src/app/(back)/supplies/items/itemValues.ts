import type { ItemFormValues } from '@/components/supplies/ItemForm'
import type { SupplyItem } from '@/lib/forgeSupplyAccess'

const s = (value: unknown) => (value === null || value === undefined ? '' : String(value))

/** Port slice 28: an item as the item form holds it (numbers as text). */
export const itemFormValues = (item: SupplyItem | null): ItemFormValues => ({
  item_number: s(item?.item_number),
  name: s(item?.name),
  description: s(item?.description),
  category_id: s(item?.category_id),
  inventory_type: item?.inventory_type || 'consumable',
  lot_tracking: Boolean(item?.lot_tracking),
  expiration_tracking: Boolean(item?.expiration_tracking),
  serial_tracking: Boolean(item?.serial_tracking),
  assign_to_employee: Boolean(item?.assign_to_employee),
  unit_of_measure: item?.unit_of_measure || 'EA',
  package_quantity: s(item?.package_quantity),
  sku: s(item?.sku),
  barcode: s(item?.barcode),
  upc: s(item?.upc),
  manufacturer: s(item?.manufacturer),
  model: s(item?.model),
  ppe_category: s(item?.ppe_category),
  standards: s(item?.standards),
  min_quantity: s(item?.min_quantity),
  max_quantity: s(item?.max_quantity),
  reorder_point: s(item?.reorder_point),
  reorder_quantity: s(item?.reorder_quantity),
  lead_time_days: s(item?.lead_time_days),
  standard_cost: s(item?.standard_cost),
  replace_after_days: s(item?.replace_after_days),
  inspection_interval_days: s(item?.inspection_interval_days),
  required_course_ids: item?.required_course_ids || [],
  allow_requests: item ? item.allow_requests : true,
  max_per_request: s(item?.max_per_request),
  primary_supply_location_id: s(item?.primary_supply_location_id),
  notes: s(item?.notes)
})
