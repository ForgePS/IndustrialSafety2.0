'use client'

import { useEffect, useMemo, useState, useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { toast } from '@repo/ui/utils/toast'

import {
  adjustStock,
  checkIssueTraining,
  issueSupplies,
  receiveStock,
  returnSupplies,
  transferStock
} from '@/app/(back)/supplies/actions'
import SignaturePad from '@/components/common/SignaturePad'
import type { CartLine } from '@/lib/forgeSupplyRules'
import { cartProblems, fefoOrder, formatDate, formatQuantity, numberOrNull } from '@/lib/forgeSupplyRules'

import { field } from './ItemForm'

/**
 * Port slice 28: the stock forms. Receive, issue, transfer, adjust and return. Each form only offers what the
 * database will accept (sizes for items that have them, units in the room, lots in date) and the database checks
 * everything again.
 */

export type CatalogItem = {
  id: string
  name: string
  item_number: string
  unit_of_measure: string
  serial_tracking: boolean
  lot_tracking: boolean
  expiration_tracking: boolean
  assign_to_employee: boolean
  has_training: boolean
  variants: { id: string; name: string }[]
}

export type StockChoice = {
  item_id: string
  variant_id: string | null
  supply_location_id: string
  on_hand: number
  available: number
}
export type LotChoice = {
  id: string
  item_id: string
  variant_id: string | null
  supply_location_id: string
  lot_number: string
  quantity: number
  expires_on: string | null
  received_on: string | null
  status: string
}
export type UnitChoice = {
  id: string
  item_id: string
  variant_id: string | null
  supply_location_id: string | null
  asset_number: string
  manufacturer_serial: string | null
  status: string
  assigned_personnel_id: string | null
}
export type RoomChoice = { id: string; name: string; location_id: string }
export type PersonOption = { id: string; name: string; employee_number: string | null; department_id: string | null }

type Data = {
  items: CatalogItem[]
  rooms: RoomChoice[]
  stock: StockChoice[]
  lots: LotChoice[]
  units: UnitChoice[]
  today: string
}

const label = 'flex flex-col gap-1 text-sm font-medium'

const RoomSelect = ({
  value,
  onChange,
  rooms,
  name,
  title = 'Supply room'
}: {
  value: string
  onChange: (value: string) => void
  rooms: RoomChoice[]
  name: string
  title?: string
}) => (
  <label className={label}>
    {title}
    <select value={value} onChange={event => onChange(event.target.value)} className={field} data-field={name}>
      <option value=''>Choose</option>
      {rooms.map(room => (
        <option key={room.id} value={room.id}>
          {room.name}
        </option>
      ))}
    </select>
  </label>
)

const ItemSelect = ({
  value,
  onChange,
  items,
  name
}: {
  value: string
  onChange: (value: string) => void
  items: CatalogItem[]
  name: string
}) => (
  <label className={label}>
    Item
    <select value={value} onChange={event => onChange(event.target.value)} className={field} data-field={name}>
      <option value=''>Choose</option>
      {items.map(item => (
        <option key={item.id} value={item.id}>
          {item.name} ({item.item_number})
        </option>
      ))}
    </select>
  </label>
)

const SizeSelect = ({
  item,
  value,
  onChange,
  name
}: {
  item: CatalogItem | undefined
  value: string
  onChange: (value: string) => void
  name: string
}) =>
  item?.variants.length ? (
    <label className={label}>
      Size
      <select value={value} onChange={event => onChange(event.target.value)} className={field} data-field={name}>
        <option value=''>Choose</option>
        {item.variants.map(variant => (
          <option key={variant.id} value={variant.id}>
            {variant.name}
          </option>
        ))}
      </select>
    </label>
  ) : null

const available = (stock: StockChoice[], itemId: string, variantId: string | null, roomId: string) =>
  stock.find(
    row =>
      row.item_id === itemId && (row.variant_id || null) === (variantId || null) && row.supply_location_id === roomId
  )

const useSubmit = () => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()

  return { pending, router, startTransition }
}

// ---------------------------------------------------------------------------
// Receive
// ---------------------------------------------------------------------------

