import type { Metadata } from 'next'
import { notFound, redirect } from 'next/navigation'

import { VendorForm } from '@/components/supplies/PurchasingForms'
import { SupplyHeader } from '@/components/supplies/SupplyBadges'
import { companyWide } from '@/lib/forgeSupplyAccess'
import { loadVendor } from '@/lib/forgeSupplyPurchasing'
import { isUuid } from '@/lib/forgeSupplyRules'
import { supplyPage } from '@/lib/forgeSupplyServer'

export const metadata: Metadata = { title: 'Edit vendor' }

const EditVendorPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params
  const page = await supplyPage()

  if (!isUuid(id)) notFound()
  const vendor = await loadVendor(page.organizationId, id)

  if (!vendor) notFound()
  if (!page.rights.purchase && !companyWide(page.rights.manage)) redirect('/supplies/vendors/' + vendor.id)

  const values = Object.entries(vendor)
    .filter(([key]) => !['id', 'vendor_number', 'created_at'].includes(key))
    .map(([key, value]) => [key, value || ''])

  return (
    <div className='flex flex-col gap-6'>
      <SupplyHeader title={`Edit ${vendor.name}`} />
      <VendorForm vendorId={vendor.id} initial={Object.fromEntries(values) as any} />
    </div>
  )
}

export default EditVendorPage
