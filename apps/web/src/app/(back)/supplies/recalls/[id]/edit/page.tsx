import type { Metadata } from 'next'
import { notFound, redirect } from 'next/navigation'

import { RecallForm } from '@/components/supplies/RecallForms'
import { SupplyHeader } from '@/components/supplies/SupplyBadges'
import { listItems } from '@/lib/forgeSupplyAccess'
import { loadRecall } from '@/lib/forgeSupplyPurchasing'
import { isUuid } from '@/lib/forgeSupplyRules'
import { supplyPage } from '@/lib/forgeSupplyServer'

export const metadata: Metadata = { title: 'Edit recall' }

const EditRecallPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params
  const page = await supplyPage()

  if (!isUuid(id)) notFound()
  const recall = await loadRecall(page.organizationId, id)

  if (!recall) notFound()
  if (!page.rights.manage || recall.status !== 'open') redirect('/supplies/recalls/' + recall.id)
  const items = await listItems(page.organizationId)

  return (
    <div className='flex flex-col gap-6'>
      <SupplyHeader
        title={`Edit ${recall.recall_number}`}
        description='Saving does not look again; use Look again on the recall after changing lots or serial numbers.'
      />
      <RecallForm
        recallId={recall.id}
        initial={{
          title: recall.title,
          manufacturer: recall.manufacturer || '',
          reference: recall.reference || '',
          notice_date: recall.notice_date || '',
          item_id: recall.item_id,
          model: recall.model || '',
          lot_numbers: recall.lot_numbers.join('\n'),
          serial_numbers: recall.serial_numbers.join('\n'),
          description: recall.description || '',
          action_required: recall.action_required || ''
        }}
        items={items.map(item => ({ id: item.id, name: item.name, item_number: item.item_number }))}
      />
    </div>
  )
}

export default EditRecallPage
