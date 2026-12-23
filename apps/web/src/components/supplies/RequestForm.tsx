'use client'

import { useMemo, useState, useTransition } from 'react'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { toast } from '@repo/ui/utils/toast'

import type { OfferedItem } from '@/lib/forgeSupplyRequests'
import type { RequesterKind, RequestLineInput, StockDisplay } from '@/lib/forgeSupplyRules'
import {
  formatQuantity,
  REQUEST_PRIORITIES,
  REQUEST_PRIORITY_LABELS,
  REQUESTER_KIND_LABELS,
  requestLinesPayload,
  requestProblems,
  stationStockText
} from '@/lib/forgeSupplyRules'

import { field } from './ItemForm'

/**
 * Port slice 28b: the supply request form, used by the supplies team (a request for someone), by a person asking for
 * themselves, and at a QR request station. It offers only what can be requested from the room (narrowed by the
 * station's catalog); the database checks everything again.
 */

export type RequestRoomOption = { id: string; name: string; location_name: string | null }

export type RequestStationRules = {
  allow_contractors: boolean
  allow_custom_items: boolean
  allow_urgent: boolean
  allow_notes: boolean
  allow_out_of_stock: boolean
}

export type RequestFormValues = {
  supply_location_id: string
  requester_kind: RequesterKind
  personnel_id: string
  requester_name: string
  requester_company: string
  requester_phone: string
  work_area: string
  priority: string
  needed_by: string
  notes: string
  lines: ReturnType<typeof requestLinesPayload>
}

type Result = { error?: string; message?: string; id?: string; href?: string }

const label = 'flex flex-col gap-1 text-sm font-medium'

const emptyLine = (): RequestLineInput & { key: string; custom: boolean } => ({
  key: Math.random().toString(36).slice(2),
  item_id: null,
  variant_id: null,
  custom_name: '',
  quantity: '1',
  custom: false
})

