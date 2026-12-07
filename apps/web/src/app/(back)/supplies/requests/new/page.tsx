import type { Metadata } from 'next'
import { redirect } from 'next/navigation'

import { RequestForm } from '@/components/supplies/RequestForm'
import { SupplyHeader } from '@/components/supplies/SupplyBadges'
import { covers, personnelChoices } from '@/lib/forgeSupplyAccess'
import { itemsByRoom, requestRooms } from '@/lib/forgeSupplyRequests'
import { supplyPage } from '@/lib/forgeSupplyServer'

import { createRequest } from '../../requestActions'

export const metadata: Metadata = { title: 'Take a supply request' }

/** Port slice 28b: the supplies team records a request for someone (a phone call, someone at the counter). */
const NewRequestPage = async () => {
  const page = await supplyPage()

  if (!page.rights.issue) redirect('/supplies/requests')
  const rooms = (await requestRooms(page.organizationId)).filter(room => covers(page.rights.issue, room.location_id))

  const [offered, people] = await Promise.all([
    itemsByRoom(
      page.organizationId,
      rooms.map(room => room.id)
    ),
    personnelChoices(page.organizationId)
  ])

  return (
    <div className='flex flex-col gap-6'>
      <SupplyHeader
        title='Take a request'
        description='Record a request for an employee, a contractor or a visitor. It then goes through review like any other.'
      />
      <RequestForm
        mode='staff'
        rooms={rooms}
        itemsByRoom={offered}
        stockDisplay='exact'
        station={null}
        people={people.map(person => ({ id: person.id, name: person.name, employee_number: person.employee_number }))}
        submit={createRequest}
        doneHref='/supplies/requests/'
      />
    </div>
  )
}

export default NewRequestPage
