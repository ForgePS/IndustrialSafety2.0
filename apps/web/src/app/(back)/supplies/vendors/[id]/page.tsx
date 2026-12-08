import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { Badge } from '@repo/ui/components/ui/badge'
import { Button } from '@repo/ui/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@repo/ui/components/ui/card'

import { RemoveVendorItemButton, VendorItemDialog } from '@/components/supplies/PurchasingForms'
import { Fact, PoStatusBadge, SupplyHeader, SupplyTabs } from '@/components/supplies/SupplyBadges'
import { companyWide, nameMaps } from '@/lib/forgeSupplyAccess'
import { listOrders, listVendorItems, loadVendor } from '@/lib/forgeSupplyPurchasing'
import { formatDate, formatMoney, formatQuantity, isUuid } from '@/lib/forgeSupplyRules'
import { supplyPage } from '@/lib/forgeSupplyServer'

import { itemChoices, itemLabel } from '../../purchasingData'

export const metadata: Metadata = { title: 'Vendor' }

/** Port slice 28c: one vendor: contact and terms, the items they sell (price, pack, lead time, preferred) and their orders. */
const VendorPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params
  const page = await supplyPage()

  if (!isUuid(id)) notFound()
  const vendor = await loadVendor(page.organizationId, id)

  if (!vendor) notFound()
  const canEdit = Boolean(page.rights.purchase) || companyWide(page.rights.manage)

  const [lines, orders, names, items] = await Promise.all([
    listVendorItems(page.organizationId, { vendorId: vendor.id }),
    listOrders(page.organizationId, page.grant, { vendorId: vendor.id }),
    nameMaps(page.organizationId),
    canEdit ? itemChoices(page.organizationId) : Promise.resolve([])
  ])

  const address = [
    vendor.address_line1,
    vendor.address_line2,
    [vendor.city, vendor.region, vendor.postal_code].filter(Boolean).join(' '),
    vendor.country
  ]
    .filter(Boolean)
    .join(', ')

  return (
    <div className='flex flex-col gap-6'>
      <SupplyHeader title={vendor.name} description={vendor.vendor_number}>
        {canEdit ? (
          <>
            {vendor.status === 'active' && page.rights.purchase ? (
              <Button asChild>
                <Link href={'/supplies/orders/new?vendor=' + vendor.id}>New order</Link>
              </Button>
            ) : null}
            <Button asChild variant='outline'>
              <Link href={'/supplies/vendors/' + vendor.id + '/edit'}>Edit</Link>
            </Button>
          </>
        ) : null}
      </SupplyHeader>
      <SupplyTabs active='vendors' canManage={page.canCatalog} />
      <Card>
        <CardContent className='pt-6'>
          <dl className='grid gap-4 sm:grid-cols-3' data-vendor-details>
            <Fact label='Status'>
              {vendor.status === 'inactive' ? (
                <Badge size='sm' className='bg-muted text-textSecondary'>
                  Inactive
                </Badge>
              ) : (
                'Active'
              )}
            </Fact>
            <Fact label='Our account'>{vendor.account_number}</Fact>
            <Fact label='Contact'>{vendor.contact_name}</Fact>
            <Fact label='Phone'>{vendor.phone}</Fact>
            <Fact label='Email'>
              {vendor.email ? (
                <a href={'mailto:' + vendor.email} className='text-primary hover:underline'>
                  {vendor.email}
                </a>
              ) : null}
            </Fact>
            <Fact label='Website'>{vendor.website}</Fact>
            <Fact label='Payment terms'>{vendor.payment_terms}</Fact>
            <Fact label='Shipping terms'>{vendor.shipping_terms}</Fact>
            <Fact label='Address'>{address}</Fact>
          </dl>
          {vendor.notes ? <p className='mt-4 whitespace-pre-wrap text-sm'>{vendor.notes}</p> : null}
        </CardContent>
      </Card>
      <Card>
        <CardHeader className='flex flex-row items-center justify-between gap-2'>
          <CardTitle className='text-lg'>What they sell</CardTitle>
          {canEdit ? <VendorItemDialog vendorId={vendor.id} items={items} /> : null}
        </CardHeader>
        <CardContent className='overflow-x-auto p-0'>
          {lines.length ? (
            <table className='w-full text-sm'>
              <thead className='text-textSecondary border-b text-left text-xs uppercase'>
                <tr>
                  <th className='px-3 py-2'>Item</th>
                  <th className='px-3 py-2'>Part number</th>
                  <th className='px-3 py-2'>Price</th>
                  <th className='px-3 py-2'>Pack · minimum</th>
                  <th className='px-3 py-2'>Lead time</th>
                  <th className='px-3 py-2'>Last bought</th>
                  <th className='px-3 py-2' />
                </tr>
              </thead>
              <tbody>
                {lines.map(line => {
                  const name = itemLabel(names, line.item_id, line.variant_id)

                  return (
                    <tr
                      key={line.id}
                      className='border-b last:border-0'
                      data-vendor-item={names.items.get(line.item_id)?.name}
                    >
                      <td className='px-3 py-2'>
                        <Link href={'/supplies/items/' + line.item_id} className='hover:underline'>
                          {name}
                        </Link>
                        {line.preferred ? (
                          <Badge size='sm' className='bg-primary/15 text-primary ml-2' data-preferred>
                            Preferred
                          </Badge>
                        ) : null}
                      </td>
                      <td className='px-3 py-2'>{line.vendor_part_number}</td>
                      <td className='px-3 py-2'>{formatMoney(line.unit_cost)}</td>
                      <td className='px-3 py-2'>
                        {[
                          line.package_size ? `packs of ${formatQuantity(line.package_size)}` : '',
                          line.minimum_order ? `min ${formatQuantity(line.minimum_order)}` : ''
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </td>
                      <td className='px-3 py-2'>{line.lead_time_days !== null ? `${line.lead_time_days} days` : ''}</td>
                      <td className='px-3 py-2'>
                        {line.last_purchased_on
                          ? `${formatDate(line.last_purchased_on)} at ${formatMoney(line.last_cost)}`
                          : ''}
                      </td>
                      <td className='whitespace-nowrap px-3 py-2 text-right'>
                        {canEdit ? (
                          <div className='flex justify-end gap-1'>
                            <VendorItemDialog vendorId={vendor.id} items={items} line={line} itemName={name} />
                            <RemoveVendorItemButton id={line.id} name={name} />
                          </div>
                        ) : null}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          ) : (
            <p className='text-textSecondary p-4 text-sm'>No items listed yet.</p>
          )}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle className='text-lg'>Orders</CardTitle>
        </CardHeader>
        <CardContent className='overflow-x-auto p-0'>
          {orders.length ? (
            <table className='w-full text-sm'>
              <tbody>
                {orders.slice(0, 25).map(order => (
                  <tr key={order.id} className='border-b last:border-0'>
                    <td className='px-3 py-2'>
                      <Link href={'/supplies/orders/' + order.id} className='font-medium hover:underline'>
                        {order.po_number}
                      </Link>
                    </td>
                    <td className='px-3 py-2'>{names.rooms.get(order.supply_location_id)}</td>
                    <td className='px-3 py-2'>{formatDate(order.order_date || order.created_at)}</td>
                    <td className='px-3 py-2'>{formatMoney(order.total)}</td>
                    <td className='px-3 py-2'>
                      <PoStatusBadge status={order.status} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className='text-textSecondary p-4 text-sm'>No orders yet.</p>
          )}
        </CardContent>
      </Card>
    </div>
  )
}

export default VendorPage
