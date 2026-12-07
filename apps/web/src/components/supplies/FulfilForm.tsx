'use client'

import { useState, useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { toast } from '@repo/ui/utils/toast'

import { fulfilRequest } from '@/app/(back)/supplies/requestActions'
import SignaturePad from '@/components/common/SignaturePad'
import { fefoOrder, formatDate, formatQuantity, numberOrNull } from '@/lib/forgeSupplyRules'

import { field } from './ItemForm'

/**
 * Port slice 28b: hand over approved supplies. It goes through the slice 28 issue, so the lots (first to expire unless one
 * is chosen), serialized units, PPE assignment, training checks and signature all apply. "Close" releases what is left
 * reserved and closes the request.
 */

export type FulfilLine = {
  id: string
  line_number: number
  label: string
  outstanding: number
  item_id: string | null
  variant_id: string | null
  serial_tracking: boolean
  lot_tracking: boolean
  assign_to_employee: boolean
}

export type FulfilLot = {
  id: string
  item_id: string
  variant_id: string | null
  lot_number: string
  quantity: number
  expires_on: string | null
  received_on: string | null
  status: string
}

export type FulfilUnit = { id: string; item_id: string; variant_id: string | null; asset_number: string }

const label = 'flex flex-col gap-1 text-sm font-medium'

export const FulfilForm = ({
  requestId,
  recipient,
  lines,
  lots,
  units,
  requireSignature,
  canOverride,
  today
}: {
  requestId: string
  recipient: string
  lines: FulfilLine[]
  lots: FulfilLot[]
  units: FulfilUnit[]
  requireSignature: boolean
  canOverride: boolean
  today: string
}) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()

  const [quantities, setQuantities] = useState<Record<string, string>>(() =>
    Object.fromEntries(lines.map(line => [line.id, line.serial_tracking ? '' : String(line.outstanding)]))
  )

  const [lotIds, setLotIds] = useState<Record<string, string>>({})
  const [serials, setSerials] = useState<Record<string, string[]>>({})

  const [assign, setAssign] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(lines.map(line => [line.id, line.assign_to_employee]))
  )

  const [signature, setSignature] = useState<string | null>(null)
  const [note, setNote] = useState('')
  const [override, setOverride] = useState('')
  const [close, setClose] = useState(false)

  const quantityOf = (line: FulfilLine) =>
    line.serial_tracking ? (serials[line.id] || []).length : numberOrNull(quantities[line.id]) || 0

  return (
    <form
      className='flex max-w-4xl flex-col gap-4'
      data-fulfil-form
      onSubmit={event => {
        event.preventDefault()
        const handing = lines.filter(line => quantityOf(line) > 0)
        const stock = handing.some(line => line.item_id)

        if (!handing.length && !close) return void toast('error', 'Enter what is being handed over.')
        for (const line of handing)
          if (quantityOf(line) > line.outstanding)
            return void toast('error', `Hand over at most ${formatQuantity(line.outstanding)} of ${line.label}.`)
        if (stock && requireSignature && !signature)
          return void toast('error', `${recipient} needs to sign for the items.`)
        startTransition(async () => {
          const result = await fulfilRequest(requestId, {
            lines: handing.map(line => ({
              line_id: line.id,
              quantity: String(quantityOf(line)),
              lot_id: lotIds[line.id] || null,
              serial_ids: serials[line.id] || [],
              assign: assign[line.id]
            })),
            signature_data_url: signature,
            note,
            training_override_reason: override,
            close
          })

          if (result.error) return void toast('error', result.error)
          toast('success', result.message || 'Handed over.')
          router.push('/supplies/requests/' + requestId)
          router.refresh()
        })
      }}
    >
      <div className='flex flex-col gap-3'>
        {lines.map(line => {
          const lineLots = line.lot_tracking
            ? fefoOrder(
                lots.filter(
                  lot => lot.item_id === line.item_id && (lot.variant_id || null) === (line.variant_id || null)
                ),
                today
              )
            : []

          const lineUnits = line.serial_tracking
            ? units.filter(
                unit => unit.item_id === line.item_id && (unit.variant_id || null) === (line.variant_id || null)
              )
            : []

          return (
            <div
              key={line.id}
              className='flex flex-col gap-2 rounded-md border p-3'
              data-fulfil-line={line.line_number}
            >
              <div className='flex flex-wrap items-baseline justify-between gap-2'>
                <span className='font-medium'>{line.label}</span>
                <span className='text-textSecondary text-sm'>
                  {formatQuantity(line.outstanding)} still to hand over
                </span>
              </div>
              {!line.item_id ? (
                <p className='text-textSecondary text-xs'>
                  Not a stock item: the quantity is recorded on the request only.
                </p>
              ) : null}
              <div className='grid gap-2 sm:grid-cols-3'>
                {line.serial_tracking ? (
                  <fieldset className='flex flex-col gap-1 text-sm sm:col-span-3'>
                    <legend className='font-medium'>Units</legend>
                    {lineUnits.length ? (
                      <div className='flex flex-wrap gap-3'>
                        {lineUnits.map(unit => (
                          <label key={unit.id} className='flex items-center gap-2'>
                            <input
                              type='checkbox'
                              checked={(serials[line.id] || []).includes(unit.id)}
                              onChange={event =>
                                setSerials(current => ({
                                  ...current,
                                  [line.id]: event.target.checked
                                    ? [...(current[line.id] || []), unit.id]
                                    : (current[line.id] || []).filter(id => id !== unit.id)
                                }))
                              }
                              data-unit={unit.asset_number}
                            />
                            {unit.asset_number}
                          </label>
                        ))}
                      </div>
                    ) : (
                      <span className='text-destructive'>No units of this item are available in the supply room.</span>
                    )}
                  </fieldset>
                ) : (
                  <label className={label}>
                    Quantity
                    <input
                      value={quantities[line.id] || ''}
                      onChange={event => setQuantities(current => ({ ...current, [line.id]: event.target.value }))}
                      className={field}
                      inputMode='decimal'
                      data-field='quantity'
                    />
                  </label>
                )}
                {line.lot_tracking ? (
                  <label className={label}>
                    Lot
                    <select
                      value={lotIds[line.id] || ''}
                      onChange={event => setLotIds(current => ({ ...current, [line.id]: event.target.value }))}
                      className={field}
                      data-field='lot_id'
                    >
                      <option value=''>First to expire</option>
                      {lineLots.map(lot => (
                        <option key={lot.id} value={lot.id}>
                          {lot.lot_number} · {formatQuantity(lot.quantity)}
                          {lot.expires_on ? ` · expires ${formatDate(lot.expires_on)}` : ''}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : null}
                {line.item_id ? (
                  <label className='flex items-center gap-2 self-end text-sm'>
                    <input
                      type='checkbox'
                      checked={Boolean(assign[line.id])}
                      onChange={event => setAssign(current => ({ ...current, [line.id]: event.target.checked }))}
                    />
                    Assign to the person (PPE they keep)
                  </label>
                ) : null}
              </div>
            </div>
          )
        })}
      </div>

      {canOverride ? (
        <label className={label}>
          Training override reason
          <textarea
            value={override}
            onChange={event => setOverride(event.target.value)}
            className={field}
            rows={2}
            maxLength={500}
            data-field='training_override_reason'
          />
          <span className='text-textSecondary text-xs font-normal'>
            Only needed when the person is missing training an item requires. Kept on the issue record.
          </span>
        </label>
      ) : null}

      <label className={label}>
        Note
        <input value={note} onChange={event => setNote(event.target.value)} className={field} maxLength={1000} />
      </label>

      <label className='flex items-center gap-2 text-sm'>
        <input type='checkbox' checked={close} onChange={event => setClose(event.target.checked)} data-field='close' />
        Close the request after this: nothing more will be handed over, and anything left reserved goes back to stock.
      </label>

      <div className='flex flex-col gap-2' data-signature>
        <p className='text-sm'>
          {recipient} acknowledges receiving the items above and will use and care for them as trained.
        </p>
        <SignaturePad onChange={setSignature} label={requireSignature ? 'Signature' : 'Signature (optional)'} />
      </div>

      <Button type='submit' disabled={pending} className='self-start' data-submit-fulfil>
        {pending ? 'Saving…' : 'Hand over'}
      </Button>
    </form>
  )
}
