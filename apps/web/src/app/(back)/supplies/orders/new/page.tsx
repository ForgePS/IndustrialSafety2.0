import type { Metadata } from 'next'
import { redirect } from 'next/navigation'

import { newLine } from '@/components/supplies/formLines'
import { OrderForm } from '@/components/supplies/PurchasingForms'
import { SupplyHeader } from '@/components/supplies/SupplyBadges'
import { supplyPage } from '@/lib/forgeSupplyServer'

import { orderFormData } from '../orderFormData'

export const metadata: Metadata = { title: 'New purchase order' }

const NewOrderPage = async ({
  searchParams
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) => {
  const params = await searchParams
  const page = await supplyPage()

  if (!page.rights.purchase) redirect('/supplies/orders')
  const data = await orderFormData(page)

  const vendorId =
    typeof params.vendor === 'string' && data.vendors.some(vendor => vendor.id === params.vendor) ? params.vendor : ''

  return (
    <div className='flex flex-col gap-6'>
      <SupplyHeader
        title='New purchase order'
        description='Saved as a draft. Approve and mark it ordered when it goes to the vendor.'
      />
      <OrderForm
        initial={{
          vendor_id: vendorId,
          supply_location_id: data.rooms.length === 1 ? data.rooms[0].id : '',
          expected_on: '',
          vendor_reference: '',
          notes: '',
          tax: '',
          shipping: '',
          lines: [newLine()]
        }}
        {...data}
      />
    </div>
  )
}

export default NewOrderPage
