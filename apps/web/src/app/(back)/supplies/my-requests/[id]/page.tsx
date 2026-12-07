import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'

import { CancelMyRequestButton } from '@/components/supplies/RequestActions'
import { RequestDetailView } from '@/components/supplies/RequestDetailView'
import { SupplyHeader } from '@/components/supplies/SupplyBadges'
import { companyTimeZone, nameMaps } from '@/lib/forgeSupplyAccess'
import { loadStation, requestDetail, requesterSession } from '@/lib/forgeSupplyRequests'
import { isOpenRequest, isUuid } from '@/lib/forgeSupplyRules'

export const metadata: Metadata = { title: 'My supply request' }

/** Port slice 28b: one of your own requests, with what happened to each item, and a way to cancel it while open. */
const MyRequestPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params
  const who = await requesterSession()

  if (!who) redirect('/dashboard')
  if (!who.personnel || !isUuid(id)) notFound()
  const detail = await requestDetail(who.organizationId, id)

  if (!detail || detail.request.personnel_id !== who.personnel.id) notFound()
  const { request } = detail

  const [timeZone, names, station] = await Promise.all([
    companyTimeZone(who.organizationId),
    nameMaps(who.organizationId),
    request.station_id ? loadStation(who.organizationId, request.station_id) : null
  ])

  return (
    <div className='flex flex-col gap-6'>
      <SupplyHeader title={`Request ${request.request_number}`}>
        {isOpenRequest(request.status) ? <CancelMyRequestButton requestId={request.id} /> : null}
        <Link href='/supplies/my-requests' className='text-primary self-center text-sm underline'>
          My requests
        </Link>
      </SupplyHeader>
      <RequestDetailView
        detail={detail}
        names={names}
        roomName={names.rooms.get(request.supply_location_id) || 'Supply room'}
        stationName={station?.name || null}
        timeZone={timeZone}
        staff={false}
      />
    </div>
  )
}

export default MyRequestPage
