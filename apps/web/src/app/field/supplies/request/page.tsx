import type { Metadata } from 'next'

import { submitMyRequest } from '@/app/(back)/supplies/requestActions'
import { FieldNotAllowed, FieldScreenHeader } from '@/components/field/ops/FieldBits'
import OnlineOnly from '@/components/field/offline/OnlineOnly'
import { RequestForm } from '@/components/supplies/RequestForm'
import { fieldPlace } from '@/lib/forgeFieldOpsRules'
import { fieldPage } from '@/lib/forgeField'
import { itemsByRoom, requesterSession, requestRooms } from '@/lib/forgeSupplyRequests'

export const metadata: Metadata = { title: 'Request supplies' }

/** Field slice F6: ask the safety team for PPE or supplies for yourself (slice 28b). Rooms at your location come first. */
const FieldSupplyRequest = async () => {
  const session = await fieldPage()
  const who = await requesterSession()

  if (!who) return <FieldNotAllowed title='Request supplies'>You don&apos;t have permission to request supplies.</FieldNotAllowed>
  if (!who.personnel) return <FieldNotAllowed title='Request supplies'>Your login isn&apos;t linked to a personnel record. Ask your administrator to link it.</FieldNotAllowed>

  // The Field app's chosen location first, then the person's own.
  const home = fieldPlace(session.locationId, session.locations) || who.personnel.locationId
  const rooms = (await requestRooms(who.organizationId)).sort((a, b) => Number(b.location_id === home) - Number(a.location_id === home) || a.name.localeCompare(b.name))

  const offered = await itemsByRoom(
    who.organizationId,
    rooms.map(room => room.id)
  )

  const homeRooms = rooms.filter(room => room.location_id === home)

  return (
    <div className='flex flex-col gap-4'>
      <FieldScreenHeader title='Request supplies' back={{ href: '/field/supplies', label: 'Safety supplies' }} description='The safety team reviews your request and lets you know when it is ready.' />
      <OnlineOnly reason='supplies'>
        <RequestForm
          mode='self'
          rooms={rooms}
          itemsByRoom={offered}
          stockDisplay='availability'
          station={null}
          forName={who.personnel.name}
          initialRoomId={homeRooms.length === 1 ? homeRooms[0].id : undefined}
          submit={submitMyRequest}
          doneHref='/field/supplies?requested='
        />
      </OnlineOnly>
    </div>
  )
}

export default FieldSupplyRequest
