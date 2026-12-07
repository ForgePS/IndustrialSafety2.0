import Link from 'next/link'
import { Card, CardContent, CardHeader, CardTitle } from '@repo/ui/components/ui/card'

import type { RequestDetail } from '@/lib/forgeSupplyRequests'
import { lineLabel } from '@/lib/forgeSupplyRequests'
import type { RequestStatus } from '@/lib/forgeSupplyRules'
import { formatDate, formatQuantity, REQUEST_STATUS_LABELS, REQUESTER_KIND_LABELS } from '@/lib/forgeSupplyRules'

import { PriorityBadge, RequestLineStatusBadge, RequestStatusBadge } from './SupplyBadges'

/**
 * Port slice 28b: a supply request as its requester and the supplies team see it: who it is for, the items and what
 * happened to each, any message from the team, and the timeline. `staff` adds the internal notes and issue links.
 */

const EVENT_LABELS: Record<string, string> = {
  submitted: 'Request sent',
  in_review: 'Review started',
  assigned: 'Handed to someone',
  approved: 'Approved',
  backordered: 'Backordered',
  denied: 'Denied',
  ready: 'Ready for pickup',
  fulfilled: 'Handed over',
  cancelled: 'Cancelled',
  note: 'Note',
  message: 'Message to the requester'
}

export const RequestDetailView = ({
  detail,
  names,
  roomName,
  stationName,
  timeZone,
  staff,
  userNames
}: {
  detail: RequestDetail
  names: { items: Map<string, { name: string }>; variants: Map<string, string> }
  roomName: string
  stationName?: string | null
  timeZone: string
  staff: boolean
  userNames?: Map<string, string>
}) => {
  const { request, lines, events } = detail

  const when = (iso: string) =>
    new Date(iso).toLocaleString('en-US', { timeZone, dateStyle: 'medium', timeStyle: 'short' })

  const shownEvents = staff ? events : events.filter(event => event.kind !== 'note' && event.kind !== 'assigned')

  return (
    <div className='flex flex-col gap-4' data-request={request.request_number}>
      <Card>
        <CardContent className='grid gap-3 p-4 text-sm sm:grid-cols-2'>
          <div className='flex flex-wrap items-center gap-2 sm:col-span-2'>
            <RequestStatusBadge status={request.status} />
            <PriorityBadge priority={request.priority} />
          </div>
          <div>
            <span className='text-textSecondary block text-xs uppercase'>For</span>
            {request.requester_name}
            {request.requester_kind !== 'employee'
              ? ` · ${REQUESTER_KIND_LABELS[request.requester_kind as 'contractor'] || ''}`
              : ''}
            {request.requester_company ? ` · ${request.requester_company}` : ''}
            {staff && request.requester_phone ? ` · ${request.requester_phone}` : ''}
          </div>
          <div>
            <span className='text-textSecondary block text-xs uppercase'>From</span>
            {roomName}
            {stationName ? ` · station ${stationName}` : ''}
          </div>
          <div>
            <span className='text-textSecondary block text-xs uppercase'>Sent</span>
            {when(request.submitted_at)}
          </div>
          {request.needed_by ? (
            <div>
              <span className='text-textSecondary block text-xs uppercase'>Needed by</span>
              {formatDate(request.needed_by)}
            </div>
          ) : null}
          {request.work_area ? (
            <div>
              <span className='text-textSecondary block text-xs uppercase'>Work area</span>
              {request.work_area}
            </div>
          ) : null}
          {request.notes ? (
            <div className='sm:col-span-2'>
              <span className='text-textSecondary block text-xs uppercase'>Notes</span>
              <p className='whitespace-pre-wrap'>{request.notes}</p>
            </div>
          ) : null}
          {request.employee_message ? (
            <div className='bg-muted rounded-md p-3 sm:col-span-2' data-employee-message>
              <span className='text-textSecondary block text-xs uppercase'>From the safety team</span>
              <p className='whitespace-pre-wrap'>{request.employee_message}</p>
            </div>
          ) : null}
          {request.denial_reason ? (
            <div className='sm:col-span-2'>
              <span className='text-textSecondary block text-xs uppercase'>Why it was denied</span>
              {request.denial_reason}
            </div>
          ) : null}
          {request.cancel_reason ? (
            <div className='sm:col-span-2'>
              <span className='text-textSecondary block text-xs uppercase'>Why it was cancelled</span>
              {request.cancel_reason}
            </div>
          ) : null}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className='text-lg'>Items</CardTitle>
        </CardHeader>
        <CardContent className='overflow-x-auto p-0'>
          <table className='w-full text-sm'>
            <thead className='text-textSecondary border-b text-left text-xs uppercase'>
              <tr>
                <th className='px-3 py-2'>Item</th>
                <th className='px-3 py-2 text-right'>Asked</th>
                <th className='px-3 py-2 text-right'>Approved</th>
                <th className='px-3 py-2 text-right'>Handed over</th>
                <th className='px-3 py-2'>Status</th>
              </tr>
            </thead>
            <tbody>
              {lines.map(line => (
                <tr key={line.id} className='border-b last:border-0' data-request-line-row={line.line_number}>
                  <td className='px-3 py-2'>
                    {lineLabel(line, names)}
                    {line.custom_description ? (
                      <span className='text-textSecondary block text-xs'>{line.custom_description}</span>
                    ) : null}
                    {line.status_note ? (
                      <span className='text-textSecondary block text-xs'>{line.status_note}</span>
                    ) : null}
                  </td>
                  <td className='px-3 py-2 text-right'>{formatQuantity(line.quantity_requested)}</td>
                  <td className='px-3 py-2 text-right'>
                    {['approved', 'fulfilled'].includes(line.status) || line.quantity_approved > 0
                      ? formatQuantity(line.quantity_approved)
                      : ''}
                  </td>
                  <td className='px-3 py-2 text-right' data-issued>
                    {line.quantity_issued > 0 ? formatQuantity(line.quantity_issued) : ''}
                  </td>
                  <td className='px-3 py-2'>
                    <RequestLineStatusBadge status={line.status} />
                    {line.expected_on ? (
                      <span className='text-textSecondary block text-xs'>Expected {formatDate(line.expected_on)}</span>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className='text-lg'>Timeline</CardTitle>
        </CardHeader>
        <CardContent>
          <ol className='flex flex-col gap-3 text-sm' data-request-timeline>
            {shownEvents.map(event => (
              <li key={event.id} className='border-l-2 pl-3' data-event={event.kind}>
                <span className='font-medium'>
                  {EVENT_LABELS[event.kind] || REQUEST_STATUS_LABELS[event.kind as RequestStatus] || event.kind}
                </span>
                <span className='text-textSecondary'>
                  {' · '}
                  {when(event.created_at)}
                  {staff && event.actor_user_id && userNames?.get(event.actor_user_id)
                    ? ` · ${userNames.get(event.actor_user_id)}`
                    : ''}
                </span>
                {event.message ? <p className='whitespace-pre-wrap'>{event.message}</p> : null}
                {staff && event.issue_id ? (
                  <Link href={'/supplies/issues/' + event.issue_id} className='text-primary text-xs underline'>
                    See the issue
                  </Link>
                ) : null}
              </li>
            ))}
          </ol>
        </CardContent>
      </Card>
    </div>
  )
}
