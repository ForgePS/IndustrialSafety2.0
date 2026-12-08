import type { Metadata } from 'next'
import { redirect } from 'next/navigation'

import { RecallForm } from '@/components/supplies/RecallForms'
import { SupplyHeader } from '@/components/supplies/SupplyBadges'
import { listItems } from '@/lib/forgeSupplyAccess'
import { supplyPage } from '@/lib/forgeSupplyServer'

export const metadata: Metadata = { title: 'New recall' }

const NewRecallPage = async () => {
  const page = await supplyPage()

  if (!page.rights.manage) redirect('/supplies/recalls')
  const items = await listItems(page.organizationId)

  return (
    <div className='flex flex-col gap-6'>
      <SupplyHeader
        title='New recall'
        description='Saving it looks for the recalled lots and serial numbers in stock and with people. Leave both blank when every one of the item is recalled.'
      />
      <RecallForm
        initial={{
          title: '',
          manufacturer: '',
          reference: '',
          notice_date: '',
          item_id: '',
          model: '',
          lot_numbers: '',
          serial_numbers: '',
          description: '',
          action_required: ''
        }}
        items={items.map(item => ({ id: item.id, name: item.name, item_number: item.item_number }))}
      />
    </div>
  )
}

export default NewRecallPage