export const ReceiveForm = ({
  data,
  initialRoomId,
  initialItemId
}: {
  data: Data
  initialRoomId?: string
  initialItemId?: string
}) => {
  const { pending, router, startTransition } = useSubmit()
  const [roomId, setRoomId] = useState(initialRoomId || (data.rooms.length === 1 ? data.rooms[0].id : ''))
  const [itemId, setItemId] = useState(initialItemId || '')
  const [variantId, setVariantId] = useState('')
  const [quantity, setQuantity] = useState('')
  const [unitCost, setUnitCost] = useState('')
  const [lotNumber, setLotNumber] = useState('')
  const [manufacturerLot, setManufacturerLot] = useState('')
  const [expiresOn, setExpiresOn] = useState('')
  const [receivedOn, setReceivedOn] = useState(data.today)
  const [serials, setSerials] = useState<string[]>([])
  const [reason, setReason] = useState('')
  const item = data.items.find(row => row.id === itemId)
  const count = item?.serial_tracking ? Math.max(0, Math.min(200, Math.trunc(numberOrNull(quantity) || 0))) : 0

  useEffect(() => setSerials(current => Array.from({ length: count }, (_, index) => current[index] || '')), [count])

  return (
    <form
      className='flex max-w-3xl flex-col gap-4'
      data-receive-form
      onSubmit={event => {
        event.preventDefault()
        startTransition(async () => {
          const result = await receiveStock({
            supply_location_id: roomId,
            item_id: itemId,
            variant_id: variantId,
            quantity,
            unit_cost: unitCost,
            lot_number: lotNumber,
            manufacturer_lot: manufacturerLot,
            expires_on: expiresOn,
            received_on: receivedOn,
            serials: serials.some(value => value.trim()) ? serials : [],
            reason
          })

          if (result.error) return void toast('error', result.error)
          toast('success', result.message || 'Received.')
          router.push('/supplies/items/' + itemId)
          router.refresh()
        })
      }}
    >
      <div className='grid gap-4 md:grid-cols-2'>
        <RoomSelect value={roomId} onChange={setRoomId} rooms={data.rooms} name='room' title='Into' />
        <ItemSelect
          value={itemId}
          onChange={value => {
            setItemId(value)
            setVariantId('')
          }}
          items={data.items}
          name='item'
        />
        <SizeSelect item={item} value={variantId} onChange={setVariantId} name='variant' />
        <label className={label}>
          Quantity{' '}
          {item ? <span className='text-textSecondary text-xs font-normal'>({item.unit_of_measure})</span> : null}
          <input
            value={quantity}
            onChange={event => setQuantity(event.target.value)}
            className={field}
            inputMode='decimal'
            data-field='quantity'
          />
        </label>
        <label className={label}>
          Unit cost ($)
          <input
            value={unitCost}
            onChange={event => setUnitCost(event.target.value)}
            className={field}
            inputMode='decimal'
            data-field='unit_cost'
          />
        </label>
        <label className={label}>
          Received on
          <input
            type='date'
            value={receivedOn}
            onChange={event => setReceivedOn(event.target.value)}
            className={field}
          />
        </label>
      </div>
      {item?.lot_tracking ? (
        <fieldset className='grid gap-4 rounded-md border p-4 md:grid-cols-3'>
          <legend className='px-1 text-sm font-semibold'>Lot</legend>
          <label className={label}>
            Lot number
            <input
              value={lotNumber}
              onChange={event => setLotNumber(event.target.value)}
              className={field}
              maxLength={60}
              data-field='lot_number'
            />
          </label>
          <label className={label}>
            Manufacturer lot
            <input
              value={manufacturerLot}
              onChange={event => setManufacturerLot(event.target.value)}
              className={field}
              maxLength={60}
            />
          </label>
          <label className={label}>
            Expires {item.expiration_tracking ? '' : '(optional)'}
            <input
              type='date'
              value={expiresOn}
              onChange={event => setExpiresOn(event.target.value)}
              className={field}
              min={data.today}
              data-field='expires_on'
            />
          </label>
        </fieldset>
      ) : null}
      {count ? (
        <fieldset className='flex flex-col gap-2 rounded-md border p-4' data-serials>
          <legend className='px-1 text-sm font-semibold'>Serial numbers</legend>
          <p className='text-textSecondary text-xs'>
            Each unit gets an asset number. Enter the manufacturer&apos;s serial numbers, or leave them all blank.
          </p>
          <div className='grid gap-2 md:grid-cols-3'>
            {serials.map((value, index) => (
              <input
                key={index}
                value={value}
                onChange={event =>
                  setSerials(current => current.map((old, i) => (i === index ? event.target.value : old)))
                }
                className={field}
                maxLength={80}
                placeholder={`Unit ${index + 1}`}
                data-serial={index}
              />
            ))}
          </div>
        </fieldset>
      ) : null}
      <label className={label}>
        Note
        <input
          value={reason}
          onChange={event => setReason(event.target.value)}
          className={field}
          maxLength={300}
          placeholder='Packing slip, PO number ...'
        />
      </label>
      <Button type='submit' disabled={pending || !roomId || !itemId} className='self-start' data-submit-receive>
        {pending ? 'Saving…' : 'Receive stock'}
      </Button>
    </form>
  )
}

