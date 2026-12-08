import type { PriceList } from '@/components/supplies/PurchasingForms'
import { nameMaps } from '@/lib/forgeSupplyAccess'
import { listVendorItems, listVendors } from '@/lib/forgeSupplyPurchasing'
import type { SupplyPage } from '@/lib/forgeSupplyServer'

import { itemChoices, roomChoices } from '../purchasingData'

/** Port slice 28c: what the order form needs: active vendors, rooms the person may order for, items and vendor prices. */
export const orderFormData = async (page: SupplyPage) => {
  const [vendors, names, items, lines] = await Promise.all([
    listVendors(page.organizationId, { activeOnly: true }),
    nameMaps(page.organizationId),
    itemChoices(page.organizationId),
    listVendorItems(page.organizationId)
  ])

  const prices: PriceList = {}

  for (const line of lines)
    if (line.unit_cost !== null) prices[`${line.vendor_id}|${line.item_id}|${line.variant_id || ''}`] = line.unit_cost

  return {
    vendors: vendors.map(vendor => ({ id: vendor.id, name: vendor.name })),
    rooms: await roomChoices(page.organizationId, page.rights.purchase, names),
    items,
    prices
  }
}
