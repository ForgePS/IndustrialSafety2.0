import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { Card, CardContent, CardHeader, CardTitle } from '@repo/ui/components/ui/card'

import { ActivityCard } from '@/components/supplies/ActivityCard'
import { PurchaseRequestButtons } from '@/components/supplies/PurchasingForms'
import { Fact, PrStatusBadge, SupplyHeader, SupplyTabs } from '@/components/supplies/SupplyBadges'
import { companyTimeZone, covers, nameMaps, supplyActivity, userNames } from '@/lib/forgeSupplyAccess'
import {
  listOrders,
  listVendors,
  loadOrder,
  loadPurchaseRequest,
  purchaseRequestLines
} from '@/lib/forgeSupplyPurchasing'
import { formatDate, formatMoney, formatQuantity, isUuid } from '@/lib/forgeSupplyRules'
import { supplyPage } from '@/lib/forgeSupplyServer'

import { itemLabel } from '../../../purchasingData'

export const metadata: Metadata = { title: 'Purchase request' }

/** Port slice 28c: one purchase request: what is asked for and why, the decision, and the order it went on. */
const PurchaseRequestPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params
  const page = await supplyPage()

  if (!isUuid(id)) notFound()
  const request = await loadPurchaseRequest(page.organizationId, id)

  if (!request) notFound()
  const mine = request.requested_by === page.userId

  if (!mine && !covers(page.grant, request.location_id)) notFound()
  const canDecide = covers(page.rights.purchase, request.location_id)

  const [lineMap, names, vendors, drafts, order, activity, timeZone] = await Promise.all([
    purchaseRequestLines([request.id]),
    nameMaps(page.organizationId),
    listVendors(page.organizationId, { activeOnly: true }),
    canDecide ? listOrders(page.organizationId, page.rights.purchase, { statuses: ['draft'] }) : Promise.resolve([]),
    request.purchase_order_id ? loadOrder(page.organizationId, request.purchase_order_id) : Promise.resolve(null),
    supplyActivity(page.organizationId, 'purchase_request', request.id),
    companyTimeZone(page.organizationId)
  ])

  const lines = lineMap.get(request.id) || []

  const users = await userNames([
    request.requested_by || '',
    request.decided_by || '',
    ...activity.map(row => row.actor_user_id || '')
  ])

  const vendorName = new Map(vendors.map(vendor => [vendor.id, vendor.name]))
  const estimate = lines.reduce((sum, line) => sum + line.quantity * (line.estimated_unit_cost || 0), 0)

  return (
    <div className='flex flex-col gap-6'>
      <SupplyHeader
        title={request.request_number}
        description={`For ${names.rooms.get(request.supply_location_id) || 'a supply room'}`}
      >
        <PrStatusBadge status={request.status} />
        <PurchaseRequestButtons
          requestId={request.id}
          status={request.status}
          canDecide={canDecide}
          canCancel={canDecide || mine}
          vendors={vendors.map(vendor => ({ id: vendor.id, name: vendor.name }))}
          vendorId={request.vendor_id}
          drafts={drafts
            .filter(draft => draft.supply_location_id === request.supply_location_id)
            .map(draft => ({
              id: draft.id,
              name: `${draft.po_number} · ${vendorName.get(draft.vendor_id) || 'vendor'}`
            }))}
        />
      </SupplyHeader>
      <SupplyTabs active='orders' canManage={page.canCatalog} />
      <Card>
        <CardContent className='pt-6'>
          <dl className='grid gap-4 sm:grid-cols-4' data-request-details>
            <Fact label='Asked by'>{`${users.get(request.requested_by || '') || 'Someone'} on ${formatDate(request.submitted_at)}`}</Fact>
            <Fact label='Location'>{names.locations.get(request.location_id)}</Fact>
            <Fact label='Needed by'>{formatDate(request.needed_by)}</Fact>
            <Fact label='Suggested vendor'>
              {request.vendor_id ? vendorName.get(request.vendor_id) || 'Inactive vendor' : null}
            </Fact>
            <Fact label='Decided'>
              {request.decided_at
                ? `${formatDate(request.decided_at)} by ${users.get(request.decided_by || '') || 'someone'}`
                : null}
            </Fact>
            <Fact label='Purchase order'>
              {order && covers(page.grant, order.location_id) ? (
                <Link href={'/supplies/orders/' + order.id} className='text-primary hover:underline' data-request-order>
                  {order.po_number}
                </Link>
              ) : (
                order?.po_number
              )}
            </Fact>
          </dl>
          {request.reason ? <p className='mt-4 whitespace-pre-wrap text-sm'>{request.reason}</p> : null}
          {request.decision_note ? (
            <p className='text-textSecondary mt-2 text-sm'>Decision: {request.decision_note}</p>
          ) : null}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle className='text-lg'>Asked for</CardTitle>
        </CardHeader>
        <CardContent className='overflow-x-auto p-0'>
          <table className='w-full text-sm'>
            <thead className='text-textSecondary border-b text-left text-xs uppercase'>
              <tr>
                <th className='px-3 py-2'>Item</th>
                <th className='px-3 py-2 text-right'>Quantity</th>
                <th className='px-3 py-2 text-right'>Estimated cost</th>
              </tr>
            </thead>
            <tbody>
              {lines.map(line => (
                <tr key={line.id} className='border-b last:border-0' data-request-line>
                  <td className='px-3 py-2'>
                    {itemLabel(names, line.item_id, line.variant_id, line.description)}
                    {line.note ? <span className='text-textSecondary block text-xs'>{line.note}</span> : null}
                  </td>
                  <td className='px-3 py-2 text-right'>{formatQuantity(line.quantity)}</td>
                  <td className='px-3 py-2 text-right'>
                    {line.estimated_unit_cost !== null ? formatMoney(line.estimated_unit_cost) : ''}
                  </td>
                </tr>
              ))}
            </tbody>
            {estimate ? (
              <tfoot>
                <tr className='font-medium'>
                  <td colSpan={2} className='px-3 py-2 text-right'>
                    Estimate
                  </td>
                  <td className='px-3 py-2 text-right'>{formatMoney(estimate)}</td>
                </tr>
              </tfoot>
            ) : null}
          </table>
        </CardContent>
      </Card>
      <ActivityCard rows={activity} users={users} timeZone={timeZone} />
    </div>
  )
}

export default PurchaseRequestPage
