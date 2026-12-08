import type { Metadata } from 'next'
import Link from 'next/link'
import { Badge } from '@repo/ui/components/ui/badge'
import { Button } from '@repo/ui/components/ui/button'
import { Card, CardContent } from '@repo/ui/components/ui/card'

import { SupplyHeader, SupplyTabs } from '@/components/supplies/SupplyBadges'
import { companyWide } from '@/lib/forgeSupplyAccess'
import { listVendorItems, listVendors } from '@/lib/forgeSupplyPurchasing'
import { supplyPage } from '@/lib/forgeSupplyServer'

export const metadata: Metadata = { title: 'Supply vendors' }

/** Port slice 28c: the company's supply vendors, with how many items each sells. */
const VendorsPage = async () => {
  const page = await supplyPage()
  const [vendors, lines] = await Promise.all([listVendors(page.organizationId), listVendorItems(page.organizationId)])
  const canEdit = Boolean(page.rights.purchase) || companyWide(page.rights.manage)
  const itemCount = (vendorId: string) => lines.filter(line => line.vendor_id === vendorId).length

  const preferredCount = (vendorId: string) =>
    lines.filter(line => line.vendor_id === vendorId && line.preferred).length

  return (
    <div className='flex flex-col gap-6'>
      <SupplyHeader
        title='Vendors'
        description='Who the company buys safety supplies from, what each sells and at what price.'
      >
        {canEdit ? (
          <Button asChild>
            <Link href='/supplies/vendors/new'>Add a vendor</Link>
          </Button>
        ) : null}
      </SupplyHeader>
      <SupplyTabs active='vendors' canManage={page.canCatalog} />
      <Card>
        <CardContent className='overflow-x-auto p-0'>
          {vendors.length ? (
            <table className='w-full text-sm'>
              <thead className='text-textSecondary border-b text-left text-xs uppercase'>
                <tr>
                  <th className='px-3 py-2'>Vendor</th>
                  <th className='px-3 py-2'>Contact</th>
                  <th className='px-3 py-2'>Terms</th>
                  <th className='px-3 py-2'>Items</th>
                  <th className='px-3 py-2' />
                </tr>
              </thead>
              <tbody>
                {vendors.map(vendor => (
                  <tr key={vendor.id} className='border-b last:border-0' data-vendor-row={vendor.name}>
                    <td className='px-3 py-2'>
                      <Link href={'/supplies/vendors/' + vendor.id} className='font-medium hover:underline'>
                        {vendor.name}
                      </Link>
                      <span className='text-textSecondary block text-xs'>{vendor.vendor_number}</span>
                    </td>
                    <td className='px-3 py-2'>
                      {vendor.contact_name}
                      <span className='text-textSecondary block text-xs'>
                        {[vendor.phone, vendor.email].filter(Boolean).join(' · ')}
                      </span>
                    </td>
                    <td className='px-3 py-2'>{vendor.payment_terms}</td>
                    <td className='px-3 py-2'>
                      {itemCount(vendor.id)}
                      {preferredCount(vendor.id) ? (
                        <span className='text-textSecondary block text-xs'>
                          preferred for {preferredCount(vendor.id)}
                        </span>
                      ) : null}
                    </td>
                    <td className='px-3 py-2 text-right'>
                      {vendor.status === 'inactive' ? (
                        <Badge size='sm' className='bg-muted text-textSecondary'>
                          Inactive
                        </Badge>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className='text-textSecondary p-4 text-sm'>No vendors yet.</p>
          )}
        </CardContent>
      </Card>
    </div>
  )
}

export default VendorsPage