export const RequestForm = ({
  mode,
  rooms,
  itemsByRoom,
  stockDisplay,
  station,
  people = [],
  forName = null,
  guest = false,
  identifyHref = null,
  initialRoomId,
  submit,
  doneHref,
  initial
}: {

  /** staff: the supplies team records a request for someone; self: asking for yourself; scan: at a request station. */
  mode: 'staff' | 'self' | 'scan'
  rooms: RequestRoomOption[]
  itemsByRoom: Record<string, OfferedItem[]>
  stockDisplay: StockDisplay
  station: RequestStationRules | null
  people?: { id: string; name: string; employee_number: string | null }[]

  /** The person asking for themselves (self, or an identified employee at a station). */
  forName?: string | null

  /** A station visitor who isn't identified: contractors and visitors only. */
  guest?: boolean
  identifyHref?: string | null
  initialRoomId?: string

  /** Null when it wasn't answered yet and the caller shows what happens next (the Field app's queue). */
  submit: (values: RequestFormValues) => Promise<Result | null>
  doneHref: string

  /** Values to start from: a request the server refused. */
  initial?: Partial<RequestFormValues>
}) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [roomId, setRoomId] = useState((initial?.supply_location_id && rooms.some(room => room.id === initial.supply_location_id) && initial.supply_location_id) || initialRoomId || (rooms.length === 1 ? rooms[0].id : ''))
  const [kind, setKind] = useState<RequesterKind>(guest ? 'contractor' : 'employee')
  const [personId, setPersonId] = useState('')
  const [search, setSearch] = useState('')
  const [name, setName] = useState('')
  const [company, setCompany] = useState('')
  const [phone, setPhone] = useState('')
  const [workArea, setWorkArea] = useState(initial?.work_area || '')
  const [priority, setPriority] = useState(initial?.priority || 'routine')
  const [neededBy, setNeededBy] = useState(initial?.needed_by || '')
  const [notes, setNotes] = useState(initial?.notes || '')

  const [lines, setLines] = useState(() =>
    initial?.lines?.length
      ? initial.lines.map(line => ({ ...emptyLine(), item_id: line.item_id || null, variant_id: line.variant_id || null, custom_name: line.custom_name || '', quantity: String(line.quantity ?? '1'), custom: Boolean(line.custom_name) }))
      : [emptyLine()]
  )

  const offered = useMemo(() => itemsByRoom[roomId] || [], [itemsByRoom, roomId])
  const items = useMemo(() => new Map(offered.map(item => [item.item_id, item])), [offered])
  const allowCustom = station ? station.allow_custom_items : true
  const allowUrgent = station ? station.allow_urgent : true
  const allowNotes = station ? station.allow_notes : true

  const kinds: RequesterKind[] = guest
    ? ['contractor', 'visitor']
    : mode === 'staff'
      ? ['employee', 'contractor', 'visitor']
      : ['employee']

  const shownPeople = search.trim()
    ? people.filter(person =>
        (person.name + ' ' + (person.employee_number || '')).toLowerCase().includes(search.trim().toLowerCase())
      )
    : people

  const update = (key: string, patch: Partial<RequestLineInput & { custom: boolean }>) =>
    setLines(current => current.map(line => (line.key === key ? { ...line, ...patch } : line)))

  return (
    <form
      className='flex max-w-3xl flex-col gap-4'
      data-request-form={mode}
      onSubmit={event => {
        event.preventDefault()

        const problems = requestProblems(
          {
            requester_kind: kind,

            // The person asking for themselves is set by the server.
            personnel_id: mode === 'staff' ? personId || null : kind === 'employee' ? 'self' : null,
            requester_name: name,
            lines
          },
          items,
          station
        )

        if (!roomId) problems.unshift('Choose the supply room to request from.')
        if (problems.length) return void toast('error', problems[0])
        startTransition(async () => {
          const result = await submit({
            supply_location_id: roomId,
            requester_kind: kind,
            personnel_id: personId,
            requester_name: name,
            requester_company: company,
            requester_phone: phone,
            work_area: workArea,
            priority,
            needed_by: neededBy,
            notes: allowNotes ? notes : '',
            lines: requestLinesPayload(lines)
          })

          if (!result) return
          if (result.error) return void toast('error', result.error)
          toast('success', result.message || 'Request sent.')
          router.push(result.href || doneHref + (result.id || ''))
          router.refresh()
        })
      }}
    >
      {rooms.length > 1 || mode !== 'scan' ? (
        <label className={label}>
          Supply room
          <select
            value={roomId}
            onChange={event => {
              setRoomId(event.target.value)
              setLines([emptyLine()])
            }}
            className={field}
            data-field='supply_location_id'
          >
            <option value=''>Choose</option>
            {rooms.map(room => (
              <option key={room.id} value={room.id}>
                {room.name}
                {room.location_name ? ` (${room.location_name})` : ''}
              </option>
            ))}
          </select>
        </label>
      ) : null}

      <fieldset className='flex flex-col gap-3 rounded-md border p-3'>
        <legend className='px-1 text-sm font-medium'>Who the supplies are for</legend>
        {forName && !guest ? (
          <p className='text-sm' data-request-for>
            {forName}
          </p>
        ) : (
          <>
            {kinds.length > 1 ? (
              <div className='flex flex-wrap gap-4 text-sm'>
                {kinds.map(option => (
                  <label key={option} className='flex items-center gap-2'>
                    <input
                      type='radio'
                      name='requester_kind'
                      value={option}
                      checked={kind === option}
                      onChange={() => setKind(option)}
                      data-requester-kind={option}
                    />
                    {REQUESTER_KIND_LABELS[option]}
                  </label>
                ))}
              </div>
            ) : null}
            {kind === 'employee' && mode === 'staff' ? (
              <div className='grid gap-3 sm:grid-cols-2'>
                <label className={label}>
                  Find a person
                  <input
                    value={search}
                    onChange={event => setSearch(event.target.value)}
                    className={field}
                    placeholder='Name or employee number'
                  />
                </label>
                <label className={label}>
                  Person
                  <select
                    value={personId}
                    onChange={event => setPersonId(event.target.value)}
                    className={field}
                    data-field='personnel_id'
                  >
                    <option value=''>Choose</option>
                    {shownPeople.slice(0, 300).map(person => (
                      <option key={person.id} value={person.id}>
                        {person.name}
                        {person.employee_number ? ` (${person.employee_number})` : ''}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            ) : null}
            {kind !== 'employee' ? (
              <div className='grid gap-3 sm:grid-cols-3'>
                <label className={label}>
                  Name
                  <input
                    value={name}
                    onChange={event => setName(event.target.value)}
                    className={field}
                    maxLength={160}
                    data-field='requester_name'
                  />
                </label>
                <label className={label}>
                  Company
                  <input
                    value={company}
                    onChange={event => setCompany(event.target.value)}
                    className={field}
                    maxLength={160}
                    data-field='requester_company'
                  />
                </label>
                <label className={label}>
                  Phone
                  <input
                    value={phone}
                    onChange={event => setPhone(event.target.value)}
                    className={field}
                    maxLength={40}
                    inputMode='tel'
                    data-field='requester_phone'
                  />
                </label>
              </div>
            ) : null}
            {guest && identifyHref ? (
              <p className='text-textSecondary text-sm'>
                Employee?{' '}
                <Link href={identifyHref} className='text-primary underline'>
                  Enter your employee number
                </Link>{' '}
                so the request is yours.
              </p>
            ) : null}
          </>
        )}
      </fieldset>

      <fieldset className='flex flex-col gap-3 rounded-md border p-3' data-request-lines>
        <legend className='px-1 text-sm font-medium'>What you need</legend>
        {roomId && !offered.length && !allowCustom ? (
          <p className='text-textSecondary text-sm'>Nothing can be requested from this supply room right now.</p>
        ) : null}
        {lines.map((line, index) => {
          const item = line.item_id ? items.get(line.item_id) : undefined
          const stock = item ? stationStockText(item.available, stockDisplay) : null

          return (
            <div
              key={line.key}
              className='grid gap-2 border-b pb-3 last:border-0 sm:grid-cols-[2fr_1fr_6rem_auto]'
              data-request-line={index}
            >
              {line.custom ? (
                <label className={label}>
                  Item not on the list
                  <input
                    value={line.custom_name}
                    onChange={event => update(line.key, { custom_name: event.target.value })}
                    className={field}
                    maxLength={160}
                    placeholder='What do you need?'
                    data-field='custom_name'
                  />
                </label>
              ) : (
                <label className={label}>
                  Item
                  <select
                    value={line.item_id || ''}
                    onChange={event => update(line.key, { item_id: event.target.value || null, variant_id: null })}
                    className={field}
                    disabled={!roomId}
                    data-field='item_id'
                  >
                    <option value=''>{roomId ? 'Choose' : 'Choose the supply room first'}</option>
                    {offered.map(option => (
                      <option key={option.item_id} value={option.item_id}>
                        {option.name}
                        {stationStockText(option.available, stockDisplay)
                          ? ` · ${stationStockText(option.available, stockDisplay)}`
                          : ''}
                      </option>
                    ))}
                  </select>
                  {item ? (
                    <span className='text-textSecondary text-xs font-normal' data-line-stock>
                      {[
                        stock,
                        item.max_per_request !== null
                          ? `At most ${formatQuantity(item.max_per_request)} at a time`
                          : null,
                        item.unit_of_measure
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                  ) : null}
                </label>
              )}
              {item?.variants.length ? (
                <label className={label}>
                  Size
                  <select
                    value={line.variant_id || ''}
                    onChange={event => update(line.key, { variant_id: event.target.value || null })}
                    className={field}
                    data-field='variant_id'
                  >
                    <option value=''>Choose</option>
                    {item.variants.map(variant => (
                      <option key={variant.id} value={variant.id}>
                        {variant.name}
                      </option>
                    ))}
                  </select>
                </label>
              ) : (
                <span />
              )}
              <label className={label}>
                Quantity
                <input
                  value={line.quantity}
                  onChange={event => update(line.key, { quantity: event.target.value })}
                  className={field}
                  inputMode='decimal'
                  data-field='quantity'
                />
              </label>
              <div className='flex items-end'>
                {lines.length > 1 ? (
                  <Button
                    type='button'
                    variant='ghost'
                    size='sm'
                    onClick={() => setLines(current => current.filter(other => other.key !== line.key))}
                  >
                    Remove
                  </Button>
                ) : null}
              </div>
            </div>
          )
        })}
        <div className='flex flex-wrap gap-2'>
          <Button
            type='button'
            variant='outline'
            size='sm'
            onClick={() => setLines(current => [...current, emptyLine()])}
            data-add-line
          >
            Add an item
          </Button>
          {allowCustom ? (
            <Button
              type='button'
              variant='outline'
              size='sm'
              onClick={() => setLines(current => [...current, { ...emptyLine(), custom: true }])}
              data-add-custom
            >
              Something not on the list
            </Button>
          ) : null}
        </div>
      </fieldset>

      <div className='grid gap-3 sm:grid-cols-3'>
        <label className={label}>
          Priority
          <select
            value={priority}
            onChange={event => setPriority(event.target.value)}
            className={field}
            data-field='priority'
          >
            {REQUEST_PRIORITIES.filter(option => option !== 'urgent' || allowUrgent).map(option => (
              <option key={option} value={option}>
                {REQUEST_PRIORITY_LABELS[option]}
              </option>
            ))}
          </select>
        </label>
        <label className={label}>
          Needed by
          <input
            type='date'
            value={neededBy}
            onChange={event => setNeededBy(event.target.value)}
            className={field}
            data-field='needed_by'
          />
        </label>
        <label className={label}>
          Work area
          <input
            value={workArea}
            onChange={event => setWorkArea(event.target.value)}
            className={field}
            maxLength={160}
            data-field='work_area'
          />
        </label>
      </div>

      {allowNotes ? (
        <label className={label}>
          Notes
          <textarea
            value={notes}
            onChange={event => setNotes(event.target.value)}
            className={field}
            rows={3}
            maxLength={2000}
            data-field='notes'
          />
        </label>
      ) : null}

      <Button type='submit' disabled={pending} className='self-start' data-submit-request>
        {pending ? 'Sending…' : mode === 'staff' ? 'Save request' : 'Send request'}
      </Button>
    </form>
  )
}
