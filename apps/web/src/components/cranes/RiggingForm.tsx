'use client'

import { useState, useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { toast } from '@repo/ui/utils/toast'

import { createRigging, updateRigging } from '@/app/(back)/cranes/riggingActions'
import type { RiggingValues } from '@/app/(back)/cranes/riggingActions'
import { RIGGING_CATEGORY_LABELS, RIGGING_TYPES, riggingCategory, riggingProblems } from '@/lib/forgeCraneRules'
import type { RiggingCategory } from '@/lib/forgeCraneRules'

const field = 'bg-background w-full rounded-md border px-3 py-2 text-sm'

/**
 * Port slice 20: add or edit a rigging item. The last inspection date is entered only when the item is added; after
 * that it moves only by recording an inspection. No location means shared gear (company-wide managers only).
 */
const RiggingForm = ({
  mode,
  riggingId,
  initial,
  locations,
  canShare,
  today
}: {
  mode: 'new' | 'edit'
  riggingId?: string
  initial: Required<RiggingValues>
  locations: { id: string; name: string }[]
  canShare: boolean
  today: string
}) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [values, setValues] = useState<Required<RiggingValues>>(initial)
  const set = (key: keyof RiggingValues) => (event: { target: { value: string } }) => setValues(current => ({ ...current, [key]: event.target.value }))
  const sling = values.item_type ? riggingCategory(values.item_type) === 'sling' : false

  const input = (key: keyof RiggingValues, label: string, props: Record<string, unknown> = {}) => (
    <label className='flex flex-col gap-1 text-sm font-medium'>
      {label}
      <input name={key} value={values[key] || ''} onChange={set(key)} className={field} {...props} />
    </label>
  )

  return (
    <form
      className='flex max-w-3xl flex-col gap-4'
      data-rigging-form={mode}
      onSubmit={event => {
        event.preventDefault()
        const problems = riggingProblems({ ...values, last_inspected_on: mode === 'new' ? values.last_inspected_on : null }, today)

        if (problems.length) return void toast('error', problems[0])
        startTransition(async () => {
          const result = mode === 'edit' ? await updateRigging(riggingId as string, values) : await createRigging(values)

          if (result.error) return void toast('error', result.error)
          toast('success', result.message || 'Saved.')
          router.push('/cranes/rigging/' + result.id)
        })
      }}
    >
      <fieldset disabled={pending} className='flex flex-col gap-4'>
        <div className='grid gap-4 md:grid-cols-3'>
          {input('tag_number', 'Tag number', { required: true, maxLength: 60 })}
          <label className='flex flex-col gap-1 text-sm font-medium md:col-span-2'>
            Type
            <select name='item_type' required value={values.item_type} onChange={set('item_type')} className={field}>
              <option value=''>Pick one</option>
              {(Object.keys(RIGGING_CATEGORY_LABELS) as RiggingCategory[]).map(category => (
                <optgroup key={category} label={RIGGING_CATEGORY_LABELS[category]}>
                  {Object.entries(RIGGING_TYPES)
                    .filter(([, info]) => info.category === category)
                    .map(([value, info]) => (
                      <option key={value} value={value}>
                        {info.label}
                      </option>
                    ))}
                </optgroup>
              ))}
            </select>
          </label>
        </div>
        {input('description', 'Description', { maxLength: 500, placeholder: 'For example "2-leg chain bridle, grade 100"' })}
        <div className='grid gap-4 md:grid-cols-4'>
          {input('wll_lb', sling ? 'Rated load, vertical (lb)' : 'Rated load (lb)', { type: 'number', min: 1, max: 4000000, step: 1, required: true })}
          {input('length_ft', 'Length (ft)', { type: 'number', min: 0.1, max: 2000, step: 0.01 })}
          {input('size', 'Size', { maxLength: 60, placeholder: '1/2 in, 2 in wide...' })}
          {input('grade', 'Grade', { maxLength: 60 })}
        </div>
        <div className='grid gap-4 md:grid-cols-3'>
          {input('manufacturer', 'Manufacturer', { maxLength: 200 })}
          {input('serial_number', 'Serial number', { maxLength: 100 })}
          <label className='flex flex-col gap-1 text-sm font-medium'>
            Location
            <select name='location_id' value={values.location_id} onChange={set('location_id')} className={field}>
              {canShare ? <option value=''>Shared (no location)</option> : <option value=''>Pick one</option>}
              {locations.map(item => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className='grid gap-4 md:grid-cols-3'>
          {input('in_service_on', 'In service since', { type: 'date', max: today })}
          {mode === 'new' ? input('last_inspected_on', 'Last periodic inspection', { type: 'date', max: today }) : null}
        </div>
        <label className='flex flex-col gap-1 text-sm font-medium'>
          Notes
          <textarea name='notes' rows={3} maxLength={4000} value={values.notes} onChange={set('notes')} className={field} />
        </label>
        <div className='flex gap-2'>
          <Button type='submit'>{pending ? 'Saving...' : mode === 'edit' ? 'Save' : 'Add rigging'}</Button>
          <Button type='button' variant='outline' onClick={() => router.back()}>
            Cancel
          </Button>
        </div>
      </fieldset>
    </form>
  )
}

export default RiggingForm
