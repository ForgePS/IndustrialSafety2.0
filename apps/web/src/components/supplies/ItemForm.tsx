'use client'

import { useState, useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { toast } from '@repo/ui/utils/toast'

import { saveItem } from '@/app/(back)/supplies/actions'
import type { InventoryType } from '@/lib/forgeSupplyRules'
import { INVENTORY_TYPE_LABELS, itemNumbers, itemTrackingProblems, trackingFor } from '@/lib/forgeSupplyRules'

export const field = 'bg-background w-full rounded-md border px-3 py-2 text-sm'

export type ItemFormValues = {
  item_number: string
  name: string
  description: string
  category_id: string
  inventory_type: string
  lot_tracking: boolean
  expiration_tracking: boolean
  serial_tracking: boolean
  assign_to_employee: boolean
  unit_of_measure: string
  package_quantity: string
  sku: string
  barcode: string
  upc: string
  manufacturer: string
  model: string
  ppe_category: string
  standards: string
  min_quantity: string
  max_quantity: string
  reorder_point: string
  reorder_quantity: string
  lead_time_days: string
  standard_cost: string
  replace_after_days: string
  inspection_interval_days: string
  required_course_ids: string[]
  allow_requests: boolean
  max_per_request: string
  primary_supply_location_id: string
  notes: string
}

type Choice = { id: string; name: string }

/**
 * Port slice 28: add or edit a catalog item. Choosing what kind of item it is sets the tracking (by unit, by lot,
 * assigned to a person), which can then be changed until the item has stock movements. Problems the database refuses
 * show as you change the tracking.
 */
const ItemForm = ({
  itemId,
  initial,
  categories,
  rooms,
  courses,
  trackingLocked
}: {
  itemId?: string
  initial: ItemFormValues
  categories: Choice[]
  rooms: Choice[]
  courses: { id: string; title: string; is_active: boolean }[]
  trackingLocked: boolean
}) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [values, setValues] = useState(initial)

  const set = (key: keyof ItemFormValues) => (event: { target: { value: string } }) =>
    setValues(current => ({ ...current, [key]: event.target.value }))

  const check = (key: keyof ItemFormValues) => (event: { target: { checked: boolean } }) =>
    setValues(current => ({ ...current, [key]: event.target.checked }))

  const problems = itemTrackingProblems({
    inventory_type: values.inventory_type as InventoryType,
    lot_tracking: values.lot_tracking,
    serial_tracking: values.serial_tracking,
    expiration_tracking: values.expiration_tracking
  })

  const input = (key: keyof ItemFormValues, label: string, props: Record<string, unknown> = {}) => (
    <label className='flex flex-col gap-1 text-sm font-medium'>
      {label}
      <input name={key} value={values[key] as string} onChange={set(key)} className={field} {...props} />
    </label>
  )

  const box = (key: keyof ItemFormValues, label: string, hint?: string, disabled = false) => (
    <label className='flex items-start gap-2 text-sm'>
      <input
        type='checkbox'
        name={key}
        checked={values[key] as boolean}
        onChange={check(key)}
        disabled={disabled}
        className='mt-1'
      />
      <span>
        <span className='font-medium'>{label}</span>
        {hint ? <span className='text-textSecondary block text-xs'>{hint}</span> : null}
      </span>
    </label>
  )

  return (
    <form
      className='flex max-w-4xl flex-col gap-4'
      data-item-form={itemId ? 'edit' : 'new'}
      onSubmit={event => {
        event.preventDefault()
        if (!values.name.trim()) return void toast('error', 'Give the item a name.')
        if (problems.length) return void toast('error', problems[0])
        const numberProblems = itemNumbers(values).problems

        if (numberProblems.length) return void toast('error', numberProblems.join(' '))
        startTransition(async () => {
          const result = await saveItem(itemId || null, values)

          if (result.error) return void toast('error', result.error)
          toast('success', result.message || 'Saved.')
          router.push('/supplies/items/' + (result.id || itemId))
          router.refresh()
        })
      }}
    >
      <div className='grid gap-4 md:grid-cols-3'>
        {input('name', 'Name', { maxLength: 160, placeholder: 'For example "Nitrile gloves, 6 mil"', required: true })}
        {itemId ? (
          <label className='flex flex-col gap-1 text-sm font-medium'>
            Item number
            <input value={values.item_number} disabled className={field} />
          </label>
        ) : (
          input('item_number', 'Item number (optional)', { maxLength: 40, placeholder: 'Numbered for you if blank' })
        )}
        <label className='flex flex-col gap-1 text-sm font-medium'>
          Category
          <select name='category_id' value={values.category_id} onChange={set('category_id')} className={field}>
            <option value=''>None</option>
            {categories.map(category => (
              <option key={category.id} value={category.id}>
                {category.name}
              </option>
            ))}
          </select>
        </label>
      </div>

      <fieldset className='flex flex-col gap-3 rounded-md border p-4'>
        <legend className='px-1 text-sm font-semibold'>Tracking</legend>
        <label className='flex max-w-md flex-col gap-1 text-sm font-medium'>
          Kind of item
          <select
            name='inventory_type'
            value={values.inventory_type}
            disabled={trackingLocked}
            onChange={event => {
              const type = event.target.value as InventoryType

              setValues(current => ({
                ...current,
                inventory_type: type,
                ...trackingFor(type),
                expiration_tracking: type === 'lot_controlled' ? current.expiration_tracking : false
              }))
            }}
            className={field}
          >
            {Object.entries(INVENTORY_TYPE_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <div className='grid gap-3 md:grid-cols-2'>
          {box(
            'serial_tracking',
            'Track each unit by serial number',
            'Each unit received gets its own asset number (harnesses, gas monitors).',
            trackingLocked
          )}
          {box(
            'lot_tracking',
            'Track by lot',
            'Stock is kept per lot; issues take the first-expiring lot first.',
            trackingLocked
          )}
          {box(
            'expiration_tracking',
            'Lots expire',
            'An expiration date is required when stock is received. Expired lots are never issued.'
          )}
          {box(
            'assign_to_employee',
            'Assigned to the person it is issued to',
            'PPE the person keeps until it is returned or replaced.'
          )}
        </div>
        {trackingLocked ? (
          <p className='text-textSecondary text-xs'>
            Serial and lot tracking can&apos;t change once the item has stock movements.
          </p>
        ) : null}
        {problems.length ? (
          <ul className='text-destructive list-disc pl-5 text-sm' data-item-problems>
            {problems.map(problem => (
              <li key={problem}>{problem}</li>
            ))}
          </ul>
        ) : null}
      </fieldset>

      <fieldset className='flex flex-col gap-3 rounded-md border p-4'>
        <legend className='px-1 text-sm font-semibold'>Identification</legend>
        <div className='grid gap-4 md:grid-cols-3'>
          {input('manufacturer', 'Manufacturer', { maxLength: 120 })}
          {input('model', 'Model', { maxLength: 120 })}
          {input('sku', 'SKU', { maxLength: 80 })}
          {input('barcode', 'Barcode', { maxLength: 80 })}
          {input('upc', 'UPC', { maxLength: 40 })}
          {input('ppe_category', 'PPE type', { maxLength: 80, placeholder: 'Hand, eye, hearing ...' })}
        </div>
        {input('standards', 'Standards and certifications', {
          maxLength: 300,
          placeholder: 'ANSI Z87.1+, ANSI/ISEA 105 A4 ...'
        })}
      </fieldset>

      <fieldset className='flex flex-col gap-3 rounded-md border p-4'>
        <legend className='px-1 text-sm font-semibold'>Stocking</legend>
        <div className='grid gap-4 md:grid-cols-4'>
          {input('unit_of_measure', 'Unit', { maxLength: 12, placeholder: 'EA, BX, PR, CS' })}
          {input('package_quantity', 'Per package', { inputMode: 'decimal' })}
          {input('min_quantity', 'Minimum', { inputMode: 'decimal' })}
          {input('max_quantity', 'Maximum', { inputMode: 'decimal' })}
          {input('reorder_point', 'Reorder at', { inputMode: 'decimal' })}
          {input('reorder_quantity', 'Order quantity', { inputMode: 'decimal' })}
          {input('lead_time_days', 'Lead time (days)', { inputMode: 'numeric' })}
          {input('standard_cost', 'Standard cost ($)', { inputMode: 'decimal' })}
        </div>
        <label className='flex max-w-md flex-col gap-1 text-sm font-medium'>
          Usual supply room
          <select
            name='primary_supply_location_id'
            value={values.primary_supply_location_id}
            onChange={set('primary_supply_location_id')}
            className={field}
          >
            <option value=''>None</option>
            {rooms.map(room => (
              <option key={room.id} value={room.id}>
                {room.name}
              </option>
            ))}
          </select>
        </label>
        <p className='text-textSecondary text-xs'>
          A supply room can set its own minimum, maximum and reorder point for this item from the item&apos;s page.
        </p>
      </fieldset>

      <fieldset className='flex flex-col gap-3 rounded-md border p-4'>
        <legend className='px-1 text-sm font-semibold'>Safety</legend>
        <div className='grid gap-4 md:grid-cols-3'>
          {input('replace_after_days', 'Replace PPE after (days)', { inputMode: 'numeric' })}
          {input('inspection_interval_days', 'Inspect units every (days)', { inputMode: 'numeric' })}
        </div>
        <div className='flex flex-col gap-2'>
          <span className='text-sm font-medium'>Training required before it is issued</span>
          {courses.length ? (
            <div
              className='grid max-h-56 gap-1 overflow-y-auto rounded-md border p-2 md:grid-cols-2'
              data-required-courses
            >
              {courses
                .filter(course => course.is_active || values.required_course_ids.includes(course.id))
                .map(course => (
                  <label key={course.id} className='flex items-center gap-2 text-sm'>
                    <input
                      type='checkbox'
                      value={course.id}
                      checked={values.required_course_ids.includes(course.id)}
                      onChange={event =>
                        setValues(current => ({
                          ...current,
                          required_course_ids: event.target.checked
                            ? [...current.required_course_ids, course.id]
                            : current.required_course_ids.filter(id => id !== course.id)
                        }))
                      }
                    />
                    {course.title}
                  </label>
                ))}
            </div>
          ) : (
            <p className='text-textSecondary text-xs'>No training courses yet.</p>
          )}
          <p className='text-textSecondary text-xs'>
            Issuing the item to someone without these courses current is refused, unless the settings allow a manager to
            override with a reason.
          </p>
        </div>
      </fieldset>

      <fieldset className='flex flex-col gap-3 rounded-md border p-4'>
        <legend className='px-1 text-sm font-semibold'>Employee requests</legend>
        {box('allow_requests', 'Employees can request it')}
        <div className='grid gap-4 md:grid-cols-3'>
          {input('max_per_request', 'Most per request', { inputMode: 'decimal' })}
        </div>
      </fieldset>

      <label className='flex flex-col gap-1 text-sm font-medium'>
        Description
        <textarea
          name='description'
          value={values.description}
          onChange={set('description')}
          className={field}
          rows={3}
          maxLength={2000}
        />
      </label>
      <label className='flex flex-col gap-1 text-sm font-medium'>
        Notes
        <textarea
          name='notes'
          value={values.notes}
          onChange={set('notes')}
          className={field}
          rows={2}
          maxLength={2000}
        />
      </label>

      <div className='flex gap-2'>
        <Button type='submit' disabled={pending} data-save-item>
          {pending ? 'Saving…' : itemId ? 'Save item' : 'Add item'}
        </Button>
        <Button type='button' variant='outline' onClick={() => router.back()}>
          Cancel
        </Button>
      </div>
    </form>
  )
}

export default ItemForm
