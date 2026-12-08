'use client'

import { useState, useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { toast } from '@repo/ui/utils/toast'

import type { ItemChoice, RoomChoice } from '@/app/(back)/supplies/purchasingData'
import {
  approveOrder,
  cancelOrder,
  cancelPurchaseRequest,
  closeOrder,
  decidePurchaseRequest,
  orderPurchaseRequest,
  placeOrder,
  receiveOrder,
  removeVendorItem,
  reorderLowStock,
  saveOrder,
  saveVendor,
  saveVendorItem,
  submitPurchaseRequest
} from '@/app/(back)/supplies/purchasingActions'
import type { ReceiveLineInput } from '@/lib/forgeSupplyRules'
import {
  formatMoney,
  formatQuantity,
  poAllows,
  poLineProblems,
  poLinesPayload,
  poLineTotal,
  poTotals,
  prAllows,
  receiveProblems,
  vendorProblems
} from '@/lib/forgeSupplyRules'

import { field } from './ItemForm'
import { useRun } from './SupplyActionButtons'
import type { EditorLine } from './formLines'
import { newLine } from './formLines'
import { ActionDialog, ConfirmButton, label } from './SupplyDialog'

/**
 * Port slice 28c: vendors and what they sell, purchase orders (lines, approval, ordering, receiving, closing), reorder
 * from low stock, and purchase requests.
 */

type Choice = { id: string; name: string }

const roomName = (room: RoomChoice) => room.name + (room.location_name ? ` · ${room.location_name}` : '')

// ---------------------------------------------------------------------------
// Vendors
// ---------------------------------------------------------------------------

export type VendorFormValues = Record<
  | 'name'
  | 'account_number'
  | 'contact_name'
  | 'phone'
  | 'email'
  | 'website'
  | 'address_line1'
  | 'address_line2'
  | 'city'
  | 'region'
  | 'postal_code'
  | 'country'
  | 'payment_terms'
  | 'shipping_terms'
  | 'notes'
  | 'status',
  string
>

export const VendorForm = ({ vendorId, initial }: { vendorId?: string; initial: VendorFormValues }) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [values, setValues] = useState(initial)

  const input = (key: keyof VendorFormValues, text: string, type = 'text') => (
    <label className={label}>
      {text}
      <input
        type={type}
        value={values[key]}
        onChange={event => setValues(current => ({ ...current, [key]: event.target.value }))}
        className={field}
        maxLength={200}
        data-field={key}
      />
    </label>
  )

  return (
    <form
      className='flex max-w-3xl flex-col gap-4'
      data-vendor-form={vendorId ? 'edit' : 'new'}
      onSubmit={event => {
        event.preventDefault()
        const problems = vendorProblems(values)

        if (problems.length) return void toast('error', problems[0])
        startTransition(async () => {
          const result = await saveVendor(vendorId || null, values)

          if (result.error) return void toast('error', result.error)
          toast('success', result.message || 'Saved.')
          router.push('/supplies/vendors/' + (result.id || vendorId))
          router.refresh()
        })
      }}
    >
      <div className='grid gap-3 sm:grid-cols-2'>
        {input('name', 'Name')}
        {input('account_number', 'Our account number')}
        {input('contact_name', 'Sales contact')}
        {input('phone', 'Phone', 'tel')}
        {input('email', 'Email', 'email')}
        {input('website', 'Website')}
        {input('payment_terms', 'Payment terms')}
        {input('shipping_terms', 'Shipping terms')}
      </div>
      <div className='grid gap-3 sm:grid-cols-2'>
        {input('address_line1', 'Address')}
        {input('address_line2', 'Address line 2')}
        {input('city', 'City')}
        {input('region', 'State / region')}
        {input('postal_code', 'Postal code')}
        {input('country', 'Country')}
      </div>
      <label className={label}>
        Notes
        <textarea
          value={values.notes}
          onChange={event => setValues(current => ({ ...current, notes: event.target.value }))}
          className={field}
          rows={3}
          maxLength={2000}
          data-field='notes'
        />
      </label>
      {vendorId ? (
        <label className='flex items-center gap-2 text-sm'>
          <input
            type='checkbox'
            checked={values.status === 'inactive'}
            onChange={event =>
              setValues(current => ({ ...current, status: event.target.checked ? 'inactive' : 'active' }))
            }
            data-field='inactive'
          />
          Inactive (no new orders)
        </label>
      ) : null}
      <Button type='submit' disabled={pending} className='self-start' data-save-vendor>
        {pending ? 'Saving…' : 'Save vendor'}
      </Button>
    </form>
  )
}

