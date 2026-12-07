import type { Metadata } from 'next'
import { notFound, redirect } from 'next/navigation'
import { createServiceRoleClient } from '@repo/supabase/server'

import ItemForm from '@/components/supplies/ItemForm'
import { SupplyHeader } from '@/components/supplies/SupplyBadges'
import { courseChoices, listCategories, listRooms, loadItem } from '@/lib/forgeSupplyAccess'
import { isUuid } from '@/lib/forgeSupplyRules'
import { supplyPage } from '@/lib/forgeSupplyServer'

import { itemFormValues } from '../../itemValues'

export const metadata: Metadata = { title: 'Edit supply item' }

const EditItemPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params
  const page = await supplyPage()

  if (!page.canCatalog) redirect('/supplies/items/' + id)
  const item = isUuid(id) ? await loadItem(page.organizationId, id) : null

  if (!item || item.archived_at) notFound()

  const [categories, rooms, courses, moved] = await Promise.all([
    listCategories(page.organizationId),
    listRooms(page.organizationId, page.grant),
    courseChoices(page.organizationId),
    (createServiceRoleClient() as any).from('forge_supply_movements').select('id').eq('item_id', item.id).limit(1)
  ])

  return (
    <div className='flex flex-col gap-6'>
      <SupplyHeader title={`Edit ${item.name}`} description={item.item_number} />
      <ItemForm
        itemId={item.id}
        initial={itemFormValues(item)}
        categories={categories}
        rooms={rooms}
        courses={courses}
        trackingLocked={Boolean(moved.data?.length)}
      />
    </div>
  )
}

export default EditItemPage
