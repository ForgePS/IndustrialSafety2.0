'use client'

import { useState, useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { toast } from '@repo/ui/utils/toast'

import { saveStation } from '@/app/(back)/supplies/requestActions'
import type { StationCatalogMode, StockDisplay } from '@/lib/forgeSupplyRules'
import {
  STATION_CATALOG_LABELS,
  STATION_CATALOG_MODES,
  STOCK_DISPLAY_LABELS,
  STOCK_DISPLAYS
} from '@/lib/forgeSupplyRules'

import { field } from './ItemForm'

/**
 * Port slice 28b: add or edit a QR request station: which supply room it takes requests for, what it offers, how much
 * stock it shows, who may use it (contractors and visitors, or employees only) and who hears about new requests.
 */

export type StationFormValues = {
  name: string
  description: string
  supply_location_id: string
  work_area: string
  allow_contractors: boolean
  allow_custom_items: boolean
  allow_urgent: boolean
  allow_notes: boolean
  catalog_mode: StationCatalogMode
  category_ids: string[]
  item_ids: string[]
  stock_display: StockDisplay
  allow_out_of_stock: boolean
  notify_user_ids: string[]
  status: 'active' | 'inactive'
}

type Choice = { id: string; name: string }

const label = 'flex flex-col gap-1 text-sm font-medium'

const Checks = ({
  options,
  value,
  onChange,
  name
}: {
  options: Choice[]
  value: string[]
  onChange: (value: string[]) => void
  name: string
}) => (
  <div className='flex max-h-56 flex-col gap-1 overflow-y-auto rounded-md border p-2 text-sm' data-field={name}>
    {options.length ? (
      options.map(option => (
        <label key={option.id} className='flex items-center gap-2'>
          <input
            type='checkbox'
            checked={value.includes(option.id)}
            onChange={event =>
              onChange(event.target.checked ? [...value, option.id] : value.filter(id => id !== option.id))
            }
            data-option={option.name}
          />
          {option.name}
        </label>
      ))
    ) : (
      <span className='text-textSecondary'>None to choose from.</span>
    )}
  </div>
)

export const StationForm = ({
  stationId,
  initial,
  rooms,
  categories,
  items,
  members
}: {
  stationId?: string
  initial: StationFormValues
  rooms: (Choice & { location_name: string | null })[]
  categories: Choice[]
  items: Choice[]
  members: Choice[]
}) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [values, setValues] = useState(initial)

  const set = <K extends keyof StationFormValues>(key: K, value: StationFormValues[K]) =>
    setValues(current => ({ ...current, [key]: value }))

  const toggle = (
    key: 'allow_contractors' | 'allow_custom_items' | 'allow_urgent' | 'allow_notes' | 'allow_out_of_stock',
    text: string,
    help?: string
  ) => (
    <label className='flex items-start gap-2 text-sm'>
      <input
        type='checkbox'
        checked={values[key]}
        onChange={event => set(key, event.target.checked)}
        className='mt-1'
        data-field={key}
      />
      <span>
        {text}
        {help ? <span className='text-textSecondary block text-xs'>{help}</span> : null}
      </span>
    </label>
  )

  return (
    <form
      className='flex max-w-3xl flex-col gap-4'
      data-station-form={stationId ? 'edit' : 'new'}
      onSubmit={event => {
        event.preventDefault()
        if (!values.name.trim()) return void toast('error', 'Give the station a name.')
        if (!values.supply_location_id)
          return void toast('error', 'Choose the supply room the station takes requests for.')
        if (values.catalog_mode === 'categories' && !values.category_ids.length)
          return void toast('error', 'Choose at least one category.')
        if (values.catalog_mode === 'items' && !values.item_ids.length)
          return void toast('error', 'Choose at least one item.')
        startTransition(async () => {
          const result = await saveStation(stationId || null, values)

          if (result.error) return void toast('error', result.error)
          toast('success', result.message || 'Saved.')
          router.push('/supplies/stations/' + (result.id || stationId))
          router.refresh()
        })
      }}
    >
      <div className='grid gap-4 md:grid-cols-2'>
        <label className={label}>
          Name
          <input
            value={values.name}
            onChange={event => set('name', event.target.value)}
            className={field}
            maxLength={120}
            data-field='name'
          />
        </label>
        <label className={label}>
          Supply room
          <select
            value={values.supply_location_id}
            onChange={event => set('supply_location_id', event.target.value)}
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
        <label className={label}>
          Work area
          <input
            value={values.work_area}
            onChange={event => set('work_area', event.target.value)}
            className={field}
            maxLength={160}
            data-field='work_area'
          />
          <span className='text-textSecondary text-xs font-normal'>
            Filled in on requests made here, e.g. &quot;Line 3&quot;.
          </span>
        </label>
        <label className={label}>
          Status
          <select
            value={values.status}
            onChange={event => set('status', event.target.value as 'active' | 'inactive')}
            className={field}
            data-field='status'
          >
            <option value='active'>Taking requests</option>
            <option value='inactive'>Paused</option>
          </select>
        </label>
      </div>
      <label className={label}>
        Description
        <textarea
          value={values.description}
          onChange={event => set('description', event.target.value)}
          className={field}
          rows={2}
          maxLength={1000}
        />
      </label>

      <fieldset className='flex flex-col gap-3 rounded-md border p-3'>
        <legend className='px-1 text-sm font-medium'>What it offers</legend>
        <label className={label}>
          Items
          <select
            value={values.catalog_mode}
            onChange={event => set('catalog_mode', event.target.value as StationCatalogMode)}
            className={field}
            data-field='catalog_mode'
          >
            {STATION_CATALOG_MODES.map(mode => (
              <option key={mode} value={mode}>
                {STATION_CATALOG_LABELS[mode]}
              </option>
            ))}
          </select>
          <span className='text-textSecondary text-xs font-normal'>
            Only items marked as requestable by employees are ever offered.
          </span>
        </label>
        {values.catalog_mode === 'categories' ? (
          <Checks
            options={categories}
            value={values.category_ids}
            onChange={value => set('category_ids', value)}
            name='category_ids'
          />
        ) : null}
        {values.catalog_mode === 'items' ? (
          <Checks options={items} value={values.item_ids} onChange={value => set('item_ids', value)} name='item_ids' />
        ) : null}
        <label className={label}>
          Stock shown
          <select
            value={values.stock_display}
            onChange={event => set('stock_display', event.target.value as StockDisplay)}
            className={field}
            data-field='stock_display'
          >
            {STOCK_DISPLAYS.map(display => (
              <option key={display} value={display}>
                {STOCK_DISPLAY_LABELS[display]}
              </option>
            ))}
          </select>
        </label>
        {toggle('allow_out_of_stock', 'Take requests for items that are out of stock')}
        {toggle('allow_custom_items', 'Take requests for items not on the list')}
      </fieldset>

      <fieldset className='flex flex-col gap-3 rounded-md border p-3'>
        <legend className='px-1 text-sm font-medium'>Who can use it</legend>
        {toggle(
          'allow_contractors',
          'Contractors and visitors can request without an employee number',
          'Off: only employees who enter their employee number (or sign in) can request here.'
        )}
        {toggle('allow_urgent', 'Allow urgent requests')}
        {toggle('allow_notes', 'Allow notes on requests')}
      </fieldset>

      <fieldset className='flex flex-col gap-2 rounded-md border p-3'>
        <legend className='px-1 text-sm font-medium'>Who hears about new requests</legend>
        <span className='text-textSecondary text-xs'>
          Leave empty to tell everyone who can issue supplies at the supply room&apos;s location.
        </span>
        <Checks
          options={members}
          value={values.notify_user_ids}
          onChange={value => set('notify_user_ids', value)}
          name='notify_user_ids'
        />
      </fieldset>

      <Button type='submit' disabled={pending} className='self-start' data-submit-station>
        {pending ? 'Saving…' : stationId ? 'Save station' : 'Add station'}
      </Button>
    </form>
  )
}
