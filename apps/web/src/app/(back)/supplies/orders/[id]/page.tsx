import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@repo/ui/components/ui/card'

import { ActivityCard } from '@/components/supplies/ActivityCard'
import { OrderButtons } from '@/components/supplies/PurchasingForms'
import { Fact, PoStatusBadge, SupplyHeader, SupplyTabs } from '@/components/supplies/SupplyBadges'
import {
  companyTimeZone,
  covers,
  loadSupplySettings,
  nameMaps,
  supplyActivity,
  userNames
} from '@/lib/forgeSupplyAccess'
import { loadOrder, loadVendor, orderLines, receiptsFor } from '@/lib/forgeSupplyPurchasing'
import { formatDate, formatMoney, formatQuantity, isUuid, poAllows } from '@/lib/forgeSupplyRules'
import { supplyPage } from '@/lib/forgeSupplyServer'

import { itemLabel } from '../../purchasingData'

export const metadata: Metadata = { title: 'Purchase order' }

/** Port slice 28c: one purchase order: its lines and what has come in, its receipts, and what can be done next. */
const OrderPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params
  const page = await supplyPage()

  if (!isUuid(id)) notFound()
  const order = await loadOrder(page.organizationId, id)

  if (!order || !covers(page.grant, order.location_id)) notFound()

  const [vendor, lineMap, receipts, names, settings, activity, timeZone] = await Promise.all([
    loadVendor(page.organizationId, order.vendor_id),
    orderLines([order.id]),
    receiptsFor(page.organizationId, order.id),
    nameMaps(page.organizationId),
    loadSupplySettings(page.organizationId),
    supplyActivity(page.organizationId, 'purchase_order', order.id),
    companyTimeZone(page.organizationId)
  ])

  const lines = lineMap.get(order.id) || []

  const users = await userNames(
    [
      order.created_by,
      order.approved_by,
      order.ordered_by,
      order.closed_by,
      ...receipts.map(receipt => receipt.received_by),
      ...activity.map(row => row.actor_user_id)
    ].filter(Boolean) as string[]
  )

  const canPurchase = covers(page.rights.purchase, order.location_id)
  const canApprove = canPurchase || covers(page.rights.manage, order.location_id)
  const canReceive = (canPurchase || covers(page.rights.stock, order.location_id)) && poAllows(order.status, 'receive')

  const lineName = new Map(
    lines.map(line => [line.id, itemLabel(names, line.item_id, line.variant_id, line.description)])
  )

  return (
    <div className='flex flex-col gap-6'>
      <SupplyHeader title={order.po_number} description={vendor?.name}>
        <PoStatusBadge status={order.status} />
        {canReceive ? (
          <Button asChild>
            <Link href={'/supplies/orders/' + order.id + '/receive'} data-receive-link>
              Receive
            </Link>
          </Button>
        ) : null}
        <OrderButtons
          orderId={order.id}
          status={order.status}
          canPurchase={canPurchase}
          canApprove={canApprove}
          requireApproval={settings.require_po_approval}
          isWriter={order.created_by === page.userId}
        />
        {canPurchase && poAllows(order.status, 'edit') ? (
          <Button asChild variant='outline'>
            <Link href={'/supplies/orders/' + order.id + '/edit'}>Edit</Link>
          </Button>
        ) : null}
      </SupplyHeader>
      <SupplyTabs active='orders' canManage={page.canCatalog} />
      {settings.require_po_approval && order.status === 'draft' && order.created_by === page.userId ? (
        <p className='text-textSecondary text-sm' data-approval-note>
          Orders need approval before they go out, and someone other than the writer has to approve.
        </p>
      ) : null}
      <Card>
        <CardContent className='pt-6'>
          <dl className='grid gap-4 sm:grid-cols-4' data-order-details>
            <Fact label='Vendor'>
              {vendor ? (
                <Link href={'/supplies/vendors/' + vendor.id} className='text-primary hover:underline'>
                  {vendor.name}
                </Link>
              ) : null}
            </Fact>
            <Fact label='Ship to'>{names.rooms.get(order.supply_location_id)}</Fact>
            <Fact label='Location'>{names.locations.get(order.location_id)}</Fact>
            <Fact label='Our account'>{vendor?.account_number}</Fact>
            <Fact label='Written'>{`${formatDate(order.created_at)}${order.created_by ? ' by ' + (users.get(order.created_by) || 'someone') : ''}`}</Fact>
            <Fact label='Approved'>
              {order.approved_at
                ? `${formatDate(order.approved_at)} by ${users.get(order.approved_by || '') || 'someone'}`
                : null}
            </Fact>
            <Fact label='Ordered'>
              {order.order_date
                ? `${formatDate(order.order_date)}${order.ordered_by ? ' by ' + (users.get(order.ordered_by) || 'someone') : ''}`
                : null}
            </Fact>
            <Fact label='Expected'>{formatDate(order.expected_on)}</Fact>
            <Fact label='Vendor reference'>{order.vendor_reference}</Fact>
            <Fact label='Received'>{formatDate(order.received_at)}</Fact>
            <Fact label='Closed'>
              {order.closed_at
                ? `${formatDate(order.closed_at)}${order.close_reason ? ': ' + order.close_reason : ''}`
                : null}
            </Fact>
          </dl>
          {order.notes ? <p className='mt-4 whitespace-pre-wrap text-sm'>{order.notes}</p> : null}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle className='text-lg'>Lines</CardTitle>
        </CardHeader>
        <CardContent className='overflow-x-auto p-0'>
          <table className='w-full text-sm'>
            <thead className='text-textSecondary border-b text-left text-xs uppercase'>
              <tr>
                <th className='px-3 py-2'>#</th>
                <th className='px-3 py-2'>Item</th>
                <th className='px-3 py-2'>Part number</th>
                <th className='px-3 py-2 text-right'>Ordered</th>
                <th className='px-3 py-2 text-right'>Received</th>
                <th className='px-3 py-2 text-right'>Unit cost</th>
                <th className='px-3 py-2 text-right'>Total</th>
              </tr>
            </thead>
            <tbody>
              {lines.map(line => (
                <tr key={line.id} className='border-b last:border-0' data-order-line={lineName.get(line.id)}>
                  <td className='px-3 py-2'>{line.line_number}</td>
                  <td className='px-3 py-2'>
                    {line.item_id ? (
                      <Link href={'/supplies/items/' + line.item_id} className='hover:underline'>
                        {lineName.get(line.id)}
                      </Link>
                    ) : (
                      lineName.get(line.id)
                    )}
                    {line.note ? <span className='text-textSecondary block text-xs'>{line.note}</span> : null}
                  </td>
                  <td className='px-3 py-2'>{line.vendor_part_number}</td>
                  <td className='px-3 py-2 text-right'>{formatQuantity(line.quantity_ordered)}</td>
                  <td className='px-3 py-2 text-right' data-received={line.quantity_received}>
                    {formatQuantity(line.quantity_received)}
                  </td>
                  <td className='px-3 py-2 text-right'>{formatMoney(line.unit_cost)}</td>
                  <td className='px-3 py-2 text-right'>{formatMoney(line.line_total)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot className='text-sm'>
              <tr>
                <td colSpan={6} className='px-3 py-1 text-right'>
                  Subtotal
                </td>
                <td className='px-3 py-1 text-right'>{formatMoney(order.subtotal)}</td>
              </tr>
              {order.tax ? (
                <tr>
                  <td colSpan={6} className='px-3 py-1 text-right'>
                    Tax
                  </td>
                  <td className='px-3 py-1 text-right'>{formatMoney(order.tax)}</td>
                </tr>
              ) : null}
              {order.shipping ? (
                <tr>
                  <td colSpan={6} className='px-3 py-1 text-right'>
                    Shipping
                  </td>
                  <td className='px-3 py-1 text-right'>{formatMoney(order.shipping)}</td>
                </tr>
              ) : null}
              <tr className='font-medium'>
                <td colSpan={6} className='px-3 py-2 text-right'>
                  Total
                </td>
                <td className='px-3 py-2 text-right' data-order-total>
                  {formatMoney(order.total)}
                </td>
              </tr>
            </tfoot>
          </table>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle className='text-lg'>Receipts</CardTitle>
        </CardHeader>
        <CardContent className='flex flex-col gap-4'>
          {receipts.length ? (
            receipts.map(receipt => (
              <div key={receipt.id} className='rounded-md border p-3' data-receipt={receipt.receipt_number}>
                <p className='text-sm font-medium'>
                  {receipt.receipt_number} · {formatDate(receipt.received_on)}
                  {receipt.received_by ? ` · ${users.get(receipt.received_by) || 'someone'}` : ''}
                  {receipt.packing_slip ? ` · packing slip ${receipt.packing_slip}` : ''}
                </p>
                <ul className='mt-1 text-sm'>
                  {receipt.lines.map(line => (
                    <li key={line.id}>
                      {formatQuantity(line.quantity)} × {lineName.get(line.purchase_order_line_id)}
                      {line.lot_number ? <span className='text-textSecondary'> · lot {line.lot_number}</span> : null}
                      {line.expires_on ? (
                        <span className='text-textSecondary'> · expires {formatDate(line.expires_on)}</span>
                      ) : null}
                      {line.serial_ids.length ? (
                        <span className='text-textSecondary'> · {line.serial_ids.length} serial numbers</span>
                      ) : null}
                    </li>
                  ))}
                </ul>
                {receipt.note ? <p className='text-textSecondary mt-1 text-xs'>{receipt.note}</p> : null}
              </div>
            ))
          ) : (
            <p className='text-textSecondary text-sm'>Nothing received yet.</p>
          )}
        </CardContent>
      </Card>
      <ActivityCard rows={activity} users={users} timeZone={timeZone} />
    </div>
  )
}

export default OrderPage
