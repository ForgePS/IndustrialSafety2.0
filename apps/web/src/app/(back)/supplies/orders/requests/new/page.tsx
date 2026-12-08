import type { Metadata } from 'next'
import { redirect } from 'next/navigation'

import { PurchaseRequestForm } from '@/components/supplies/PurchasingForms'
import { SupplyHeader } from '@/components/supplies/SupplyBadges'
import { loadSupplySettings, nameMaps } from '@/lib/forgeSupplyAccess'
import type { Grant } from '@/lib/forgeSupplyAccess'
import { listVendors } from '@/lib/forgeSupplyPurchasing'
import { supplyPage } from '@/lib/forgeSupplyServer'

import { itemChoices, roomChoices } from '../../../purchasingData'

export const metadata: Metadata = { title: 'New purchase request' }

/** Both grants together: a request may be raised where the person stocks or buys. */
const either = (first: Grant | null, second: Grant | null): Grant | null =>
  !first
    ? second
    : !second
      ? first
      : first.locations === null || second.locations === null
        ? { locations: null }
        : { locations: [...new Set([...first.locations, ...second.locations])] }

const NewPurchaseRequestPage = async () => {
  const page = await supplyPage()
  const settings = await loadSupplySettings(page.organizationId)
  const grant = either(page.rights.stock, page.rights.purchase)

  if (!settings.enable_purchase_requests || !grant) redirect('/supplies/orders')
  const names = await nameMaps(page.organizationId)

  const [rooms, vendors, items] = await Promise.all([
    roomChoices(page.organizationId, grant, names),
    listVendors(page.organizationId, { activeOnly: true }),
    itemChoices(page.organizationId)
  ])

  return (
    <div className='flex flex-col gap-6'>
      <SupplyHeader title='New purchase request' description='Purchasing reviews it and puts it on an order.' />
      <PurchaseRequestForm
        rooms={rooms}
        vendors={vendors.map(vendor => ({ id: vendor.id, name: vendor.name }))}
        items={items}
      />
    </div>
  )
}

export default NewPurchaseRequestPage
