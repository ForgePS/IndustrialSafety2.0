import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'

import { RequestTeamActions } from '@/components/supplies/RequestActions'
import { RequestDetailView } from '@/components/supplies/RequestDetailView'
import { SupplyHeader } from '@/components/supplies/SupplyBadges'
import { companyTimeZone, covers, nameMaps, userNames } from '@/lib/forgeSupplyAccess'
import { supplyTeamAt } from '@/lib/forgeSupplyNotify'
import { lineLabel, loadStation, requestDetail } from '@/lib/forgeSupplyRequests'
import { isUuid } from '@/lib/forgeSupplyRules'
import { supplyPage } from '@/lib/forgeSupplyServer'

export const metadata: Metadata = { title: 'Supply request' }

/** Port slice 28b: one request, its items and timeline, and what the supplies team can do next. */
const RequestPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params
  const page = await supplyPage()

  if (!isUuid(id)) notFound()
  const detail = await requestDetail(page.organizationId, id)

  if (!detail || !covers(page.grant, detail.request.location_id)) notFound()
  const { request } = detail
  const canAct = covers(page.rights.issue, request.location_id)

  const [timeZone, names, station, teamIds] = await Promise.all([
    companyTimeZone(page.organizationId),
    nameMaps(page.organizationId),
    request.station_id ? loadStation(page.organizationId, request.station_id) : null,
    canAct ? supplyTeamAt(page.organizationId, request.location_id) : Promise.resolve([] as string[])
  ])

  const users = await userNames([
    ...teamIds,
    ...detail.events.map(event => event.actor_user_id || ''),
    request.assigned_user_id || ''
  ])

  return (
    <div className='flex flex-col gap-6'>
      <SupplyHeader
        title={`Request ${request.request_number}`}
        description={
          request.assigned_user_id
            ? `Handled by ${users.get(request.assigned_user_id) || 'someone'}.`
            : 'Nobody is handling it yet.'
        }
      >
        <Link href='/supplies/requests' className='text-primary self-center text-sm underline'>
          All requests
        </Link>
      </SupplyHeader>
      {canAct ? (
        <RequestTeamActions
          requestId={request.id}
          status={request.status}
          lines={detail.lines
            .filter(line => !['denied', 'cancelled', 'fulfilled'].includes(line.status))
            .map(line => ({
              id: line.id,
              line_number: line.line_number,
              label: lineLabel(line, names),
              quantity_requested: line.quantity_requested,
              status: line.status
            }))}
          team={teamIds
            .map(userId => ({ id: userId, name: users.get(userId) || 'Someone' }))
            .sort((a, b) => a.name.localeCompare(b.name))}
          assignedUserId={request.assigned_user_id}
        />
      ) : null}
      <RequestDetailView
        detail={detail}
        names={names}
        roomName={names.rooms.get(request.supply_location_id) || 'Supply room'}
        stationName={station?.name || null}
        timeZone={timeZone}
        staff
        userNames={users}
      />
    </div>
  )
}

export default RequestPage