// ---------------------------------------------------------------------------
// Lines (issue and transfer)
// ---------------------------------------------------------------------------

const emptyLine = (): CartLine => ({
  item_id: '',
  variant_id: null,
  quantity: '1',
  lot_id: null,
  serial_ids: [],
  assign: false
})

const LinesEditor = ({
  lines,
  setLines,
  data,
  roomId,
  showAssign,
  missing
}: {
  lines: CartLine[]
  setLines: (update: (lines: CartLine[]) => CartLine[]) => void
  data: Data
  roomId: string
  showAssign: boolean
  missing?: Record<string, string[]>
}) => {
  const update = (index: number, patch: Partial<CartLine>) =>
    setLines(current => current.map((line, i) => (i === index ? { ...line, ...patch } : line)))

  return (
    <div className='flex flex-col gap-3' data-lines>
      {lines.map((line, index) => {
        const item = data.items.find(row => row.id === line.item_id)
        const here = item ? available(data.stock, item.id, line.variant_id, roomId) : undefined

        const lots = item?.lot_tracking
          ? fefoOrder(
              data.lots.filter(
                lot =>
                  lot.item_id === item.id &&
                  (lot.variant_id || null) === (line.variant_id || null) &&
                  lot.supply_location_id === roomId
              ),
              data.today
            )
          : []

        const units = item?.serial_tracking
          ? data.units.filter(
              unit =>
                unit.item_id === item.id &&
                (unit.variant_id || null) === (line.variant_id || null) &&
                unit.supply_location_id === roomId &&
                unit.status === 'available'
            )
          : []

        return (
          <div key={index} className='flex flex-col gap-2 rounded-md border p-3' data-line={index}>
            <div className='grid items-end gap-3 md:grid-cols-[2fr_1fr_1fr_auto]'>
              <ItemSelect
                value={line.item_id}
                onChange={value => {
                  const chosen = data.items.find(row => row.id === value)

                  update(index, {
                    item_id: value,
                    variant_id: null,
                    lot_id: null,
                    serial_ids: [],
                    assign: Boolean(chosen?.assign_to_employee)
                  })
                }}
                items={data.items}
                name={`line-${index}-item`}
              />
              {item?.variants.length ? (
                <SizeSelect
                  item={item}
                  value={line.variant_id || ''}
                  onChange={value => update(index, { variant_id: value || null, lot_id: null, serial_ids: [] })}
                  name={`line-${index}-variant`}
                />
              ) : (
                <span />
              )}
              <label className={label}>
                Quantity
                <input
                  value={line.quantity}
                  onChange={event => update(index, { quantity: event.target.value })}
                  className={field}
                  inputMode='decimal'
                  disabled={item?.serial_tracking}
                  data-field={`line-${index}-quantity`}
                />
              </label>
              <Button
                type='button'
                variant='ghost'
                size='sm'
                onClick={() => setLines(current => current.filter((_, i) => i !== index))}
                aria-label='Remove line'
              >
                Remove
              </Button>
            </div>
            {item ? (
              <p className='text-textSecondary text-xs' data-line-available={here ? here.available : 0}>
                {formatQuantity(here?.available || 0)} {item.unit_of_measure} available here
              </p>
            ) : null}
            {item?.lot_tracking ? (
              <label className={label}>
                Lot
                <select
                  value={line.lot_id || ''}
                  onChange={event => update(index, { lot_id: event.target.value || null })}
                  className={field}
                  data-field={`line-${index}-lot`}
                >
                  <option value=''>First to expire (automatic)</option>
                  {lots.map(lot => (
                    <option key={lot.id} value={lot.id}>
                      {lot.lot_number}: {formatQuantity(lot.quantity)} left
                      {lot.expires_on ? `, expires ${formatDate(lot.expires_on)}` : ''}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
            {item?.serial_tracking ? (
              <div className='flex flex-col gap-1'>
                <span className='text-sm font-medium'>Units</span>
                {units.length ? (
                  <div className='flex flex-wrap gap-2'>
                    {units.map(unit => (
                      <label key={unit.id} className='flex items-center gap-1 rounded-md border px-2 py-1 text-sm'>
                        <input
                          type='checkbox'
                          checked={line.serial_ids.includes(unit.id)}
                          onChange={event => {
                            const ids = event.target.checked
                              ? [...line.serial_ids, unit.id]
                              : line.serial_ids.filter(id => id !== unit.id)

                            update(index, { serial_ids: ids, quantity: String(ids.length) })
                          }}
                          data-unit={unit.asset_number}
                        />
                        {unit.asset_number}
                        {unit.manufacturer_serial ? (
                          <span className='text-textSecondary text-xs'>{unit.manufacturer_serial}</span>
                        ) : null}
                      </label>
                    ))}
                  </div>
                ) : (
                  <p className='text-textSecondary text-xs'>No units available here.</p>
                )}
              </div>
            ) : null}
            {showAssign && item ? (
              <label className='flex items-center gap-2 text-sm'>
                <input
                  type='checkbox'
                  checked={line.assign}
                  onChange={event => update(index, { assign: event.target.checked })}
                  data-field={`line-${index}-assign`}
                />
                Assign to the person (they keep it until it is returned)
              </label>
            ) : null}
            {item && missing?.[item.id]?.length ? (
              <p className='text-destructive text-sm' data-training-missing={item.id}>
                Needs current training: {missing[item.id].join(', ')}
              </p>
            ) : null}
          </div>
        )
      })}
      <Button
        type='button'
        variant='outline'
        size='sm'
        className='self-start'
        onClick={() => setLines(current => [...current, emptyLine()])}
        data-add-line
      >
        Add item
      </Button>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Issue
// ---------------------------------------------------------------------------

export const IssueForm = ({
  data,
  people,
  departments,
  requireSignature,
  canOverride,
  initialRoomId,
  initialPersonId,
  doneHref = '/supplies/issues/'
}: {
  data: Data
  people: PersonOption[]
  departments: { id: string; name: string }[]
  requireSignature: boolean
  canOverride: boolean
  initialRoomId?: string
  initialPersonId?: string

  /** Where to go after issuing, with the issue's id appended. */
  doneHref?: string
}) => {
  const { pending, router, startTransition } = useSubmit()
  const [roomId, setRoomId] = useState(initialRoomId || (data.rooms.length === 1 ? data.rooms[0].id : ''))
  const [search, setSearch] = useState('')
  const [personId, setPersonId] = useState(initialPersonId || '')
  const [recipientName, setRecipientName] = useState('')
  const [departmentId, setDepartmentId] = useState('')
  const [lines, setLines] = useState<CartLine[]>([emptyLine()])
  const [signature, setSignature] = useState<string | null>(null)
  const [note, setNote] = useState('')
  const [override, setOverride] = useState('')
  const [missing, setMissing] = useState<Record<string, string[]>>({})
  const person = people.find(row => row.id === personId)

  const matches = useMemo(() => {
    const term = search.trim().toLowerCase()

    if (!term) return people.slice(0, 50)

    return people
      .filter(row => row.name.toLowerCase().includes(term) || (row.employee_number || '').toLowerCase().includes(term))
      .slice(0, 50)
  }, [people, search])

  const itemIds = lines
    .map(line => line.item_id)
    .filter(Boolean)
    .join(',')

  useEffect(() => {
    const ids = itemIds ? itemIds.split(',') : []
    const needs = ids.filter(id => data.items.find(item => item.id === id)?.has_training)

    if (!personId || !needs.length) return void setMissing({})
    let live = true

    checkIssueTraining(personId, needs).then(result => {
      if (live) setMissing(result.missing)
    })

    return () => {
      live = false
    }
  }, [personId, itemIds, data.items])

  const anyMissing = Object.values(missing).some(list => list.length)

  const items = new Map(
    data.items.map(item => [
      item.id,
      {
        id: item.id,
        name: item.name,
        serial_tracking: item.serial_tracking,
        lot_tracking: item.lot_tracking,
        assign_to_employee: item.assign_to_employee,
        has_variants: item.variants.length > 0
      }
    ])
  )

  return (
    <form
      className='flex max-w-4xl flex-col gap-4'
      data-issue-form
      onSubmit={event => {
        event.preventDefault()

        const problems = cartProblems(
          { personnel_id: personId || null, recipient_name: recipientName, signature, lines },
          items,
          { require_signature: requireSignature }
        )

        if (!roomId) problems.unshift('Choose the supply room it is issued from.')
        if (anyMissing && !override.trim()) problems.push('The person needs current training for an item on the list.')
        if (problems.length) return void toast('error', problems[0])
        startTransition(async () => {
          const result = await issueSupplies({
            supply_location_id: roomId,
            personnel_id: personId,
            department_id: departmentId,
            recipient_name: recipientName,
            signature_data_url: signature,
            note,
            training_override_reason: anyMissing ? override : '',
            lines
          })

          if (result.error) return void toast('error', result.error)
          toast('success', result.message || 'Issued.')
          router.push(doneHref + result.id)
          router.refresh()
        })
      }}
    >
      <div className='grid gap-4 md:grid-cols-2'>
        <RoomSelect value={roomId} onChange={setRoomId} rooms={data.rooms} name='room' title='From' />
        <label className={label}>
          Department (optional)
          <select value={departmentId} onChange={event => setDepartmentId(event.target.value)} className={field}>
            <option value=''>{person?.department_id ? "The person's department" : 'None'}</option>
            {departments.map(department => (
              <option key={department.id} value={department.id}>
                {department.name}
              </option>
            ))}
          </select>
        </label>
      </div>

      <fieldset className='flex flex-col gap-3 rounded-md border p-4'>
        <legend className='px-1 text-sm font-semibold'>Who is receiving it</legend>
        {person ? (
          <div className='flex flex-wrap items-center gap-3 text-sm' data-recipient={person.name}>
            <span className='font-medium'>
              {person.name}
              {person.employee_number ? (
                <span className='text-textSecondary font-normal'> · {person.employee_number}</span>
              ) : null}
            </span>
            <Button type='button' size='sm' variant='outline' onClick={() => setPersonId('')}>
              Change
            </Button>
          </div>
        ) : (
          <>
            <input
              value={search}
              onChange={event => setSearch(event.target.value)}
              className={field}
              placeholder='Search by name or employee number'
              data-person-search
            />
            <div className='flex max-h-48 flex-col overflow-y-auto rounded-md border' data-person-results>
              {matches.map(row => (
                <button
                  key={row.id}
                  type='button'
                  className='hover:bg-muted px-3 py-1 text-left text-sm'
                  onClick={() => setPersonId(row.id)}
                  data-person={row.employee_number || row.name}
                >
                  {row.name}
                  {row.employee_number ? <span className='text-textSecondary'> · {row.employee_number}</span> : null}
                </button>
              ))}
              {!matches.length ? <span className='text-textSecondary px-3 py-1 text-sm'>No one found.</span> : null}
            </div>
            <label className={label}>
              Or someone not in personnel (a contractor or visitor)
              <input
                value={recipientName}
                onChange={event => setRecipientName(event.target.value)}
                className={field}
                maxLength={160}
                placeholder='Their name'
                data-field='recipient_name'
              />
            </label>
          </>
        )}
      </fieldset>

      <fieldset className='flex flex-col gap-3 rounded-md border p-4'>
        <legend className='px-1 text-sm font-semibold'>Items</legend>
        <LinesEditor lines={lines} setLines={setLines} data={data} roomId={roomId} showAssign missing={missing} />
      </fieldset>

      {anyMissing ? (
        canOverride ? (
          <label className={label}>
            Issue without the training: reason
            <textarea
              value={override}
              onChange={event => setOverride(event.target.value)}
              className={field}
              rows={2}
              maxLength={500}
              data-field='training_override_reason'
            />
            <span className='text-textSecondary text-xs font-normal'>
              Allowed by the settings. The reason is kept on the issue record.
            </span>
          </label>
        ) : (
          <p className='text-destructive text-sm'>
            Remove the items the person isn&apos;t trained for, or ask a supplies manager.
          </p>
        )
      ) : null}

      <label className={label}>
        Note
        <input value={note} onChange={event => setNote(event.target.value)} className={field} maxLength={1000} />
      </label>

      <div className='flex flex-col gap-2' data-signature>
        <p className='text-sm'>
          {person?.name || recipientName || 'The person receiving'} acknowledges receiving the items above and will use
          and care for them as trained.
        </p>
        <SignaturePad onChange={setSignature} label={requireSignature ? 'Signature' : 'Signature (optional)'} />
      </div>

      <Button type='submit' disabled={pending} className='self-start' data-submit-issue>
        {pending ? 'Saving…' : 'Issue supplies'}
      </Button>
    </form>
  )
}

// ---------------------------------------------------------------------------
// Transfer
// ---------------------------------------------------------------------------

export const TransferForm = ({
  data,
  departments,
  initialFromId
}: {
  data: Data
  departments: { id: string; name: string }[]
  initialFromId?: string
}) => {
  const { pending, router, startTransition } = useSubmit()
  const [fromId, setFromId] = useState(initialFromId || '')
  const [toId, setToId] = useState('')
  const [departmentId, setDepartmentId] = useState('')
  const [note, setNote] = useState('')
  const [lines, setLines] = useState<CartLine[]>([emptyLine()])

  return (
    <form
      className='flex max-w-4xl flex-col gap-4'
      data-transfer-form
      onSubmit={event => {
        event.preventDefault()
        if (!fromId || !toId) return void toast('error', 'Choose where the stock is moving from and to.')
        if (fromId === toId) return void toast('error', 'Choose a different supply room to move it to.')
        startTransition(async () => {
          const result = await transferStock({
            from_supply_location_id: fromId,
            to_supply_location_id: toId,
            department_id: departmentId,
            note,
            lines
          })

          if (result.error) return void toast('error', result.error)
          toast('success', result.message || 'Moved.')
          router.push('/supplies/rooms/' + toId)
          router.refresh()
        })
      }}
    >
      <div className='grid gap-4 md:grid-cols-3'>
        <RoomSelect value={fromId} onChange={setFromId} rooms={data.rooms} name='from' title='From' />
        <RoomSelect
          value={toId}
          onChange={setToId}
          rooms={data.rooms.filter(room => room.id !== fromId)}
          name='to'
          title='To'
        />
        <label className={label}>
          For department (optional)
          <select value={departmentId} onChange={event => setDepartmentId(event.target.value)} className={field}>
            <option value=''>None</option>
            {departments.map(department => (
              <option key={department.id} value={department.id}>
                {department.name}
              </option>
            ))}
          </select>
        </label>
      </div>
      <fieldset className='flex flex-col gap-3 rounded-md border p-4'>
        <legend className='px-1 text-sm font-semibold'>Items</legend>
        <LinesEditor lines={lines} setLines={setLines} data={data} roomId={fromId} showAssign={false} />
      </fieldset>
      <label className={label}>
        Note
        <input value={note} onChange={event => setNote(event.target.value)} className={field} maxLength={500} />
      </label>
      <Button type='submit' disabled={pending} className='self-start' data-submit-transfer>
        {pending ? 'Saving…' : 'Move stock'}
      </Button>
    </form>
  )
}

// ---------------------------------------------------------------------------
// Adjust
// ---------------------------------------------------------------------------

export const AdjustForm = ({
  data,
  initialRoomId,
  initialItemId
}: {
  data: Data
  initialRoomId?: string
  initialItemId?: string
}) => {
  const { pending, router, startTransition } = useSubmit()
  const [roomId, setRoomId] = useState(initialRoomId || '')
  const [itemId, setItemId] = useState(initialItemId || '')
  const [variantId, setVariantId] = useState('')
  const [lotId, setLotId] = useState('')
  const [quantity, setQuantity] = useState('')
  const [reason, setReason] = useState('')
  const [counted, setCounted] = useState(true)
  const items = data.items.filter(item => !item.serial_tracking)
  const item = items.find(row => row.id === itemId)

  const lots = item?.lot_tracking
    ? data.lots.filter(
        lot =>
          lot.item_id === item.id &&
          (lot.variant_id || null) === (variantId || null) &&
          lot.supply_location_id === roomId
      )
    : []

  const lot = lots.find(row => row.id === lotId)

  const current = lot
    ? lot.quantity
    : item
      ? available(data.stock, item.id, variantId || null, roomId)?.on_hand || 0
      : null

  return (
    <form
      className='flex max-w-3xl flex-col gap-4'
      data-adjust-form
      onSubmit={event => {
        event.preventDefault()
        if (!reason.trim()) return void toast('error', 'Give a reason for the adjustment.')
        startTransition(async () => {
          const result = await adjustStock({
            supply_location_id: roomId,
            item_id: itemId,
            variant_id: variantId,
            lot_id: lotId,
            quantity,
            reason,
            counted
          })

          if (result.error) return void toast('error', result.error)
          toast('success', result.message || 'Adjusted.')
          router.push('/supplies/items/' + itemId)
          router.refresh()
        })
      }}
    >
      <div className='grid gap-4 md:grid-cols-2'>
        <RoomSelect value={roomId} onChange={setRoomId} rooms={data.rooms} name='room' />
        <ItemSelect
          value={itemId}
          onChange={value => {
            setItemId(value)
            setVariantId('')
            setLotId('')
          }}
          items={items}
          name='item'
        />
        <SizeSelect item={item} value={variantId} onChange={setVariantId} name='variant' />
        {item?.lot_tracking ? (
          <label className={label}>
            Lot
            <select value={lotId} onChange={event => setLotId(event.target.value)} className={field} data-field='lot'>
              <option value=''>Choose</option>
              {lots.map(row => (
                <option key={row.id} value={row.id}>
                  {row.lot_number}: {formatQuantity(row.quantity)}
                  {row.expires_on ? `, expires ${formatDate(row.expires_on)}` : ''}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        <label className={label}>
          Quantity actually on hand
          <input
            value={quantity}
            onChange={event => setQuantity(event.target.value)}
            className={field}
            inputMode='decimal'
            data-field='quantity'
          />
          {current !== null && roomId ? (
            <span className='text-textSecondary text-xs font-normal'>Recorded now: {formatQuantity(current)}</span>
          ) : null}
        </label>
      </div>
      <label className={label}>
        Reason
        <input
          value={reason}
          onChange={event => setReason(event.target.value)}
          className={field}
          maxLength={300}
          placeholder='Count, damaged, found, expired and thrown out ...'
          data-field='reason'
        />
      </label>
      <label className='flex items-center gap-2 text-sm'>
        <input type='checkbox' checked={counted} onChange={event => setCounted(event.target.checked)} />
        This is a physical count (records when the shelf was last counted)
      </label>
      <p className='text-textSecondary text-xs'>
        Serialized items aren&apos;t adjusted here: mark the unit lost or retired from the item&apos;s page.
      </p>
      <Button type='submit' disabled={pending || !roomId || !itemId} className='self-start' data-submit-adjust>
        {pending ? 'Saving…' : 'Adjust stock'}
      </Button>
    </form>
  )
}

// ---------------------------------------------------------------------------
// Return (supplies that weren't assigned)
// ---------------------------------------------------------------------------

export const ReturnForm = ({ data, people }: { data: Data; people: PersonOption[] }) => {
  const { pending, router, startTransition } = useSubmit()
  const [roomId, setRoomId] = useState(data.rooms.length === 1 ? data.rooms[0].id : '')
  const [itemId, setItemId] = useState('')
  const [variantId, setVariantId] = useState('')
  const [quantity, setQuantity] = useState('1')
  const [lotNumber, setLotNumber] = useState('')
  const [unitIds, setUnitIds] = useState<string[]>([])
  const [personId, setPersonId] = useState('')
  const [condition, setCondition] = useState('good')
  const [reason, setReason] = useState('')
  const item = data.items.find(row => row.id === itemId)

  const units = item?.serial_tracking
    ? data.units.filter(
        unit =>
          unit.item_id === item.id && (unit.variant_id || null) === (variantId || null) && unit.status === 'issued'
      )
    : []

  const lotNumbers = item?.lot_tracking
    ? [...new Set(data.lots.filter(lot => lot.item_id === item.id).map(lot => lot.lot_number))]
    : []

  return (
    <form
      className='flex max-w-3xl flex-col gap-4'
      data-return-form
      onSubmit={event => {
        event.preventDefault()
        startTransition(async () => {
          const result = await returnSupplies({
            supply_location_id: roomId,
            item_id: itemId,
            variant_id: variantId,
            quantity,
            lot_number: lotNumber,
            serial_ids: unitIds,
            personnel_id: personId,
            condition,
            reason
          })

          if (result.error) return void toast('error', result.error)
          toast('success', result.message || 'Returned.')
          router.push('/supplies/items/' + itemId)
          router.refresh()
        })
      }}
    >
      <p className='text-textSecondary text-sm'>
        For supplies handed out but not assigned (a spare box coming back). PPE assigned to a person is returned from
        the PPE assigned list.
      </p>
      <div className='grid gap-4 md:grid-cols-2'>
        <RoomSelect value={roomId} onChange={setRoomId} rooms={data.rooms} name='room' title='Back to' />
        <ItemSelect
          value={itemId}
          onChange={value => {
            setItemId(value)
            setVariantId('')
            setUnitIds([])
          }}
          items={data.items}
          name='item'
        />
        <SizeSelect item={item} value={variantId} onChange={setVariantId} name='variant' />
        <label className={label}>
          Quantity
          <input
            value={quantity}
            onChange={event => setQuantity(event.target.value)}
            className={field}
            inputMode='decimal'
            disabled={item?.serial_tracking}
            data-field='quantity'
          />
        </label>
        {item?.lot_tracking ? (
          <label className={label}>
            Lot number
            <input
              value={lotNumber}
              onChange={event => setLotNumber(event.target.value)}
              className={field}
              list='return-lots'
              maxLength={60}
              data-field='lot_number'
            />
            <datalist id='return-lots'>
              {lotNumbers.map(value => (
                <option key={value} value={value} />
              ))}
            </datalist>
          </label>
        ) : null}
        <label className={label}>
          Returned by (optional)
          <select value={personId} onChange={event => setPersonId(event.target.value)} className={field}>
            <option value=''>Not recorded</option>
            {people.map(person => (
              <option key={person.id} value={person.id}>
                {person.name}
                {person.employee_number ? ` · ${person.employee_number}` : ''}
              </option>
            ))}
          </select>
        </label>
      </div>
      {item?.serial_tracking ? (
        <div className='flex flex-col gap-1'>
          <span className='text-sm font-medium'>Units coming back</span>
          {units.length ? (
            <div className='flex flex-wrap gap-2'>
              {units.map(unit => (
                <label key={unit.id} className='flex items-center gap-1 rounded-md border px-2 py-1 text-sm'>
                  <input
                    type='checkbox'
                    checked={unitIds.includes(unit.id)}
                    onChange={event => {
                      const ids = event.target.checked ? [...unitIds, unit.id] : unitIds.filter(id => id !== unit.id)

                      setUnitIds(ids)
                      setQuantity(String(ids.length))
                    }}
                  />
                  {unit.asset_number}
                </label>
              ))}
            </div>
          ) : (
            <p className='text-textSecondary text-xs'>No issued units of this item.</p>
          )}
          <label className={label}>
            Condition
            <select value={condition} onChange={event => setCondition(event.target.value)} className={field}>
              <option value='good'>Good</option>
              <option value='fair'>Fair</option>
              <option value='damaged'>Damaged (out of service)</option>
              <option value='unsafe'>Unsafe (out of service)</option>
            </select>
          </label>
        </div>
      ) : null}
      <label className={label}>
        Reason
        <input
          value={reason}
          onChange={event => setReason(event.target.value)}
          className={field}
          maxLength={300}
          placeholder='Job finished, wrong size ...'
          data-field='reason'
        />
      </label>
      <Button type='submit' disabled={pending || !roomId || !itemId} className='self-start' data-submit-return>
        {pending ? 'Saving…' : 'Record return'}
      </Button>
    </form>
  )
}
