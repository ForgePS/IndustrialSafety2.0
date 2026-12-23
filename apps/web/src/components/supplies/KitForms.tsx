'use client'

import { useState, useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { toast } from '@repo/ui/utils/toast'

import type { ItemChoice, RoomChoice } from '@/app/(back)/supplies/purchasingData'
import { checkKit, restockKit, saveKit, setKitStatus } from '@/app/(back)/supplies/purchasingActions'
import { appPath } from '@/lib/appPath'
import { formatQuantity, KIT_TYPE_LABELS, KIT_TYPES, kitShortfall } from '@/lib/forgeSupplyRules'

import { field } from './ItemForm'
import type { KitContentRow } from './formLines'
import { newContent } from './formLines'
import { ActionDialog, ConfirmButton, label } from './SupplyDialog'

/** Port slice 28c: set up a kit and its contents, check it, restock it from a supply room, and take it out of service. */

export type KitFormValues = {
  name: string
  kit_type: string
  supply_location_id: string
  placement: string
  check_interval_days: string
  notes: string
  contents: KitContentRow[]
}

export const KitForm = ({
  kitId,
  initial,
  rooms,
  items
}: {
  kitId?: string
  initial: KitFormValues
  rooms: RoomChoice[]
  items: ItemChoice[]
}) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [values, setValues] = useState(initial)

  const set = (key: Exclude<keyof KitFormValues, 'contents'>, value: string) =>
    setValues(current => ({ ...current, [key]: value }))

  const change = (key: string, data: Partial<KitFormValues['contents'][number]>) =>
    setValues(current => ({
      ...current,
      contents: current.contents.map(line => (line.key === key ? { ...line, ...data } : line))
    }))

  const stockable = items.filter(item => !item.serialized)

  return (
    <form
      className='flex max-w-3xl flex-col gap-4'
      data-kit-form={kitId ? 'edit' : 'new'}
      onSubmit={event => {
        event.preventDefault()
        if (!values.name.trim()) return void toast('error', "Enter the kit's name.")
        if (!values.supply_location_id) return void toast('error', 'Choose the supply room the kit is restocked from.')
        const filled = values.contents.filter(line => line.item_id)

        for (const line of filled) {
          const item = items.find(choice => choice.id === line.item_id)

          if (!(Number(line.expected_quantity) > 0))
            return void toast('error', `Enter how many ${item?.name || 'items'} the kit holds.`)
          if (item?.variants.length && !line.variant_id) return void toast('error', `Choose a size for ${item.name}.`)
        }

        startTransition(async () => {
          const result = await saveKit(kitId || null, { ...values, contents: filled })

          if (result.error) return void toast('error', result.error)
          toast('success', result.message || 'Saved.')
          router.push('/supplies/kits/' + (result.id || kitId))
          router.refresh()
        })
      }}
    >
      <div className='grid gap-3 sm:grid-cols-2'>
        <label className={label}>
          Name
          <input
            value={values.name}
            onChange={event => set('name', event.target.value)}
            className={field}
            maxLength={160}
            data-field='name'
          />
        </label>
        <label className={label}>
          Kind
          <select
            value={values.kit_type}
            onChange={event => set('kit_type', event.target.value)}
            className={field}
            data-field='kit_type'
          >
            {KIT_TYPES.map(type => (
              <option key={type} value={type}>
                {KIT_TYPE_LABELS[type]}
              </option>
            ))}
          </select>
        </label>
        <label className={label}>
          Restocked from
          <select
            value={values.supply_location_id}
            onChange={event => set('supply_location_id', event.target.value)}
            className={field}
            data-field='supply_location_id'
          >
            <option value=''>Choose…</option>
            {rooms.map(room => (
              <option key={room.id} value={room.id}>
                {room.name}
                {room.location_name ? ` · ${room.location_name}` : ''}
              </option>
            ))}
          </select>
        </label>
        <label className={label}>
          Where it hangs
          <input
            value={values.placement}
            onChange={event => set('placement', event.target.value)}
            className={field}
            maxLength={200}
            placeholder='Line 3, east wall'
            data-field='placement'
          />
        </label>
        <label className={label}>
          Check every (days)
          <input
            type='number'
            min={1}
            value={values.check_interval_days}
            onChange={event => set('check_interval_days', event.target.value)}
            className={field}
            data-field='check_interval_days'
          />
        </label>
      </div>
      <fieldset className='flex flex-col gap-2 rounded-md border p-3' data-kit-contents>
        <legend className='px-1 text-sm font-medium'>Contents</legend>
        {values.contents.map((line, index) => {
          const item = items.find(choice => choice.id === line.item_id)

          return (
            <div key={line.key} className='grid items-end gap-2 sm:grid-cols-[2fr_1fr_6rem_auto]' data-content={index}>
              <select
                value={line.item_id}
                onChange={event => change(line.key, { item_id: event.target.value, variant_id: '' })}
                className={field}
                data-field='item_id'
                aria-label='Item'
              >
                <option value=''>Choose…</option>
                {stockable.map(choice => (
                  <option key={choice.id} value={choice.id}>
                    {choice.name}
                  </option>
                ))}
              </select>
              {item?.variants.length ? (
                <select
                  value={line.variant_id}
                  onChange={event => change(line.key, { variant_id: event.target.value })}
                  className={field}
                  data-field='variant_id'
                  aria-label='Size'
                >
                  <option value=''>Size…</option>
                  {item.variants.map(variant => (
                    <option key={variant.id} value={variant.id}>
                      {variant.name}
                    </option>
                  ))}
                </select>
              ) : (
                <span />
              )}
              <input
                type='number'
                min={0}
                step='any'
                value={line.expected_quantity}
                onChange={event => change(line.key, { expected_quantity: event.target.value })}
                className={field}
                data-field='expected_quantity'
                aria-label='How many'
              />
              <Button
                type='button'
                size='sm'
                variant='ghost'
                onClick={() =>
                  setValues(current => ({
                    ...current,
                    contents: current.contents.filter(other => other.key !== line.key)
                  }))
                }
                aria-label='Remove'
              >
                ✕
              </Button>
            </div>
          )
        })}
        <Button
          type='button'
          size='sm'
          variant='outline'
          className='self-start'
          onClick={() => setValues(current => ({ ...current, contents: [...current.contents, newContent()] }))}
          data-add-content
        >
          Add an item
        </Button>
      </fieldset>
      <label className={label}>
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
      <Button type='submit' disabled={pending} className='self-start' data-save-kit>
        {pending ? 'Saving…' : 'Save kit'}
      </Button>
    </form>
  )
}

