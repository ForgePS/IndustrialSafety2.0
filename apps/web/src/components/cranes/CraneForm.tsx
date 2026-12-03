'use client'

import { useState, useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { toast } from '@repo/ui/utils/toast'

import { createCrane, updateCrane } from '@/app/(back)/cranes/actions'
import type { CraneValues } from '@/app/(back)/cranes/actions'
import { CONTROL_TYPES, CRANE_GROUP_LABELS, CRANE_TYPES, craneGroup, formatDate } from '@/lib/forgeCraneRules'

const field = 'bg-background w-full rounded-md border px-3 py-2 text-sm'

type Option = { id: string; name: string }

/**
 * Port slice 20: add a crane (new equipment, or a profile on existing equipment) or edit one. `mode` 'new' and 'edit'
 * show the equipment fields; 'existing' asks which equipment record to set up instead. The last periodic inspection is
 * entered only when the crane is added; after that it moves only by recording a periodic inspection.
 */
const CraneForm = ({
  mode,
  craneId,
  initial,
  locations,
  assets = [],
  today
}: {
  mode: 'new' | 'existing' | 'edit'
  craneId?: string
  initial: Required<CraneValues>
  locations: Option[]
  assets?: Option[]
  today: string
}) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [values, setValues] = useState<Required<CraneValues>>(initial)
  const set = (key: keyof CraneValues) => (event: { target: { value: string } }) => setValues(current => ({ ...current, [key]: event.target.value }))
  const group = values.crane_type ? craneGroup(values.crane_type) : null

  const input = (key: keyof CraneValues, label: string, props: Record<string, unknown> = {}) => (
    <label className='flex flex-col gap-1 text-sm font-medium'>
      {label}
      <input name={key} value={values[key] || ''} onChange={set(key)} className={field} {...props} />
    </label>
  )

  return (
    <form
      className='flex max-w-3xl flex-col gap-4'
      data-crane-form={mode}
      onSubmit={event => {
        event.preventDefault()
        startTransition(async () => {
          const result = mode === 'edit' ? await updateCrane(craneId as string, values) : await createCrane(mode === 'existing' ? values : { ...values, asset_id: '' })

          if (result.error) return void toast('error', result.error)
          toast('success', result.message || 'Saved.')
          router.push('/cranes/' + result.id)
        })
      }}
    >
      <fieldset disabled={pending} className='flex flex-col gap-4'>
        {mode === 'existing' ? (
          <label className='flex flex-col gap-1 text-sm font-medium'>
            Equipment
            <select name='asset_id' required value={values.asset_id} onChange={set('asset_id')} className={field}>
              <option value=''>Pick the equipment record</option>
              {assets.map(item => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
            {!assets.length ? <span className='text-textSecondary text-xs font-normal'>All your equipment is already set up, retired, or outside your locations.</span> : null}
          </label>
        ) : (
          <>
            <div className='grid gap-4 md:grid-cols-2'>
              {input('name', 'Name or unit number', { required: true, maxLength: 200 })}
              <label className='flex flex-col gap-1 text-sm font-medium'>
                Location
                <select name='location_id' required value={values.location_id} onChange={set('location_id')} className={field}>
                  <option value=''>Pick one</option>
                  {locations.map(item => (
                    <option key={item.id} value={item.id}>
                      {item.name}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <div className='grid gap-4 md:grid-cols-3'>
              {input('manufacturer', 'Manufacturer', { maxLength: 200 })}
              {input('model', 'Model', { maxLength: 200 })}
              {input('serial_number', 'Serial number', { maxLength: 200 })}
            </div>
          </>
        )}

        <div className='grid gap-4 md:grid-cols-3'>
          <label className='flex flex-col gap-1 text-sm font-medium md:col-span-2'>
            Type of crane
            <select name='crane_type' required value={values.crane_type} onChange={set('crane_type')} className={field}>
              <option value=''>Pick one</option>
              {Object.entries(CRANE_TYPES).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
            {group ? (
              <span className='text-textSecondary text-xs font-normal' data-crane-group>
                {CRANE_GROUP_LABELS[group]}
              </span>
            ) : null}
          </label>
          {input('rated_capacity_lb', 'Rated capacity (lb)', { type: 'number', min: 50, max: 4000000, step: 1, required: true })}
        </div>
        <div className='grid gap-4 md:grid-cols-4'>
          {input('span_ft', 'Span (ft)', { type: 'number', min: 1, max: 1000, step: 0.1 })}
          {input('max_radius_ft', 'Maximum radius (ft)', { type: 'number', min: 1, max: 1000, step: 0.1 })}
          {input('boom_length_ft', 'Boom length (ft)', { type: 'number', min: 1, max: 1500, step: 0.1 })}
          {input('lift_height_ft', 'Lift height (ft)', { type: 'number', min: 1, max: 2000, step: 0.1 })}
        </div>
        <div className='grid gap-4 md:grid-cols-3'>
          <label className='flex flex-col gap-1 text-sm font-medium'>
            Controls
            <select name='control_type' value={values.control_type} onChange={set('control_type')} className={field}>
              <option value=''>Not recorded</option>
              {Object.entries(CONTROL_TYPES).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          {input('load_tested_on', 'Last load test', { type: 'date', max: today })}
          {mode === 'edit' ? (
            <div className='flex flex-col gap-1 text-sm font-medium'>
              Last periodic inspection
              <span className='text-textSecondary py-2 font-normal' data-periodic-readonly>
                {values.periodic_inspected_on ? formatDate(values.periodic_inspected_on) : 'None on record'}. Record a periodic inspection to change it.
              </span>
            </div>
          ) : (
            input('periodic_inspected_on', 'Last periodic inspection', { type: 'date', max: today })
          )}
        </div>
        <label className='flex flex-col gap-1 text-sm font-medium'>
          Notes
          <textarea name='notes' rows={3} maxLength={4000} value={values.notes} onChange={set('notes')} className={field} />
        </label>
        <div className='flex gap-2'>
          <Button type='submit'>{pending ? 'Saving...' : mode === 'edit' ? 'Save' : mode === 'existing' ? 'Set up as a crane' : 'Add crane'}</Button>
          <Button type='button' variant='outline' onClick={() => router.back()}>
            Cancel
          </Button>
        </div>
      </fieldset>
    </form>
  )
}

export default CraneForm
