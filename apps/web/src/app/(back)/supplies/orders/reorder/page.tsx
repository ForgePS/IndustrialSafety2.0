import type { Metadata } from 'next'
import Link from 'next/link'
import { redirect } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { Card, CardContent } from '@repo/ui/components/ui/card'

import { ReorderForm } from '@/components/supplies/PurchasingForms'
import { SupplyHeader, SupplyTabs } from '@/components/supplies/SupplyBadges'
import { lowStock } from '@/lib/forgeSupplyAccess'
import { listVendorItems, listVendors, onOrder } from '@/lib/forgeSupplyPurchasing'
import { supplyPage } from '@/lib/forgeSupplyServer'

export const metadata: Metadata = { title: 'Reorder low stock' }

/**
 * Port slice 28c: low stock in the rooms the person buys for, with what is already on order and each item's preferred
 * vendor. Chosen rows become one draft order per vendor and supply room.
 */
const ReorderPage = async () => {
  const page = await supplyPage()

  if (!page.rights.purchase) redirect('/supplies/orders')

  const [rows, coming, vendorItems, vendors] = await Promise.all([
    lowStock(page.organizationId, page.rights.purchase),
    onOrder(page.organizationId),
    listVendorItems(page.organizationId),
    listVendors(page.organizationId, { activeOnly: true })
  ])

  const vendorName = new Map(vendors.map(vendor => [vendor.id, vendor.name]))
  const preferred = new Map<string, string>()

  for (const line of vendorItems) {
    const name = line.preferred ? vendorName.get(line.vendor_id) : undefined

    if (name) preferred.set(`${line.item_id}|${line.variant_id || ''}`, name)
  }

  return (
    <div className='flex flex-col gap-6'>
      <SupplyHeader
        title='Reorder low stock'
        description='Stock at or under its reorder point. Rows without a preferred vendor have to be ordered by hand.'
      >
        <Button asChild variant='outline'>
          <Link href='/supplies/orders'>Back to orders</Link>
        </Button>
      </SupplyHeader>
      <SupplyTabs active='orders' canManage={page.canCatalog} />
      <Card>
        <CardContent className='pt-6'>
          {rows.length ? (
            <ReorderForm
              rows={rows.map(row => ({
                stock_id: row.stock_id,
                label: row.item_name + (row.variant_name ? ` (${row.variant_name})` : ''),
                room: row.supply_location_name,
                available: row.available,
                reorder_point: row.reorder_point,
                suggested: row.suggested,
                on_order: coming.get(`${row.item_id}|${row.variant_id || ''}|${row.supply_location_id}`) || 0,
                unit_of_measure: row.unit_of_measure,
                vendor:
                  preferred.get(`${row.item_id}|${row.variant_id || ''}`) || preferred.get(`${row.item_id}|`) || null
              }))}
            />
          ) : (
            <p className='text-textSecondary text-sm' data-nothing-low>
              Nothing is low right now.
            </p>
          )}
        </CardContent>
      </Card>
    </div>
  )
}

export default ReorderPage
