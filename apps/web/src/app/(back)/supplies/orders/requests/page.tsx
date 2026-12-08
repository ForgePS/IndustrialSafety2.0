import type { Metadata } from 'next'
import Link from 'next/link'
import { redirect } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { Card, CardContent } from '@repo/ui/components/ui/card'

import { FilterLinks, PrStatusBadge, SupplyHeader, SupplyTabs } from '@/components/supplies/SupplyBadges'
import { loadSupplySettings, nameMaps, userNames } from '@/lib/forgeSupplyAccess'
import { listPurchaseRequests, purchaseRequestLines } from '@/lib/forgeSupplyPurchasing'
import type { PrStatus } from '@/lib/forgeSupplyRules'
import { formatDate, formatMoney, PR_STATUS_LABELS, PR_STATUSES } from '@/lib/forgeSupplyRules'
import { supplyPage } from '@/lib/forgeSupplyServer'

export const metadata: Metadata = { title: 'Purchase requests' }

const OPEN = ['submitted', 'approved']

/** Port slice 28c: requests to buy something, waiting for purchasing to decide or order; open ones by default. */
const PurchaseRequestsPage = async ({
  searchParams
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) => {
  const params = await searchParams
  const page = await supplyPage()
  const settings = await loadSupplySettings(page.organizationId)

  if (!settings.enable_purchase_requests) redirect('/supplies/orders')
  const status = PR_STATUSES.includes(params.status as PrStatus) ? (params.status as PrStatus) : null
  const all = params.status === 'all'

  const [requests, names] = await Promise.all([
    listPurchaseRequests(
      page.organizationId,
      page.grant,
      status ? { statuses: [status] } : all ? {} : { statuses: OPEN }
    ),
    nameMaps(page.organizationId)
  ])

  const [lines, users] = await Promise.all([
    purchaseRequestLines(requests.map(request => request.id)),
    userNames(requests.map(request => request.requested_by || ''))
  ])

  const canRaise = Boolean(page.rights.stock || page.rights.purchase)

  return (
    <div className='flex flex-col gap-6'>
      <SupplyHeader
        title='Purchase requests'
        description='Asking purchasing to buy something. Approved requests go on a purchase order.'
      >
        {canRaise ? (
          <Button asChild>
            <Link href='/supplies/orders/requests/new'>New purchase request</Link>
          </Button>
        ) : null}
        <Button asChild variant='outline'>
          <Link href='/supplies/orders'>Purchase orders</Link>
        </Button>
      </SupplyHeader>
      <SupplyTabs active='orders' canManage={page.canCatalog} />
      <FilterLinks
        name='prq'
        active={all ? 'all' : status || 'open'}
        links={[
          { key: 'open', label: 'Open', href: '/supplies/orders/requests' },
          ...PR_STATUSES.map(key => ({
            key,
            label: PR_STATUS_LABELS[key],
            href: '/supplies/orders/requests?status=' + key
          })),
          { key: 'all', label: 'All', href: '/supplies/orders/requests?status=all' }
        ]}
      />
      <Card>
        <CardContent className='overflow-x-auto p-0'>
          {requests.length ? (
            <table className='w-full text-sm'>
              <thead className='text-textSecondary border-b text-left text-xs uppercase'>
                <tr>
                  <th className='px-3 py-2'>Request</th>
                  <th className='px-3 py-2'>For</th>
                  <th className='px-3 py-2'>Asked by</th>
                  <th className='px-3 py-2'>Lines</th>
                  <th className='px-3 py-2'>Estimate</th>
                  <th className='px-3 py-2'>Needed by</th>
                  <th className='px-3 py-2'>Status</th>
                </tr>
              </thead>
              <tbody>
                {requests.map(request => {
                  const requestLines = lines.get(request.id) || []

                  const estimate = requestLines.reduce(
                    (sum, line) => sum + line.quantity * (line.estimated_unit_cost || 0),
                    0
                  )

                  return (
                    <tr
                      key={request.id}
                      className='border-b last:border-0'
                      data-purchase-request-row={request.request_number}
                    >
                      <td className='px-3 py-2'>
                        <Link href={'/supplies/orders/requests/' + request.id} className='font-medium hover:underline'>
                          {request.request_number}
                        </Link>
                        <span className='text-textSecondary block text-xs'>{formatDate(request.submitted_at)}</span>
                      </td>
                      <td className='px-3 py-2'>{names.rooms.get(request.supply_location_id)}</td>
                      <td className='px-3 py-2'>{users.get(request.requested_by || '')}</td>
                      <td className='px-3 py-2'>{requestLines.length}</td>
                      <td className='px-3 py-2'>{estimate ? formatMoney(estimate) : ''}</td>
                      <td className='px-3 py-2'>{formatDate(request.needed_by)}</td>
                      <td className='px-3 py-2'>
                        <PrStatusBadge status={request.status} />
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          ) : (
            <p className='text-textSecondary p-4 text-sm'>No purchase requests here.</p>
          )}
        </CardContent>
      </Card>
    </div>
  )
}

export default PurchaseRequestsPage
