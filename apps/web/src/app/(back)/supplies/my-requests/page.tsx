import type { Metadata } from 'next'
import Link from 'next/link'
import { redirect } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { Card, CardContent } from '@repo/ui/components/ui/card'

import { RequestStatusBadge, SupplyHeader } from '@/components/supplies/SupplyBadges'
import { companyTimeZone, nameMaps } from '@/lib/forgeSupplyAccess'
import { lineLabel, linesForRequests, listPersonRequests, requesterSession } from '@/lib/forgeSupplyRequests'
import { formatQuantity } from '@/lib/forgeSupplyRules'

export const metadata: Metadata = { title: 'My supply requests' }

/** Port slice 28b: the requests a person made for themselves (in the app or at a station), newest first. */
const MyRequestsPage = async () => {
  const who = await requesterSession()

  if (!who) redirect('/dashboard')

  if (!who.personnel)
    return (
      <div className='flex flex-col gap-6'>
        <SupplyHeader title='My supply requests' />
        <p className='text-textSecondary text-sm' data-not-linked>
          Your login isn&apos;t linked to a personnel record, so you can&apos;t request supplies yet. Ask your
          administrator to link it.
        </p>
      </div>
    )

  const [timeZone, requests, names] = await Promise.all([
    companyTimeZone(who.organizationId),
    listPersonRequests(who.organizationId, who.personnel.id),
    nameMaps(who.organizationId)
  ])

  const lines = await linesForRequests(requests.map(request => request.id))

  return (
    <div className='flex flex-col gap-6'>
      <SupplyHeader
        title='My supply requests'
        description='PPE and safety supplies you have asked for, and where each request is.'
      >
        <Button asChild>
          <Link href='/supplies/my-requests/new'>Request supplies</Link>
        </Button>
      </SupplyHeader>
      <Card>
        <CardContent className='flex flex-col p-0'>
          {requests.length ? (
            requests.map(request => (
              <Link
                key={request.id}
                href={'/supplies/my-requests/' + request.id}
                className='hover:bg-muted flex flex-wrap items-start justify-between gap-2 border-b p-3 text-sm last:border-0'
                data-my-request={request.request_number}
              >
                <span>
                  <span className='font-medium'>{request.request_number}</span>
                  <span className='text-textSecondary'>
                    {' · '}
                    {new Date(request.submitted_at).toLocaleString('en-US', {
                      timeZone,
                      dateStyle: 'medium',
                      timeStyle: 'short'
                    })}
                  </span>
                  <span className='block'>
                    {(lines.get(request.id) || [])
                      .map(line => `${formatQuantity(line.quantity_requested)} × ${lineLabel(line, names)}`)
                      .join(', ')}
                  </span>
                </span>
                <RequestStatusBadge status={request.status} />
              </Link>
            ))
          ) : (
            <p className='text-textSecondary p-4 text-sm'>You haven&apos;t requested anything yet.</p>
          )}
        </CardContent>
      </Card>
    </div>
  )
}

export default MyRequestsPage
