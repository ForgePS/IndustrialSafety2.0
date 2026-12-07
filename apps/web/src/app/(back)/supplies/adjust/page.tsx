import type { Metadata } from 'next'
import { redirect } from 'next/navigation'

import { SupplyHeader } from '@/components/supplies/SupplyBadges'
import { AdjustForm } from '@/components/supplies/StockForms'
import { supplyPage } from '@/lib/forgeSupplyServer'

import { stockFormData } from '../formData'

export const metadata: Metadata = { title: 'Adjust stock' }

const one = (value: unknown) => (typeof value === 'string' ? value : undefined)

/** Port slice 28: set the quantity actually on hand after a count or a correction, with a reason. */
const AdjustPage = async ({
  searchParams
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) => {
  const params = await searchParams
  const page = await supplyPage()

  if (!page.rights.stock) redirect('/supplies')
  const data = await stockFormData(page.organizationId, page.rights, 'stock')

  return (
    <div className='flex flex-col gap-6'>
      <SupplyHeader
        title='Adjust stock'
        description='Correct what is recorded to what is on the shelf. The change and the reason are kept in the movements.'
      />
      <AdjustForm data={data} initialRoomId={one(params.room)} initialItemId={one(params.item)} />
    </div>
  )
}

export default AdjustPage
