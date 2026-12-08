import type { Metadata } from 'next'
import { notFound, redirect } from 'next/navigation'

import { newLine } from '@/components/supplies/formLines'
import { OrderForm } from '@/components/supplies/PurchasingForms'
import { SupplyHeader } from '@/components/supplies/SupplyBadges'
import { covers } from '@/lib/forgeSupplyAccess'
import { loadOrder, orderLines } from '@/lib/forgeSupplyPurchasing'
import { formatQuantity, isUuid, poAllows } from '@/lib/forgeSupplyRules'
import { supplyPage } from '@/lib/forgeSupplyServer'

import { orderFormData } from '../../orderFormData'

export const metadata: Metadata = { title: 'Edit purchase order' }

const EditOrderPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params
  const page = await supplyPage()

  if (!isUuid(id)) notFound()
  const order = await loadOrder(page.organizationId, id)

  if (!order || !covers(page.grant, order.location_id)) notFound()
  if (!covers(page.rights.purchase, order.location_id) || !poAllows(order.status, 'edit'))
    redirect('/supplies/orders/' + order.id)
  const [data, lines] = await Promise.all([orderFormData(page), orderLines([order.id])])
  const text = (value: number | null) => (value ? String(value) : '')

  return (
    <div className='flex flex-col gap-6'>
      <SupplyHeader title={`Edit ${order.po_number}`} />
      <OrderForm
        orderId={order.id}
        initial={{
          vendor_id: order.vendor_id,
          supply_location_id: order.supply_location_id,
          expected_on: order.expected_on || '',
          vendor_reference: order.vendor_reference || '',
          notes: order.notes || '',
          tax: text(order.tax),
          shipping: text(order.shipping),
          lines: (lines.get(order.id) || []).map(line =>
            newLine({
              id: line.id,
              item_id: line.item_id,
              variant_id: line.variant_id,
              description: line.description || '',
              quantity: formatQuantity(line.quantity_ordered),
              unit_cost: String(line.unit_cost),
              note: line.note || ''
            })
          )
        }}
        {...data}
      />
    </div>
  )
}

export default EditOrderPage