export type VendorItemLine = {
  id: string
  item_id: string
  variant_id: string | null
  vendor_part_number: string | null
  package_size: number | null
  unit_cost: number | null
  minimum_order: number | null
  lead_time_days: number | null
  preferred: boolean
  notes: string | null
}

const toText = (value: number | null | undefined) => (value === null || value === undefined ? '' : String(value))

/** Add an item the vendor sells, or change one. */
export const VendorItemDialog = ({
  vendorId,
  items,
  line,
  itemName
}: {
  vendorId: string
  items: ItemChoice[]
  line?: VendorItemLine
  itemName?: string
}) => {
  const blank = {
    item_id: line?.item_id || '',
    variant_id: line?.variant_id || '',
    vendor_part_number: line?.vendor_part_number || '',
    package_size: toText(line?.package_size),
    unit_cost: toText(line?.unit_cost),
    minimum_order: toText(line?.minimum_order),
    lead_time_days: toText(line?.lead_time_days),
    preferred: line?.preferred || false,
    notes: line?.notes || ''
  }

  const [values, setValues] = useState(blank)
  const item = items.find(choice => choice.id === values.item_id)
  const set = (key: keyof typeof blank, value: string | boolean) => setValues(current => ({ ...current, [key]: value }))

  const input = (key: keyof typeof blank, text: string, type = 'text') => (
    <label className={label}>
      {text}
      <input
        type={type}
        step={type === 'number' ? 'any' : undefined}
        min={type === 'number' ? 0 : undefined}
        value={values[key] as string}
        onChange={event => set(key, event.target.value)}
        className={field}
        data-field={key}
      />
    </label>
  )

  return (
    <ActionDialog
      trigger={line ? 'Edit' : 'Add an item'}
      title={line ? `${itemName} from this vendor` : 'An item this vendor sells'}
      saveLabel='Save'
      name={line ? 'edit-vendor-item' : 'add-vendor-item'}
      variant={line ? 'outline' : 'default'}
      onOpen={() => setValues(blank)}
      action={() => saveVendorItem(line?.id || null, { ...values, vendor_id: vendorId })}
    >
      {line ? null : (
        <label className={label}>
          Item
          <select
            value={values.item_id}
            onChange={event => setValues(current => ({ ...current, item_id: event.target.value, variant_id: '' }))}
            className={field}
            data-field='item_id'
          >
            <option value=''>Choose…</option>
            {items.map(choice => (
              <option key={choice.id} value={choice.id}>
                {choice.name} ({choice.item_number})
              </option>
            ))}
          </select>
        </label>
      )}
      {!line && item?.variants.length ? (
        <label className={label}>
          Size
          <select
            value={values.variant_id}
            onChange={event => set('variant_id', event.target.value)}
            className={field}
            data-field='variant_id'
          >
            <option value=''>Every size</option>
            {item.variants.map(variant => (
              <option key={variant.id} value={variant.id}>
                {variant.name}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      <div className='grid gap-3 sm:grid-cols-2'>
        {input('vendor_part_number', 'Vendor part number')}
        {input('unit_cost', `Price per ${item?.unit_of_measure || 'unit'}`, 'number')}
        {input('package_size', 'Sold in packs of', 'number')}
        {input('minimum_order', 'Minimum order', 'number')}
        {input('lead_time_days', 'Lead time (days)', 'number')}
      </div>
      <label className='flex items-center gap-2 text-sm'>
        <input
          type='checkbox'
          checked={values.preferred}
          onChange={event => set('preferred', event.target.checked)}
          data-field='preferred'
        />
        Preferred vendor for this item (used for reorders)
      </label>
      {input('notes', 'Notes')}
    </ActionDialog>
  )
}

export const RemoveVendorItemButton = ({ id, name }: { id: string; name: string }) => (
  <ConfirmButton
    label='Remove'
    name='remove-vendor-item'
    question={`Stop listing ${name} for this vendor? Past orders keep their lines.`}
    action={() => removeVendorItem(id)}
  />
)

// ---------------------------------------------------------------------------
// Order and request lines
// ---------------------------------------------------------------------------

/** Lines of an order or request: a catalog item (with its size) or something described, a quantity and a unit cost. */
const LineEditor = ({
  lines,
  setLines,
  items,
  price,
  costLabel
}: {
  lines: EditorLine[]
  setLines: (update: (lines: EditorLine[]) => EditorLine[]) => void
  items: ItemChoice[]
  price: (itemId: string, variantId: string | null) => number | null
  costLabel: string
}) => {
  const change = (key: string, data: Partial<EditorLine>) =>
    setLines(current => current.map(line => (line.key === key ? { ...line, ...data } : line)))

  return (
    <div className='flex flex-col gap-2' data-line-editor>
      <div className='overflow-x-auto'>
        <table className='w-full text-sm'>
          <thead className='text-textSecondary text-left text-xs uppercase'>
            <tr>
              <th className='py-1 pr-2'>Item</th>
              <th className='py-1 pr-2'>Size</th>
              <th className='w-24 py-1 pr-2'>Quantity</th>
              <th className='w-28 py-1 pr-2'>{costLabel}</th>
              <th className='w-24 py-1 pr-2 text-right'>Total</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {lines.map((line, index) => {
              const item = items.find(choice => choice.id === line.item_id)
              const suggested = line.item_id ? price(line.item_id, line.variant_id) : null

              return (
                <tr key={line.key} className='align-top' data-line={index}>
                  <td className='py-1 pr-2'>
                    <select
                      value={line.item_id || (line.description ? 'other' : '')}
                      onChange={event => {
                        const value = event.target.value

                        change(line.key, {
                          item_id: value && value !== 'other' ? value : null,
                          variant_id: null,
                          description: value === 'other' ? line.description || ' ' : ''
                        })
                      }}
                      className={field}
                      data-field='item_id'
                    >
                      <option value=''>Choose…</option>
                      {items.map(choice => (
                        <option key={choice.id} value={choice.id}>
                          {choice.name}
                        </option>
                      ))}
                      <option value='other'>Something else (describe it)</option>
                    </select>
                    {!line.item_id && line.description ? (
                      <input
                        value={line.description.trimStart()}
                        onChange={event => change(line.key, { description: event.target.value || ' ' })}
                        placeholder='What is it?'
                        className={field + ' mt-1'}
                        maxLength={300}
                        data-field='description'
                      />
                    ) : null}
                  </td>
                  <td className='py-1 pr-2'>
                    {item?.variants.length ? (
                      <select
                        value={line.variant_id || ''}
                        onChange={event => change(line.key, { variant_id: event.target.value || null })}
                        className={field}
                        data-field='variant_id'
                      >
                        <option value=''>Choose…</option>
                        {item.variants.map(variant => (
                          <option key={variant.id} value={variant.id}>
                            {variant.name}
                          </option>
                        ))}
                      </select>
                    ) : null}
                  </td>
                  <td className='py-1 pr-2'>
                    <input
                      type='number'
                      min={0}
                      step='any'
                      value={line.quantity}
                      onChange={event => change(line.key, { quantity: event.target.value })}
                      className={field}
                      data-field='quantity'
                    />
                    {item ? <span className='text-textSecondary text-xs'>{item.unit_of_measure}</span> : null}
                  </td>
                  <td className='py-1 pr-2'>
                    <input
                      type='number'
                      min={0}
                      step='any'
                      value={line.unit_cost}
                      placeholder={suggested !== null ? String(suggested) : ''}
                      onChange={event => change(line.key, { unit_cost: event.target.value })}
                      className={field}
                      data-field='unit_cost'
                    />
                  </td>
                  <td className='py-2 pr-2 text-right'>
                    {formatMoney(poLineTotal(line.quantity, line.unit_cost || suggested))}
                  </td>
                  <td className='py-1'>
                    <Button
                      type='button'
                      size='sm'
                      variant='ghost'
                      onClick={() => setLines(current => current.filter(other => other.key !== line.key))}
                      aria-label='Remove line'
                    >
                      ✕
                    </Button>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      <Button
        type='button'
        size='sm'
        variant='outline'
        className='self-start'
        onClick={() => setLines(current => [...current, newLine()])}
        data-add-line
      >
        Add a line
      </Button>
    </div>
  )
}

const withChoices = (lines: EditorLine[], items: ItemChoice[]) =>
  lines.map(line => {
    const item = items.find(choice => choice.id === line.item_id)

    return {
      ...line,
      name: item?.name,
      serialized: item?.serialized,
      has_variants: Boolean(item?.variants.length)
    }
  })

// ---------------------------------------------------------------------------
// Purchase orders
// ---------------------------------------------------------------------------

export type OrderFormValues = {
  vendor_id: string
  supply_location_id: string
  expected_on: string
  vendor_reference: string
  notes: string
  tax: string
  shipping: string
  lines: EditorLine[]
}

/** Vendor prices: "vendorId|itemId|variantId" (variant blank for every size). */
export type PriceList = Record<string, number>

const priceFor =
  (prices: PriceList, items: ItemChoice[], vendorId: string) => (itemId: string, variantId: string | null) =>
    prices[`${vendorId}|${itemId}|${variantId || ''}`] ??
    prices[`${vendorId}|${itemId}|`] ??
    items.find(item => item.id === itemId)?.cost ??
    null

export const OrderForm = ({
  orderId,
  initial,
  vendors,
  rooms,
  items,
  prices
}: {
  orderId?: string
  initial: OrderFormValues
  vendors: Choice[]
  rooms: RoomChoice[]
  items: ItemChoice[]
  prices: PriceList
}) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [values, setValues] = useState(initial)
  const price = priceFor(prices, items, values.vendor_id)

  const priced = values.lines.map(line => ({
    ...line,
    unit_cost: line.unit_cost || (line.item_id ? String(price(line.item_id, line.variant_id) ?? '') : '')
  }))

  const totals = poTotals(
    priced.map(line => ({ quantity: line.quantity, unit_cost: line.unit_cost })),
    values.tax,
    values.shipping
  )

  const set = (key: keyof OrderFormValues, value: string) => setValues(current => ({ ...current, [key]: value }))

  return (
    <form
      className='flex flex-col gap-4'
      data-order-form={orderId ? 'edit' : 'new'}
      onSubmit={event => {
        event.preventDefault()
        if (!values.vendor_id) return void toast('error', 'Choose the vendor.')
        if (!values.supply_location_id) return void toast('error', 'Choose the supply room the order ships to.')
        const problems = poLineProblems(withChoices(values.lines, items))

        if (problems.length) return void toast('error', problems[0])
        startTransition(async () => {
          const result = await saveOrder(orderId || null, { ...values, lines: poLinesPayload(priced) })

          if (result.error) return void toast('error', result.error)
          toast('success', result.message || 'Saved.')
          router.push('/supplies/orders/' + (result.id || orderId))
          router.refresh()
        })
      }}
    >
      <div className='grid max-w-3xl gap-3 sm:grid-cols-2'>
        <label className={label}>
          Vendor
          <select
            value={values.vendor_id}
            onChange={event => set('vendor_id', event.target.value)}
            className={field}
            data-field='vendor_id'
          >
            <option value=''>Choose…</option>
            {vendors.map(vendor => (
              <option key={vendor.id} value={vendor.id}>
                {vendor.name}
              </option>
            ))}
          </select>
        </label>
        <label className={label}>
          Ship to
          <select
            value={values.supply_location_id}
            onChange={event => set('supply_location_id', event.target.value)}
            className={field}
            data-field='supply_location_id'
          >
            <option value=''>Choose…</option>
            {rooms.map(room => (
              <option key={room.id} value={room.id}>
                {roomName(room)}
              </option>
            ))}
          </select>
        </label>
        <label className={label}>
          Expected
          <input
            type='date'
            value={values.expected_on}
            onChange={event => set('expected_on', event.target.value)}
            className={field}
            data-field='expected_on'
          />
        </label>
        <label className={label}>
          Vendor reference
          <input
            value={values.vendor_reference}
            onChange={event => set('vendor_reference', event.target.value)}
            className={field}
            maxLength={80}
            data-field='vendor_reference'
          />
        </label>
      </div>
      <LineEditor
        lines={values.lines}
        setLines={update => setValues(current => ({ ...current, lines: update(current.lines) }))}
        items={items}
        price={price}
        costLabel='Unit cost'
      />
      <div className='grid max-w-3xl gap-3 sm:grid-cols-3'>
        <label className={label}>
          Tax
          <input
            type='number'
            min={0}
            step='any'
            value={values.tax}
            onChange={event => set('tax', event.target.value)}
            className={field}
            data-field='tax'
          />
        </label>
        <label className={label}>
          Shipping
          <input
            type='number'
            min={0}
            step='any'
            value={values.shipping}
            onChange={event => set('shipping', event.target.value)}
            className={field}
            data-field='shipping'
          />
        </label>
        <div className='text-sm'>
          <span className='text-textSecondary block text-xs uppercase'>Total</span>
          <span className='text-lg font-semibold' data-order-total>
            {formatMoney(totals.total)}
          </span>
          <span className='text-textSecondary block text-xs'>Subtotal {formatMoney(totals.subtotal)}</span>
        </div>
      </div>
      <label className={label + ' max-w-3xl'}>
        Notes
        <textarea
          value={values.notes}
          onChange={event => set('notes', event.target.value)}
          className={field}
          rows={2}
          maxLength={2000}
          data-field='notes'
        />
      </label>
      <Button type='submit' disabled={pending} className='self-start' data-save-order>
        {pending ? 'Saving…' : 'Save draft'}
      </Button>
    </form>
  )
}

/** What can be done to an order next: approve, mark ordered, close short, cancel. */
export const OrderButtons = ({
  orderId,
  status,
  canPurchase,
  canApprove,
  requireApproval,
  isWriter
}: {
  orderId: string
  status: string
  canPurchase: boolean
  canApprove: boolean
  requireApproval: boolean
  isWriter: boolean
}) => {
  const [placed, setPlaced] = useState({ order_date: '', expected_on: '', vendor_reference: '' })
  const [reason, setReason] = useState('')

  return (
    <>
      {canApprove && poAllows(status, 'approve') && !(requireApproval && isWriter) ? (
        <ConfirmButton
          label='Approve'
          name='approve-order'
          variant='default'
          question='Approve this purchase order?'
          action={() => approveOrder(orderId)}
        />
      ) : null}
      {canPurchase && poAllows(status, 'order', requireApproval) ? (
        <ActionDialog
          trigger='Mark as ordered'
          title='Order placed with the vendor'
          saveLabel='Mark as ordered'
          name='place-order'
          variant='default'
          action={() => placeOrder(orderId, placed)}
        >
          <label className={label}>
            Ordered on
            <input
              type='date'
              value={placed.order_date}
              onChange={event => setPlaced(current => ({ ...current, order_date: event.target.value }))}
              className={field}
              data-field='order_date'
            />
            <span className='text-textSecondary text-xs font-normal'>Today when left blank.</span>
          </label>
          <label className={label}>
            Expected
            <input
              type='date'
              value={placed.expected_on}
              onChange={event => setPlaced(current => ({ ...current, expected_on: event.target.value }))}
              className={field}
              data-field='expected_on'
            />
            <span className='text-textSecondary text-xs font-normal'>
              From the vendor&apos;s lead time when left blank.
            </span>
          </label>
          <label className={label}>
            Vendor order or confirmation number
            <input
              value={placed.vendor_reference}
              onChange={event => setPlaced(current => ({ ...current, vendor_reference: event.target.value }))}
              className={field}
              maxLength={80}
              data-field='vendor_reference'
            />
          </label>
        </ActionDialog>
      ) : null}
      {canPurchase && poAllows(status, 'close') ? (
        <ActionDialog
          trigger='Close short'
          title='Close the order short'
          description='The rest of the order is not coming. What was received stays received.'
          saveLabel='Close order'
          name='close-order'
          action={() => closeOrder(orderId, reason)}
        >
          <label className={label}>
            Why
            <textarea
              value={reason}
              onChange={event => setReason(event.target.value)}
              className={field}
              rows={2}
              maxLength={300}
              data-field='reason'
            />
          </label>
        </ActionDialog>
      ) : null}
      {canPurchase && poAllows(status, 'cancel') ? (
        <ActionDialog
          trigger='Cancel order'
          title='Cancel the order'
          description='Purchase requests on it go back to approved.'
          saveLabel='Cancel order'
          name='cancel-order'
          variant='destructive'
          action={() => cancelOrder(orderId, reason)}
        >
          <label className={label}>
            Why {status === 'ordered' ? '' : '(optional)'}
            <textarea
              value={reason}
              onChange={event => setReason(event.target.value)}
              className={field}
              rows={2}
              maxLength={300}
              data-field='reason'
            />
          </label>
        </ActionDialog>
      ) : null}
    </>
  )
}

export type ReceiveLine = Omit<ReceiveLineInput, 'quantity' | 'lot_number' | 'expires_on' | 'serials'> & {
  line_id: string
  unit_cost: number
  unit_of_measure: string
}

/** Receive against an order: what came in on each line, with its lot, expiry and serial numbers. */
export const ReceiveForm = ({ orderId, lines, today }: { orderId: string; lines: ReceiveLine[]; today: string }) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [header, setHeader] = useState({ received_on: today, packing_slip: '', note: '' })

  const [entries, setEntries] = useState(() =>
    Object.fromEntries(
      lines.map(line => [
        line.line_id,
        { quantity: '', unit_cost: '', lot_number: '', manufacturer_lot: '', expires_on: '', serials: '' }
      ])
    )
  )

  const change = (id: string, key: string, value: string) =>
    setEntries(current => ({ ...current, [id]: { ...current[id], [key]: value } }))

  const serialsOf = (text: string) =>
    text
      .split(/\n/)
      .map(serial => serial.trim())
      .filter(Boolean)

  return (
    <form
      className='flex flex-col gap-4'
      data-receive-form
      onSubmit={event => {
        event.preventDefault()

        const input = lines.map(line => ({
          ...line,
          quantity: entries[line.line_id].quantity,
          lot_number: entries[line.line_id].lot_number,
          expires_on: entries[line.line_id].expires_on,
          serials: serialsOf(entries[line.line_id].serials)
        }))

        const problems = receiveProblems(input, today)

        if (problems.length) return void toast('error', problems[0])
        if (header.received_on > today) return void toast('error', "The received date can't be in the future.")
        startTransition(async () => {
          const result = await receiveOrder(orderId, {
            ...header,
            lines: lines.map(line => ({
              line_id: line.line_id,
              quantity: entries[line.line_id].quantity,
              unit_cost: entries[line.line_id].unit_cost,
              lot_number: entries[line.line_id].lot_number,
              manufacturer_lot: entries[line.line_id].manufacturer_lot,
              expires_on: entries[line.line_id].expires_on,
              serials: serialsOf(entries[line.line_id].serials)
            }))
          })

          if (result.error) return void toast('error', result.error)
          toast('success', result.message || 'Received.')
          router.push('/supplies/orders/' + orderId)
          router.refresh()
        })
      }}
    >
      <div className='grid max-w-3xl gap-3 sm:grid-cols-3'>
        <label className={label}>
          Received on
          <input
            type='date'
            max={today}
            value={header.received_on}
            onChange={event => setHeader(current => ({ ...current, received_on: event.target.value }))}
            className={field}
            data-field='received_on'
          />
        </label>
        <label className={label}>
          Packing slip
          <input
            value={header.packing_slip}
            onChange={event => setHeader(current => ({ ...current, packing_slip: event.target.value }))}
            className={field}
            maxLength={80}
            data-field='packing_slip'
          />
        </label>
      </div>
      <Button
        type='button'
        size='sm'
        variant='outline'
        className='self-start'
        data-receive-all
        onClick={() =>
          setEntries(current =>
            Object.fromEntries(
              lines.map(line => [
                line.line_id,
                { ...current[line.line_id], quantity: formatQuantity(line.outstanding) }
              ])
            )
          )
        }
      >
        Everything still to come
      </Button>
      <div className='flex flex-col gap-3'>
        {lines.map(line => (
          <div key={line.line_id} className='rounded-md border p-3' data-receive-line={line.name}>
            <div className='mb-2 flex flex-wrap justify-between gap-2 text-sm'>
              <span className='font-medium'>{line.name}</span>
              <span className='text-textSecondary'>
                {formatQuantity(line.outstanding)} {line.unit_of_measure} still to come · {formatMoney(line.unit_cost)}{' '}
                each
              </span>
            </div>
            <div className='grid gap-3 sm:grid-cols-4'>
              <label className={label}>
                Received
                <input
                  type='number'
                  min={0}
                  step='any'
                  value={entries[line.line_id].quantity}
                  onChange={event => change(line.line_id, 'quantity', event.target.value)}
                  className={field}
                  data-field='quantity'
                />
              </label>
              <label className={label}>
                Unit cost
                <input
                  type='number'
                  min={0}
                  step='any'
                  value={entries[line.line_id].unit_cost}
                  placeholder={String(line.unit_cost)}
                  onChange={event => change(line.line_id, 'unit_cost', event.target.value)}
                  className={field}
                  data-field='unit_cost'
                />
              </label>
              {line.lot_tracking ? (
                <label className={label}>
                  Lot number
                  <input
                    value={entries[line.line_id].lot_number}
                    onChange={event => change(line.line_id, 'lot_number', event.target.value)}
                    className={field}
                    maxLength={80}
                    data-field='lot_number'
                  />
                </label>
              ) : null}
              {line.lot_tracking || line.expiration_tracking ? (
                <label className={label}>
                  Expires
                  <input
                    type='date'
                    min={today}
                    value={entries[line.line_id].expires_on}
                    onChange={event => change(line.line_id, 'expires_on', event.target.value)}
                    className={field}
                    data-field='expires_on'
                  />
                </label>
              ) : null}
            </div>
            {line.serialized ? (
              <label className={label + ' mt-2'}>
                Serial numbers, one per line (optional; asset numbers are given either way)
                <textarea
                  value={entries[line.line_id].serials}
                  onChange={event => change(line.line_id, 'serials', event.target.value)}
                  className={field}
                  rows={2}
                  data-field='serials'
                />
              </label>
            ) : null}
          </div>
        ))}
      </div>
      <label className={label + ' max-w-3xl'}>
        Note
        <textarea
          value={header.note}
          onChange={event => setHeader(current => ({ ...current, note: event.target.value }))}
          className={field}
          rows={2}
          maxLength={1000}
          data-field='note'
        />
      </label>
      <Button type='submit' disabled={pending} className='self-start' data-save-receipt>
        {pending ? 'Saving…' : 'Record receipt'}
      </Button>
    </form>
  )
}

export type ReorderRow = {
  stock_id: string
  label: string
  room: string
  available: number
  reorder_point: number
  suggested: number
  on_order: number
  unit_of_measure: string
  vendor: string | null
}

/** Low stock to draft orders: choose the rows, one draft per preferred vendor and supply room. */
export const ReorderForm = ({ rows }: { rows: ReorderRow[] }) => {
  const router = useRouter()

  const [chosen, setChosen] = useState<string[]>(() =>
    rows.filter(row => row.vendor && row.suggested > row.on_order).map(row => row.stock_id)
  )

  const { pending, run } = useRun(result => {
    if (result.id) router.push('/supplies/orders/' + result.id)
  })

  return (
    <div className='flex flex-col gap-3' data-reorder-form>
      <div className='overflow-x-auto'>
        <table className='w-full text-sm'>
          <thead className='text-textSecondary border-b text-left text-xs uppercase'>
            <tr>
              <th className='px-3 py-2' />
              <th className='px-3 py-2'>Item</th>
              <th className='px-3 py-2'>Supply room</th>
              <th className='px-3 py-2'>Available</th>
              <th className='px-3 py-2'>On order</th>
              <th className='px-3 py-2'>Suggested</th>
              <th className='px-3 py-2'>Preferred vendor</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(row => (
              <tr key={row.stock_id} className='border-b last:border-0' data-reorder-row={row.label}>
                <td className='px-3 py-2'>
                  <input
                    type='checkbox'
                    checked={chosen.includes(row.stock_id)}
                    onChange={event =>
                      setChosen(current =>
                        event.target.checked ? [...current, row.stock_id] : current.filter(id => id !== row.stock_id)
                      )
                    }
                    aria-label={'Reorder ' + row.label}
                  />
                </td>
                <td className='px-3 py-2'>{row.label}</td>
                <td className='px-3 py-2'>{row.room}</td>
                <td className='px-3 py-2'>
                  {formatQuantity(row.available)}{' '}
                  <span className='text-textSecondary'>of {formatQuantity(row.reorder_point)}</span>
                </td>
                <td className='px-3 py-2'>{row.on_order ? formatQuantity(row.on_order) : ''}</td>
                <td className='px-3 py-2'>
                  {formatQuantity(Math.max(row.suggested - row.on_order, 0))} {row.unit_of_measure}
                </td>
                <td className='px-3 py-2'>{row.vendor || <span className='text-textSecondary'>None set</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Button
        type='button'
        disabled={pending || !chosen.length}
        className='self-start'
        onClick={() => run(() => reorderLowStock(chosen))}
        data-make-orders
      >
        {pending ? 'Working…' : `Make draft orders (${chosen.length})`}
      </Button>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Purchase requests
// ---------------------------------------------------------------------------

export const PurchaseRequestForm = ({
  rooms,
  vendors,
  items
}: {
  rooms: RoomChoice[]
  vendors: Choice[]
  items: ItemChoice[]
}) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()

  const [values, setValues] = useState({
    supply_location_id: rooms.length === 1 ? rooms[0].id : '',
    vendor_id: '',
    needed_by: '',
    reason: '',
    lines: [newLine()]
  })

  const set = (key: 'supply_location_id' | 'vendor_id' | 'needed_by' | 'reason', value: string) =>
    setValues(current => ({ ...current, [key]: value }))

  return (
    <form
      className='flex flex-col gap-4'
      data-purchase-request-form
      onSubmit={event => {
        event.preventDefault()
        if (!values.supply_location_id) return void toast('error', 'Choose the supply room the supplies are for.')
        const problems = poLineProblems(withChoices(values.lines, items))

        if (problems.length) return void toast('error', problems[0])
        startTransition(async () => {
          const result = await submitPurchaseRequest({
            ...values,
            lines: poLinesPayload(values.lines).map(line => ({ ...line, estimated_unit_cost: line.unit_cost }))
          })

          if (result.error) return void toast('error', result.error)
          toast('success', result.message || 'Submitted.')
          router.push('/supplies/orders/requests/' + result.id)
          router.refresh()
        })
      }}
    >
      <div className='grid max-w-3xl gap-3 sm:grid-cols-2'>
        <label className={label}>
          For
          <select
            value={values.supply_location_id}
            onChange={event => set('supply_location_id', event.target.value)}
            className={field}
            data-field='supply_location_id'
          >
            <option value=''>Choose…</option>
            {rooms.map(room => (
              <option key={room.id} value={room.id}>
                {roomName(room)}
              </option>
            ))}
          </select>
        </label>
        <label className={label}>
          Suggested vendor
          <select
            value={values.vendor_id}
            onChange={event => set('vendor_id', event.target.value)}
            className={field}
            data-field='vendor_id'
          >
            <option value=''>Any</option>
            {vendors.map(vendor => (
              <option key={vendor.id} value={vendor.id}>
                {vendor.name}
              </option>
            ))}
          </select>
        </label>
        <label className={label}>
          Needed by
          <input
            type='date'
            value={values.needed_by}
            onChange={event => set('needed_by', event.target.value)}
            className={field}
            data-field='needed_by'
          />
        </label>
      </div>
      <LineEditor
        lines={values.lines}
        setLines={update => setValues(current => ({ ...current, lines: update(current.lines) }))}
        items={items}
        price={(itemId: string) => items.find(item => item.id === itemId)?.cost ?? null}
        costLabel='Estimated cost'
      />
      <label className={label + ' max-w-3xl'}>
        Why it is needed
        <textarea
          value={values.reason}
          onChange={event => set('reason', event.target.value)}
          className={field}
          rows={3}
          maxLength={1000}
          data-field='reason'
        />
      </label>
      <Button type='submit' disabled={pending} className='self-start' data-submit-purchase-request>
        {pending ? 'Submitting…' : 'Submit request'}
      </Button>
    </form>
  )
}

export const PurchaseRequestButtons = ({
  requestId,
  status,
  canDecide,
  canCancel,
  vendors,
  vendorId,
  drafts
}: {
  requestId: string
  status: string
  canDecide: boolean
  canCancel: boolean
  vendors: Choice[]
  vendorId: string | null
  drafts: Choice[]
}) => {
  const router = useRouter()
  const [note, setNote] = useState('')
  const [target, setTarget] = useState({ vendor_id: vendorId || '', purchase_order_id: '' })

  const noteField = (text: string) => (
    <label className={label}>
      {text}
      <textarea
        value={note}
        onChange={event => setNote(event.target.value)}
        className={field}
        rows={2}
        maxLength={1000}
        data-field='note'
      />
    </label>
  )

  return (
    <>
      {canDecide && prAllows(status, 'decide') ? (
        <>
          <ActionDialog
            trigger='Approve'
            title='Approve the request'
            saveLabel='Approve'
            name='approve-pr'
            variant='default'
            action={() => decidePurchaseRequest(requestId, true, note)}
          >
            {noteField('Note (optional)')}
          </ActionDialog>
          <ActionDialog
            trigger='Reject'
            title='Reject the request'
            saveLabel='Reject'
            name='reject-pr'
            variant='destructive'
            action={() => decidePurchaseRequest(requestId, false, note)}
          >
            {noteField('Why')}
          </ActionDialog>
        </>
      ) : null}
      {canDecide && prAllows(status, 'order') ? (
        <ActionDialog
          trigger='Put on an order'
          title='Put the request on a purchase order'
          description='A new draft order for the vendor, or a draft already going to the same supply room.'
          saveLabel='Add to order'
          name='order-pr'
          variant='default'
          action={async () => {
            const result = await orderPurchaseRequest(requestId, target)

            if (!result.error && result.id) router.push('/supplies/orders/' + result.id)

            return result
          }}
        >
          {drafts.length ? (
            <label className={label}>
              Add to a draft order
              <select
                value={target.purchase_order_id}
                onChange={event => setTarget(current => ({ ...current, purchase_order_id: event.target.value }))}
                className={field}
                data-field='purchase_order_id'
              >
                <option value=''>No, start a new order</option>
                {drafts.map(draft => (
                  <option key={draft.id} value={draft.id}>
                    {draft.name}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          {target.purchase_order_id ? null : (
            <label className={label}>
              Vendor
              <select
                value={target.vendor_id}
                onChange={event => setTarget(current => ({ ...current, vendor_id: event.target.value }))}
                className={field}
                data-field='vendor_id'
              >
                <option value=''>Choose…</option>
                {vendors.map(vendor => (
                  <option key={vendor.id} value={vendor.id}>
                    {vendor.name}
                  </option>
                ))}
              </select>
            </label>
          )}
        </ActionDialog>
      ) : null}
      {canCancel && prAllows(status, 'cancel') ? (
        <ActionDialog
          trigger='Cancel request'
          title='Cancel the request'
          saveLabel='Cancel request'
          name='cancel-pr'
          variant='destructive'
          action={() => cancelPurchaseRequest(requestId, note)}
        >
          {noteField('Why (optional)')}
        </ActionDialog>
      ) : null}
    </>
  )
}
