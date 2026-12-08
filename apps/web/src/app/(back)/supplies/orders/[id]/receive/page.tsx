import type { Metadata } from 'next'
import { notFound, redirect } from 'next/navigation'

import { ReceiveForm } from '@/components/supplies/PurchasingForms'
import { SupplyHeader } from '@/components/supplies/SupplyBadges'
import { companyTimeZone, covers, listItems, nameMaps } from '@/lib/forgeSupplyAccess'
import { loadOrder, loadVendor, orderLines } from '@/lib/forgeSupplyPurchasing'
import { isUuid, poAllows, poOutstanding, todayIn } from '@/lib/forgeSupplyRules'
import { supplyPage } from '@/lib/forgeSupplyServer'

import { itemLabel } from '../../../purchasingData'

export const metadata: Metadata = { title: 'Receive order' }

/** Port slice 28c: receive what came in against an order; only lines with something still to come are shown. */
const ReceiveOrderPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params
  const page = await supplyPage()

  if (!isUuid(id)) notFound()
  const order = await loadOrder(page.organizationId, id)

  if (!order || !covers(page.grant, order.location_id)) notFound()
  const canReceive = covers(page.rights.purchase, order.location_id) || covers(page.rights.stock, order.location_id)

  if (!canReceive || !poAllows(order.status, 'receive')) redirect('/supplies/orders/' + order.id)

  const [vendor, lineMap, names, items, timeZone] = await Promise.all([
    loadVendor(page.organizationId, order.vendor_id),
    orderLines([order.id]),
    nameMaps(page.organizationId),
    listItems(page.organizationId),
    companyTimeZone(page.organizationId)
  ])

  const itemById = new Map(items.map(item => [item.id, item]))

  const lines = (lineMap.get(order.id) || [])
    .filter(line => poOutstanding(line) > 0)
    .map(line => {
      const item = line.item_id ? itemById.get(line.item_id) : undefined

      return {
        line_id: line.id,
        name: itemLabel(names, line.item_id, line.variant_id, line.description),
        outstanding: poOutstanding(line),
        unit_cost: line.unit_cost,
        unit_of_measure: item?.unit_of_measure || '',
        lot_tracking: Boolean(item?.lot_tracking),
        expiration_tracking: Boolean(item?.expiration_tracking),
        serialized: Boolean(item?.serial_tracking)
      }
    })

  return (
    <div className='flex flex-col gap-6'>
      <SupplyHeader
        title={`Receive ${order.po_number}`}
        description={`${vendor?.name || ''} · into ${names.rooms.get(order.supply_location_id) || 'the supply room'}`}
      />
      <ReceiveForm orderId={order.id} lines={lines} today={todayIn(timeZone)} />
    </div>
  )
}

export default ReceiveOrderPage