export type KitLine = {
  id: string
  label: string
  expected_quantity: number
  current_quantity: number
  expires_on: string | null
  lot_tracking: boolean
}

/** Check a kit: how many of each item are in it in good order (expired items are thrown out), and their expiry. */
export const KitCheckDialog = ({ kitId, lines, today }: { kitId: string; lines: KitLine[]; today: string }) => {
  const blank = () => ({
    checked_on: today,
    notes: '',
    lines: Object.fromEntries(
      lines.map(line => [
        line.id,
        {
          found: formatQuantity(line.expires_on && line.expires_on < today ? 0 : line.current_quantity),
          expires_on: line.expires_on && line.expires_on >= today ? line.expires_on : ''
        }
      ])
    )
  })

  const [values, setValues] = useState(blank)

  return (
    <ActionDialog
      trigger='Check kit'
      title='Check the kit'
      description='Count what is in the kit and usable. Throw out anything expired; it is not counted.'
      saveLabel='Record check'
      name='check-kit'
      variant='default'
      wide
      onOpen={() => setValues(blank())}
      action={() =>
        checkKit(kitId, {
          checked_on: values.checked_on,
          notes: values.notes,
          lines: lines.map(line => ({ content_id: line.id, ...values.lines[line.id] }))
        })
      }
    >
      <label className={label + ' max-w-xs'}>
        Checked on
        <input
          type='date'
          max={today}
          value={values.checked_on}
          onChange={event => setValues(current => ({ ...current, checked_on: event.target.value }))}
          className={field}
          data-field='checked_on'
        />
      </label>
      <table className='w-full text-sm'>
        <thead className='text-textSecondary text-left text-xs uppercase'>
          <tr>
            <th className='py-1'>Item</th>
            <th className='py-1'>Should hold</th>
            <th className='w-28 py-1'>Found</th>
            <th className='py-1'>Earliest expiry</th>
          </tr>
        </thead>
        <tbody>
          {lines.map(line => (
            <tr key={line.id} data-check-line={line.label}>
              <td className='py-1 pr-2'>{line.label}</td>
              <td className='py-1 pr-2'>{formatQuantity(line.expected_quantity)}</td>
              <td className='py-1 pr-2'>
                <input
                  type='number'
                  min={0}
                  step='any'
                  value={values.lines[line.id].found}
                  onChange={event =>
                    setValues(current => ({
                      ...current,
                      lines: { ...current.lines, [line.id]: { ...current.lines[line.id], found: event.target.value } }
                    }))
                  }
                  className={field}
                  data-field='found'
                />
              </td>
              <td className='py-1'>
                <input
                  type='date'
                  value={values.lines[line.id].expires_on}
                  onChange={event =>
                    setValues(current => ({
                      ...current,
                      lines: {
                        ...current.lines,
                        [line.id]: { ...current.lines[line.id], expires_on: event.target.value }
                      }
                    }))
                  }
                  className={field}
                  data-field='expires_on'
                />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <label className={label}>
        Notes
        <textarea
          value={values.notes}
          onChange={event => setValues(current => ({ ...current, notes: event.target.value }))}
          className={field}
          rows={2}
          maxLength={1000}
          data-field='notes'
        />
      </label>
    </ActionDialog>
  )
}

/** Restock a kit from a supply room: what is missing, taken from stock (first-expiring lots first). */
export const KitRestockDialog = ({
  kitId,
  lines,
  rooms,
  homeRoomId
}: {
  kitId: string
  lines: KitLine[]
  rooms: RoomChoice[]
  homeRoomId: string
}) => {
  const blank = () => {
    const short = new Map(kitShortfall(lines).map(line => [line.content_id, line.quantity]))

    return {
      supply_location_id: homeRoomId,
      notes: '',
      lines: Object.fromEntries(
        lines.map(line => [
          line.id,
          { quantity: short.has(line.id) ? formatQuantity(short.get(line.id)) : '', expires_on: '' }
        ])
      )
    }
  }

  const [values, setValues] = useState(blank)

  return (
    <ActionDialog
      trigger='Restock'
      title='Restock the kit'
      description='What goes into the kit leaves the supply room’s stock.'
      saveLabel='Restock'
      name='restock-kit'
      wide
      onOpen={() => setValues(blank())}
      action={() =>
        restockKit(kitId, {
          supply_location_id: values.supply_location_id,
          notes: values.notes,
          lines: lines.map(line => ({ content_id: line.id, ...values.lines[line.id] }))
        })
      }
    >
      <label className={label + ' max-w-sm'}>
        Take from
        <select
          value={values.supply_location_id}
          onChange={event => setValues(current => ({ ...current, supply_location_id: event.target.value }))}
          className={field}
          data-field='supply_location_id'
        >
          {rooms.map(room => (
            <option key={room.id} value={room.id}>
              {room.name}
            </option>
          ))}
        </select>
      </label>
      <table className='w-full text-sm'>
        <thead className='text-textSecondary text-left text-xs uppercase'>
          <tr>
            <th className='py-1'>Item</th>
            <th className='py-1'>In kit</th>
            <th className='w-28 py-1'>Add</th>
            <th className='py-1'>Expires (if not from a lot)</th>
          </tr>
        </thead>
        <tbody>
          {lines.map(line => (
            <tr key={line.id} data-restock-line={line.label}>
              <td className='py-1 pr-2'>{line.label}</td>
              <td className='py-1 pr-2'>
                {formatQuantity(line.current_quantity)} of {formatQuantity(line.expected_quantity)}
              </td>
              <td className='py-1 pr-2'>
                <input
                  type='number'
                  min={0}
                  step='any'
                  value={values.lines[line.id].quantity}
                  onChange={event =>
                    setValues(current => ({
                      ...current,
                      lines: {
                        ...current.lines,
                        [line.id]: { ...current.lines[line.id], quantity: event.target.value }
                      }
                    }))
                  }
                  className={field}
                  data-field='quantity'
                />
              </td>
              <td className='py-1'>
                {line.lot_tracking ? (
                  <span className='text-textSecondary text-xs'>From the lot</span>
                ) : (
                  <input
                    type='date'
                    value={values.lines[line.id].expires_on}
                    onChange={event =>
                      setValues(current => ({
                        ...current,
                        lines: {
                          ...current.lines,
                          [line.id]: { ...current.lines[line.id], expires_on: event.target.value }
                        }
                      }))
                    }
                    className={field}
                    data-field='expires_on'
                  />
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </ActionDialog>
  )
}

export const KitStatusButtons = ({
  kitId,
  status,
  canArchive
}: {
  kitId: string
  status: string
  canArchive: boolean
}) => {
  const [note, setNote] = useState('')

  return (
    <>
      {status === 'out_of_service' ? (
        <ConfirmButton
          label='Back in service'
          name='kit-in-service'
          question='Put the kit back in service?'
          action={() => setKitStatus(kitId, 'in_service')}
        />
      ) : (
        <ActionDialog
          trigger='Out of service'
          title='Take the kit out of service'
          saveLabel='Take out of service'
          name='kit-out-of-service'
          variant='destructive'
          action={() => setKitStatus(kitId, 'out_of_service', note)}
        >
          <label className={label}>
            Why
            <textarea
              value={note}
              onChange={event => setNote(event.target.value)}
              className={field}
              rows={2}
              maxLength={300}
              data-field='note'
            />
          </label>
        </ActionDialog>
      )}
      {canArchive ? (
        <ConfirmButton
          label='Archive'
          name='archive-kit'
          question='Archive this kit? Its checks are kept.'
          action={async () => {
            const result = await setKitStatus(kitId, 'archived')

            if (!result.error) window.location.assign(appPath('/supplies/kits'))

            return result
          }}
        />
      ) : null}
    </>
  )
}
