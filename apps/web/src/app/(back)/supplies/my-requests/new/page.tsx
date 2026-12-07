import type { Metadata } from 'next'
import { redirect } from 'next/navigation'

import { RequestForm } from '@/components/supplies/RequestForm'
import { SupplyHeader } from '@/components/supplies/SupplyBadges'
import { itemsByRoom, requesterSession, requestRooms } from '@/lib/forgeSupplyRequests'

import { submitMyRequest } from '../../requestActions'

export const metadata: Metadata = { title: 'Request supplies' }

/** Port slice 28b: ask the safety team for PPE or supplies for yourself. Rooms at your location are listed first. */
const NewMyRequestPage = async () => {
  const who = await requesterSession()

  if (!who) redirect('/dashboard')
  if (!who.personnel) redirect('/supplies/my-requests')
  const home = who.personnel.locationId

  const rooms = (await requestRooms(who.organizationId)).sort(
    (a, b) => Number(b.location_id === home) - Number(a.location_id === home) || a.name.localeCompare(b.name)
  )

  const offered = await itemsByRoom(
    who.organizationId,
    rooms.map(room => room.id)
  )

  const homeRooms = rooms.filter(room => room.location_id === home)

  return (
    <div className='flex flex-col gap-6'>
      <SupplyHeader
        title='Request supplies'
        description='The safety team reviews your request and lets you know when it is ready.'
      />
      <RequestForm
        mode='self'
        rooms={rooms}
        itemsByRoom={offered}
        stockDisplay='availability'
        station={null}
        forName={who.personnel.name}
        initialRoomId={homeRooms.length === 1 ? homeRooms[0].id : undefined}
        submit={submitMyRequest}
        doneHref='/supplies/my-requests/'
      />
    </div>
  )
}

export default NewMyRequestPage
