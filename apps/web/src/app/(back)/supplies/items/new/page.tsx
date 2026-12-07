import type { Metadata } from 'next'
import { redirect } from 'next/navigation'

import ItemForm from '@/components/supplies/ItemForm'
import { SupplyHeader } from '@/components/supplies/SupplyBadges'
import { courseChoices, listCategories, listRooms } from '@/lib/forgeSupplyAccess'
import { supplyPage } from '@/lib/forgeSupplyServer'

import { itemFormValues } from '../itemValues'

export const metadata: Metadata = { title: 'Add supply item' }

/** Port slice 28: add an item to the catalog (company-wide supplies managers). */
const NewItemPage = async () => {
  const page = await supplyPage()

  if (!page.canCatalog) redirect('/supplies/items')

  const [categories, rooms, courses] = await Promise.all([
    listCategories(page.organizationId),
    listRooms(page.organizationId, page.grant),
    courseChoices(page.organizationId)
  ])

  return (
    <div className='flex flex-col gap-6'>
      <SupplyHeader title='Add item' description='A supply or piece of PPE kept in stock.' />
      <ItemForm
        initial={itemFormValues(null)}
        categories={categories}
        rooms={rooms}
        courses={courses}
        trackingLocked={false}
      />
    </div>
  )
}

export default NewItemPage
