'use client'

import { useState, useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { toast } from '@repo/ui/utils/toast'

import { saveDock } from '@/app/(back)/warehouse/actions'
import type { LevelerType, Restraint } from '@/lib/forgeWarehouseRules'
import { dockChecklistFor, LEVELER_TYPE_LABELS, RESTRAINT_LABELS } from '@/lib/forgeWarehouseRules'

const field = 'bg-background w-full rounded-md border px-3 py-2 text-sm'

export type DockFormValues = {
  location_id: string
  zone_id: string
  door_number: string
  leveler_type: string
  plate_capacity_lb: string
  restraint: string
  has_lights: boolean
  has_signal_light: boolean
  status: string
  notes: string
}

/** Port slice 24: add or edit a dock door. Shows which checks a dock check at this door will ask. */
const DockForm = ({
  dockId,
  initial,
  locations,
  zones
}: {
  dockId?: string
  initial: DockFormValues
  locations: { id: string; name: string }[]
  zones: { id: string; name: string; location_id: string }[]
}) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [values, setValues] = useState(initial)
  const set = (key: keyof DockFormValues) => (event: { target: { value: string } }) => setValues(current => ({ ...current, [key]: event.target.value }))
  const dock = { leveler_type: values.leveler_type as LevelerType, restraint: values.restraint as Restraint, has_lights: values.has_lights }
  const asked = dockChecklistFor(dock, false)

  return (
    <form
      className='flex max-w-3xl flex-col gap-4'
      data-dock-form={dockId ? 'edit' : 'new'}
      onSubmit={event => {
        event.preventDefault()
        if (!values.location_id) return void toast('error', 'Choose the location.')
        if (!values.door_number.trim()) return void toast('error', 'Give the door number.')
        startTransition(async () => {
          const result = await saveDock(dockId || null, values)

          if (result.error) return void toast('error', result.error)
          toast('success', result.message || 'Saved.')
          router.push('/warehouse/docks/' + (result.id || dockId))
          router.refresh()
        })
      }}
    >
      <div className='grid gap-4 md:grid-cols-3'>
        <label className='flex flex-col gap-1 text-sm font-medium'>
          Location
          <select name='location_id' value={values.location_id} onChange={event => setValues(current => ({ ...current, location_id: event.target.value, zone_id: '' }))} className={field}>
            <option value=''>Choose</option>
            {locations.map(location => (
              <option key={location.id} value={location.id}>
                {location.name}
              </option>
            ))}
          </select>
        </label>
        <label className='flex flex-col gap-1 text-sm font-medium'>
          Zone
          <select name='zone_id' value={values.zone_id} onChange={set('zone_id')} className={field}>
            <option value=''>No zone</option>
            {zones
              .filter(zone => zone.location_id === values.location_id)
              .map(zone => (
                <option key={zone.id} value={zone.id}>
                  {zone.name}
                </option>
              ))}
          </select>
        </label>
        <label className='flex flex-col gap-1 text-sm font-medium'>
          Door number
          <input name='door_number' value={values.door_number} maxLength={40} onChange={set('door_number')} className={field} />
        </label>
        <label className='flex flex-col gap-1 text-sm font-medium'>
          Leveler or plate
          <select name='leveler_type' value={values.leveler_type} onChange={set('leveler_type')} className={field}>
            {Object.entries(LEVELER_TYPE_LABELS).map(([value, text]) => (
              <option key={value} value={value}>
                {text}
              </option>
            ))}
          </select>
        </label>
        {values.leveler_type !== 'none' ? (
          <label className='flex flex-col gap-1 text-sm font-medium'>
            Plate or leveler rating (lb)
            <input name='plate_capacity_lb' inputMode='decimal' value={values.plate_capacity_lb} onChange={set('plate_capacity_lb')} className={field} />
          </label>
        ) : null}
        <label className='flex flex-col gap-1 text-sm font-medium'>
          How trailers are held
          <select name='restraint' value={values.restraint} onChange={set('restraint')} className={field}>
            {Object.entries(RESTRAINT_LABELS).map(([value, text]) => (
              <option key={value} value={value}>
                {text}
              </option>
            ))}
          </select>
        </label>
        <label className='flex flex-col gap-1 text-sm font-medium'>
          Status
          <select name='status' value={values.status} onChange={set('status')} className={field}>
            <option value='in_service'>In service</option>
            <option value='out_of_service'>Out of service</option>
          </select>
        </label>
      </div>
      <div className='flex flex-wrap gap-4'>
        <label className='flex items-center gap-2 text-sm'>
          <input type='checkbox' name='has_lights' checked={values.has_lights} onChange={event => setValues(current => ({ ...current, has_lights: event.target.checked }))} />
          Dock lights for the trailer interior
        </label>
        <label className='flex items-center gap-2 text-sm'>
          <input type='checkbox' name='has_signal_light' checked={values.has_signal_light} onChange={event => setValues(current => ({ ...current, has_signal_light: event.target.checked }))} />
          Driver signal light
        </label>
      </div>
      <label className='flex flex-col gap-1 text-sm font-medium'>
        Notes
        <textarea name='notes' rows={3} value={values.notes} maxLength={4000} onChange={set('notes')} className={field} />
      </label>
      <div className='rounded-md border p-3 text-sm' data-dock-asked={asked.length}>
        <p className='font-medium'>A dock check here asks:</p>
        <ul className='text-textSecondary list-disc pl-5'>
          {asked.map(item => (
            <li key={item.key}>{item.label}</li>
          ))}
          <li>Jack stand, when the trailer is uncoupled</li>
        </ul>
      </div>
      <div>
        <Button type='submit' disabled={pending} data-dock-save>
          {pending ? 'Saving...' : dockId ? 'Save dock' : 'Add dock'}
        </Button>
      </div>
    </form>
  )
}

export default DockForm
