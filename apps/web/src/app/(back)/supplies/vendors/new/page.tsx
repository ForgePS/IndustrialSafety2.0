import type { Metadata } from 'next'
import { redirect } from 'next/navigation'

import { VendorForm } from '@/components/supplies/PurchasingForms'
import { SupplyHeader } from '@/components/supplies/SupplyBadges'
import { companyWide } from '@/lib/forgeSupplyAccess'
import { supplyPage } from '@/lib/forgeSupplyServer'

export const metadata: Metadata = { title: 'Add a vendor' }

const BLANK_VENDOR = {
  name: '',
  account_number: '',
  contact_name: '',
  phone: '',
  email: '',
  website: '',
  address_line1: '',
  address_line2: '',
  city: '',
  region: '',
  postal_code: '',
  country: '',
  payment_terms: '',
  shipping_terms: '',
  notes: '',
  status: 'active'
}

const NewVendorPage = async () => {
  const page = await supplyPage()

  if (!page.rights.purchase && !companyWide(page.rights.manage)) redirect('/supplies/vendors')

  return (
    <div className='flex flex-col gap-6'>
      <SupplyHeader title='Add a vendor' />
      <VendorForm initial={BLANK_VENDOR} />
    </div>
  )
}

export default NewVendorPage
