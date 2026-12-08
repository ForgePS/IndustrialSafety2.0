import type { Metadata } from 'next'
import { notFound, redirect } from 'next/navigation'

import { newContent } from '@/components/supplies/formLines'
import { KitForm } from '@/components/supplies/KitForms'
import { SupplyHeader } from '@/components/supplies/SupplyBadges'
import { covers, nameMaps } from '@/lib/forgeSupplyAccess'
import { kitContents, loadKit } from '@/lib/forgeSupplyPurchasing'
import { formatQuantity, isUuid } from '@/lib/forgeSupplyRules'
import { supplyPage } from '@/lib/forgeSupplyServer'

import { itemChoices, roomChoices } from '../../../purchasingData'

export const metadata: Metadata = { title: 'Edit kit' }

const EditKitPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params
  const page = await supplyPage()

  if (!isUuid(id)) notFound()
  const kit = await loadKit(page.organizationId, id)

  if (!kit || !covers(page.grant, kit.location_id)) notFound()
  if (kit.status === 'archived' || !covers(page.rights.manage, kit.location_id)) redirect('/supplies/kits/' + kit.id)
  const names = await nameMaps(page.organizationId)

  const [rooms, items, contents] = await Promise.all([
    roomChoices(page.organizationId, page.rights.manage, names),
    itemChoices(page.organizationId),
    kitContents([kit.id])
  ])

  return (
    <div className='flex flex-col gap-6'>
      <SupplyHeader title={`Edit ${kit.name}`} description={kit.kit_number} />
      <KitForm
        kitId={kit.id}
        initial={{
          name: kit.name,
          kit_type: kit.kit_type,
          supply_location_id: kit.supply_location_id,
          placement: kit.placement || '',
          check_interval_days: kit.check_interval_days ? String(kit.check_interval_days) : '',
          notes: kit.notes || '',
          contents: (contents.get(kit.id) || []).map(content =>
            newContent({
              item_id: content.item_id,
              variant_id: content.variant_id || '',
              expected_quantity: formatQuantity(content.expected_quantity)
            })
          )
        }}
        rooms={rooms}
        items={items}
      />
    </div>
  )
}

export default EditKitPage
