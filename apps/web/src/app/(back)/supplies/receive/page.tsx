import type { Metadata } from 'next'
import { redirect } from 'next/navigation'

import { SupplyHeader } from '@/components/supplies/SupplyBadges'
import { ReceiveForm } from '@/components/supplies/StockForms'
import { supplyPage } from '@/lib/forgeSupplyServer'

import { stockFormData } from '../formData'

export const metadata: Metadata = { title: 'Receive supplies' }

const one = (value: unknown) => (typeof value === 'string' ? value : undefined)

/** Port slice 28: receive stock into a supply room (with lots, expiry and serial numbers where the item needs them). */
const ReceivePage = async ({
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
        title='Receive stock'
        description='Record supplies arriving in a supply room. Lot-tracked items need the lot number and, if they expire, the expiration date.'
      />
      <ReceiveForm data={data} initialRoomId={one(params.room)} initialItemId={one(params.item)} />
    </div>
  )
}

export default ReceivePage
