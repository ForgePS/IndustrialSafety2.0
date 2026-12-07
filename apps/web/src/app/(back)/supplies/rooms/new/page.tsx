import type { Metadata } from 'next'
import { redirect } from 'next/navigation'

import RoomForm from '@/components/supplies/RoomForm'
import { SupplyHeader } from '@/components/supplies/SupplyBadges'
import { companyLocations, covers, listRooms, personnelChoices } from '@/lib/forgeSupplyAccess'
import { supplyPage } from '@/lib/forgeSupplyServer'

export const metadata: Metadata = { title: 'Add supply room' }

const NewRoomPage = async ({
  searchParams
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) => {
  const params = await searchParams
  const page = await supplyPage()

  if (!page.rights.manage) redirect('/supplies/rooms')

  const [locations, rooms, people] = await Promise.all([
    companyLocations(page.organizationId),
    listRooms(page.organizationId, page.rights.manage),
    personnelChoices(page.organizationId)
  ])

  const allowed = locations.filter(location => covers(page.rights.manage, location.id))

  const chosen =
    typeof params.location === 'string' && allowed.some(location => location.id === params.location)
      ? params.location
      : allowed.length === 1
        ? allowed[0].id
        : ''

  return (
    <div className='flex flex-col gap-6'>
      <SupplyHeader title='Add supply room' />
      <RoomForm
        initial={{
          location_id: chosen,
          parent_id: '',
          code: '',
          name: '',
          kind: 'supply_room',
          custodian_personnel_id: '',
          notes: ''
        }}
        locations={allowed}
        rooms={rooms}
        people={people}
      />
    </div>
  )
}

export default NewRoomPage
