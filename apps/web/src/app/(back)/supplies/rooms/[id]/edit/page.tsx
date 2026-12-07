import type { Metadata } from 'next'
import { notFound } from 'next/navigation'

import RoomForm from '@/components/supplies/RoomForm'
import { SupplyHeader } from '@/components/supplies/SupplyBadges'
import { companyLocations, covers, listRooms, loadRoom, personnelChoices } from '@/lib/forgeSupplyAccess'
import { isUuid } from '@/lib/forgeSupplyRules'
import { supplyPage } from '@/lib/forgeSupplyServer'

export const metadata: Metadata = { title: 'Edit supply room' }

const EditRoomPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params
  const page = await supplyPage()
  const room = isUuid(id) ? await loadRoom(page.organizationId, id) : null

  if (!room || room.archived_at || !covers(page.rights.manage, room.location_id)) notFound()

  const [locations, rooms, people] = await Promise.all([
    companyLocations(page.organizationId),
    listRooms(page.organizationId, page.rights.manage),
    personnelChoices(page.organizationId)
  ])

  return (
    <div className='flex flex-col gap-6'>
      <SupplyHeader title={`Edit ${room.name}`} />
      <RoomForm
        roomId={room.id}
        initial={{
          location_id: room.location_id,
          parent_id: room.parent_id || '',
          code: room.code,
          name: room.name,
          kind: room.kind,
          custodian_personnel_id: room.custodian_personnel_id || '',
          notes: room.notes || ''
        }}
        locations={locations.filter(location => covers(page.rights.manage, location.id))}
        rooms={rooms}
        people={people}
      />
    </div>
  )
}

export default EditRoomPage
