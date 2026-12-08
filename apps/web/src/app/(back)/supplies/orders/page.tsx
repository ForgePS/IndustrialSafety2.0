import type { Metadata } from 'next'
import Link from 'next/link'
import { Button } from '@repo/ui/components/ui/button'
import { Card, CardContent } from '@repo/ui/components/ui/card'

import { FilterLinks, PoStatusBadge, SupplyHeader, SupplyTabs } from '@/components/supplies/SupplyBadges'
import { loadSupplySettings, nameMaps } from '@/lib/forgeSupplyAccess'
import { listOrders, listPurchaseRequests, listVendors, orderLines } from '@/lib/forgeSupplyPurchasing'
import type { PoStatus } from '@/lib/forgeSupplyRules'
import { formatDate, formatMoney, OPEN_PO_STATUSES, PO_STATUS_LABELS, PO_STATUSES } from '@/lib/forgeSupplyRules'
import { supplyPage } from '@/lib/forgeSupplyServer'

export const metadata: Metadata = { title: 'Purchase orders' }

/** Port slice 28c: purchase orders at the person's locations: open ones by default, newest first. */
const OrdersPage = async ({
  searchParams
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) => {
  const params = await searchParams
  const page = await supplyPage()
  const status = PO_STATUSES.includes(params.status as PoStatus) ? (params.status as PoStatus) : null
  const all = params.status === 'all'

  const [orders, openOrders, waiting, vendors, names, settings] = await Promise.all([
    listOrders(
      page.organizationId,
      page.grant,
      status ? { statuses: [status] } : all ? {} : { statuses: OPEN_PO_STATUSES }
    ),
    listOrders(page.organizationId, page.grant, { statuses: OPEN_PO_STATUSES }),
    listPurchaseRequests(page.organizationId, page.grant, { statuses: ['submitted', 'approved'] }),
    listVendors(page.organizationId),
    nameMaps(page.organizationId),
    loadSupplySettings(page.organizationId)
  ])

  const lines = await orderLines(orders.map(order => order.id))
  const vendorName = new Map(vendors.map(vendor => [vendor.id, vendor.name]))

  const counts = Object.fromEntries(
    OPEN_PO_STATUSES.map(key => [key, openOrders.filter(order => order.status === key).length])
  )

  return (
    <div className='flex flex-col gap-6'>
      <SupplyHeader
        title='Purchasing'
        description='Purchase orders to vendors, what is still to come, and purchase requests waiting.'
      >
        {page.rights.purchase ? (
          <>
            <Button asChild>
              <Link href='/supplies/orders/new'>New order</Link>
            </Button>
            <Button asChild variant='outline'>
              <Link href='/supplies/orders/reorder'>Reorder low stock</Link>
            </Button>
          </>
        ) : null}
        {settings.enable_purchase_requests ? (
          <Button asChild variant='outline'>
            <Link href='/supplies/orders/requests' data-purchase-requests-link>
              Purchase requests{waiting.length ? ` (${waiting.length})` : ''}
            </Link>
          </Button>
        ) : null}
      </SupplyHeader>
      <SupplyTabs active='orders' canManage={page.canCatalog} />
      <FilterLinks
        name='po'
        active={all ? 'all' : status || 'open'}
        links={[
          { key: 'open', label: 'Open', href: '/supplies/orders', count: openOrders.length },
          ...OPEN_PO_STATUSES.map(key => ({
            key,
            label: PO_STATUS_LABELS[key],
            href: '/supplies/orders?status=' + key,
            count: counts[key]
          })),
          ...(['received', 'closed', 'cancelled'] as const).map(key => ({
            key,
            label: PO_STATUS_LABELS[key],
            href: '/supplies/orders?status=' + key
          })),
          { key: 'all', label: 'All', href: '/supplies/orders?status=all' }
        ]}
      />
      <Card>
        <CardContent className='overflow-x-auto p-0'>
          {orders.length ? (
            <table className='w-full text-sm'>
              <thead className='text-textSecondary border-b text-left text-xs uppercase'>
                <tr>
                  <th className='px-3 py-2'>Order</th>
                  <th className='px-3 py-2'>Vendor</th>
                  <th className='px-3 py-2'>Ship to</th>
                  <th className='px-3 py-2'>Lines</th>
                  <th className='px-3 py-2'>Total</th>
                  <th className='px-3 py-2'>Expected</th>
                  <th className='px-3 py-2'>Status</th>
                </tr>
              </thead>
              <tbody>
                {orders.map(order => {
                  const orderLinesFor = lines.get(order.id) || []
                  const received = orderLinesFor.reduce((sum, line) => sum + line.quantity_received, 0)
                  const ordered = orderLinesFor.reduce((sum, line) => sum + line.quantity_ordered, 0)

                  return (
                    <tr key={order.id} className='border-b last:border-0' data-order-row={order.po_number}>
                      <td className='px-3 py-2'>
                        <Link href={'/supplies/orders/' + order.id} className='font-medium hover:underline'>
                          {order.po_number}
                        </Link>
                        <span className='text-textSecondary block text-xs'>
                          {formatDate(order.order_date || order.created_at)}
                        </span>
                      </td>
                      <td className='px-3 py-2'>{vendorName.get(order.vendor_id)}</td>
                      <td className='px-3 py-2'>{names.rooms.get(order.supply_location_id)}</td>
                      <td className='px-3 py-2'>
                        {orderLinesFor.length}
                        {received ? (
                          <span className='text-textSecondary block text-xs'>
                            {Math.round((received / ordered) * 100)}% received
                          </span>
                        ) : null}
                      </td>
                      <td className='px-3 py-2'>{formatMoney(order.total)}</td>
                      <td className='px-3 py-2'>{formatDate(order.expected_on)}</td>
                      <td className='px-3 py-2'>
                        <PoStatusBadge status={order.status} />
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          ) : (
            <p className='text-textSecondary p-4 text-sm'>No purchase orders here.</p>
          )}
        </CardContent>
      </Card>
    </div>
  )
}

export default OrdersPage
