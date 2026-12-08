import type { Metadata } from 'next'
import { redirect } from 'next/navigation'

import { newContent } from '@/components/supplies/formLines'
import { KitForm } from '@/components/supplies/KitForms'
import { SupplyHeader } from '@/components/supplies/SupplyBadges'
import { nameMaps } from '@/lib/forgeSupplyAccess'
import { supplyPage } from '@/lib/forgeSupplyServer'

import { itemChoices, roomChoices } from '../../purchasingData'

export const metadata: Metadata = { title: 'New kit' }

const NewKitPage = async () => {
  const page = await supplyPage()

  if (!page.rights.manage) redirect('/supplies/kits')
  const names = await nameMaps(page.organizationId)

  const [rooms, items] = await Promise.all([
    roomChoices(page.organizationId, page.rights.manage, names),
    itemChoices(page.organizationId)
  ])

  return (
    <div className='flex flex-col gap-6'>
      <SupplyHeader title='New kit' description='A kit is restocked from its supply room. List what should be in it.' />
      <KitForm
        initial={{
          name: '',
          kit_type: 'first_aid',
          supply_location_id: rooms.length === 1 ? rooms[0].id : '',
          placement: '',
          check_interval_days: '30',
          notes: '',
          contents: [newContent()]
        }}
        rooms={rooms}
        items={items}
      />
    </div>
  )
}

export default NewKitPage
