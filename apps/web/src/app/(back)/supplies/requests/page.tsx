import type { Metadata } from 'next'
import Link from 'next/link'
import { Button } from '@repo/ui/components/ui/button'
import { Card, CardContent } from '@repo/ui/components/ui/card'

import { PriorityBadge, RequestStatusBadge, SupplyHeader, SupplyTabs } from '@/components/supplies/SupplyBadges'
import { companyTimeZone, nameMaps, userNames } from '@/lib/forgeSupplyAccess'
import { lineLabel, linesForRequests, listRequests, REQUEST_LIST_LIMIT, requestCounts } from '@/lib/forgeSupplyRequests'
import ListCapNote from '@/components/common/ListCapNote'
import type { RequestStatus } from '@/lib/forgeSupplyRules'
import {
  formatDate,
  formatQuantity,
  OPEN_REQUEST_STATUSES,
  REQUEST_STATUS_LABELS,
  REQUEST_STATUSES
} from '@/lib/forgeSupplyRules'
import { supplyPage } from '@/lib/forgeSupplyServer'

export const metadata: Metadata = { title: 'Supply requests' }

/** Port slice 28b: supply requests at the person's locations: open ones first, by status, newest first. */
const RequestsPage = async ({
  searchParams
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) => {
  const params = await searchParams
  const page = await supplyPage()
  const status = REQUEST_STATUSES.includes(params.status as RequestStatus) ? (params.status as RequestStatus) : null
  const all = params.status === 'all'

  const [timeZone, requests, counts, names] = await Promise.all([
    companyTimeZone(page.organizationId),
    listRequests(page.organizationId, page.grant, status ? { status } : all ? {} : { open: true }),
    requestCounts(page.organizationId, page.grant),
    nameMaps(page.organizationId)
  ])

  const [lines, users] = await Promise.all([
    linesForRequests(requests.map(request => request.id)),
    userNames(requests.map(request => request.assigned_user_id || ''))
  ])

  const openTotal = Object.values(counts).reduce((sum, count) => sum + count, 0)

  const tab = (key: string, text: string, count?: number) => (
    <Link
      key={key}
      href={key === 'open' ? '/supplies/requests' : `/supplies/requests?status=${key}`}
      aria-current={
        (key === 'open' && !status && !all) || key === status || (key === 'all' && all) ? 'page' : undefined
      }
      className='aria-[current=page]:bg-primary aria-[current=page]:text-primary-foreground rounded-full border px-3 py-1 text-sm'
      data-request-filter={key}
    >
      {text}
      {count ? ` (${count})` : ''}
    </Link>
  )

  return (
    <div className='flex flex-col gap-6'>
      <SupplyHeader
        title='Requests'
        description='Supplies and PPE people have asked for, from the app and from request station QR codes.'
      >
        {page.rights.issue ? (
          <Button asChild>
            <Link href='/supplies/requests/new'>Take a request</Link>
          </Button>
        ) : null}
        <Button asChild variant='outline'>
          <Link href='/supplies/my-requests'>My requests</Link>
        </Button>
      </SupplyHeader>
      <SupplyTabs active='requests' canManage={page.canCatalog} />
      <div className='flex flex-wrap gap-2'>
        {tab('open', 'Open', openTotal)}
        {OPEN_REQUEST_STATUSES.map(key => tab(key, REQUEST_STATUS_LABELS[key], counts[key]))}
        {tab('fulfilled', REQUEST_STATUS_LABELS.fulfilled)}
        {tab('denied', REQUEST_STATUS_LABELS.denied)}
        {tab('cancelled', REQUEST_STATUS_LABELS.cancelled)}
        {tab('all', 'All')}
      </div>
      <ListCapNote count={requests.length} limit={REQUEST_LIST_LIMIT} what='requests' hint='Pick a status to see older ones.' />
      <Card>
        <CardContent className='overflow-x-auto p-0'>
          {requests.length ? (
            <table className='w-full text-sm'>
              <thead className='text-textSecondary border-b text-left text-xs uppercase'>
                <tr>
                  <th className='px-3 py-2'>Request</th>
                  <th className='px-3 py-2'>For</th>
                  <th className='px-3 py-2'>Items</th>
                  <th className='px-3 py-2'>From</th>
                  <th className='px-3 py-2'>Status</th>
                  <th className='px-3 py-2'>Handled by</th>
                </tr>
              </thead>
              <tbody>
                {requests.map(request => (
                  <tr
                    key={request.id}
                    className='border-b align-top last:border-0'
                    data-request-row={request.request_number}
                  >
                    <td className='px-3 py-2'>
                      <Link href={'/supplies/requests/' + request.id} className='font-medium hover:underline'>
                        {request.request_number}
                      </Link>
                      <span className='text-textSecondary block text-xs'>
                        {new Date(request.submitted_at).toLocaleString('en-US', {
                          timeZone,
                          dateStyle: 'medium',
                          timeStyle: 'short'
                        })}
                        {request.source === 'qr' ? ' · QR' : ''}
                      </span>
                      {request.needed_by ? (
                        <span className='text-textSecondary block text-xs'>
                          Needed by {formatDate(request.needed_by)}
                        </span>
                      ) : null}
                    </td>
                    <td className='px-3 py-2'>
                      {request.requester_name}
                      {request.requester_company ? (
                        <span className='text-textSecondary block text-xs'>{request.requester_company}</span>
                      ) : null}
                    </td>
                    <td className='px-3 py-2'>
                      {(lines.get(request.id) || []).slice(0, 4).map(line => (
                        <span key={line.id} className='block'>
                          {formatQuantity(line.quantity_requested)} × {lineLabel(line, names)}
                        </span>
                      ))}
                      {(lines.get(request.id) || []).length > 4 ? (
                        <span className='text-textSecondary block text-xs'>
                          and {(lines.get(request.id) || []).length - 4} more
                        </span>
                      ) : null}
                    </td>
                    <td className='px-3 py-2'>{names.rooms.get(request.supply_location_id)}</td>
                    <td className='px-3 py-2'>
                      <div className='flex flex-wrap gap-1'>
                        <RequestStatusBadge status={request.status} />
                        <PriorityBadge priority={request.priority} />
                      </div>
                    </td>
                    <td className='px-3 py-2'>{request.assigned_user_id ? users.get(request.assigned_user_id) : ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className='text-textSecondary p-4 text-sm'>No requests here.</p>
          )}
        </CardContent>
      </Card>
    </div>
  )
}

export default RequestsPage
