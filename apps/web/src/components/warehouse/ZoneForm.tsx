'use client'

import { useState, useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { toast } from '@repo/ui/utils/toast'

import { saveZone } from '@/app/(back)/warehouse/actions'
import type { PedestrianSeparation, SprinklerType, Traffic, WarehouseSettings, ZoneType } from '@/lib/forgeWarehouseRules'
import { aisleNeeded, numberOrNull, PEDESTRIAN_SEPARATION_LABELS, SPRINKLER_TYPE_LABELS, TRAFFIC_LABELS, ZONE_TYPE_LABELS, zoneProblems } from '@/lib/forgeWarehouseRules'

export const field = 'bg-background w-full rounded-md border px-3 py-2 text-sm'

export type ZoneFormValues = {
  location_id: string
  name: string
  zone_type: string
  max_stack_height_in: string
  sprinkler_type: string
  sprinkler_deflector_in: string
  floor_load_psf: string
  load_rating_posted: boolean
  traffic: string
  aisle_width_in: string
  widest_vehicle_in: string
  pedestrian_separation: string
  speed_limit_mph: string
  mirrors_at_intersections: boolean
  notes: string
}

/**
 * Port slice 24: add or edit a zone. The problems the database will list (aisle width for the widest vehicle,
 * pedestrian separation, speed limit, mirrors, sprinkler clearance, mezzanine rating) show as you type.
 */
const ZoneForm = ({ zoneId, initial, locations, settings }: { zoneId?: string; initial: ZoneFormValues; locations: { id: string; name: string }[]; settings: WarehouseSettings }) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [values, setValues] = useState(initial)
  const set = (key: keyof ZoneFormValues) => (event: { target: { value: string } }) => setValues(current => ({ ...current, [key]: event.target.value }))
  const check = (key: 'load_rating_posted' | 'mirrors_at_intersections') => (event: { target: { checked: boolean } }) => setValues(current => ({ ...current, [key]: event.target.checked }))

  const problems = zoneProblems(
    {
      zone_type: values.zone_type as ZoneType,
      traffic: values.traffic as Traffic,
      aisle_width_in: numberOrNull(values.aisle_width_in),
      widest_vehicle_in: numberOrNull(values.widest_vehicle_in),
      pedestrian_separation: values.pedestrian_separation as PedestrianSeparation,
      speed_limit_mph: numberOrNull(values.speed_limit_mph),
      mirrors_at_intersections: values.mirrors_at_intersections,
      max_stack_height_in: numberOrNull(values.max_stack_height_in),
      sprinkler_type: values.sprinkler_type as SprinklerType,
      sprinkler_deflector_in: numberOrNull(values.sprinkler_deflector_in),
      load_rating_posted: values.load_rating_posted
    },
    settings
  )

  const needed = aisleNeeded(values.traffic as Traffic, numberOrNull(values.widest_vehicle_in))

  const input = (key: keyof ZoneFormValues, label: string, props: Record<string, unknown> = {}) => (
    <label className='flex flex-col gap-1 text-sm font-medium'>
      {label}
      <input name={key} value={values[key] as string} onChange={set(key)} className={field} {...props} />
    </label>
  )

  const select = (key: keyof ZoneFormValues, label: string, options: Record<string, string>) => (
    <label className='flex flex-col gap-1 text-sm font-medium'>
      {label}
      <select name={key} value={values[key] as string} onChange={set(key)} className={field}>
        {Object.entries(options).map(([value, text]) => (
          <option key={value} value={value}>
            {text}
          </option>
        ))}
      </select>
    </label>
  )

  return (
    <form
      className='flex max-w-3xl flex-col gap-4'
      data-zone-form={zoneId ? 'edit' : 'new'}
      onSubmit={event => {
        event.preventDefault()
        if (!values.location_id) return void toast('error', 'Choose the location.')
        if (!values.name.trim()) return void toast('error', 'Name the zone.')
        startTransition(async () => {
          const result = await saveZone(zoneId || null, values)

          if (result.error) return void toast('error', result.error)
          toast('success', result.message || 'Saved.')
          router.push('/warehouse/zones')
          router.refresh()
        })
      }}
    >
      <div className='grid gap-4 md:grid-cols-3'>
        <label className='flex flex-col gap-1 text-sm font-medium'>
          Location
          <select name='location_id' value={values.location_id} onChange={set('location_id')} className={field}>
            <option value=''>Choose</option>
            {locations.map(location => (
              <option key={location.id} value={location.id}>
                {location.name}
              </option>
            ))}
          </select>
        </label>
        {input('name', 'Name', { maxLength: 120, placeholder: 'For example "Aisles 1-6"' })}
        {select('zone_type', 'Kind of zone', ZONE_TYPE_LABELS)}
      </div>

      <fieldset className='flex flex-col gap-3 rounded-md border p-4'>
        <legend className='px-1 text-sm font-semibold'>Storage and fire protection</legend>
        <div className='grid gap-4 md:grid-cols-3'>
          {input('max_stack_height_in', 'Highest storage (in)', { inputMode: 'decimal' })}
          {select('sprinkler_type', 'Sprinklers', SPRINKLER_TYPE_LABELS)}
          {values.sprinkler_type !== 'none' ? input('sprinkler_deflector_in', 'Sprinkler deflectors above the floor (in)', { inputMode: 'decimal' }) : null}
          {input('floor_load_psf', 'Floor load rating (psf)', { inputMode: 'decimal' })}
        </div>
        <label className='flex items-center gap-2 text-sm'>
          <input type='checkbox' name='load_rating_posted' checked={values.load_rating_posted} onChange={check('load_rating_posted')} />
          Load rating posted (floor or mezzanine)
        </label>
      </fieldset>

      <fieldset className='flex flex-col gap-3 rounded-md border p-4'>
        <legend className='px-1 text-sm font-semibold'>Traffic</legend>
        <div className='grid gap-4 md:grid-cols-3'>
          {select('traffic', 'Vehicle traffic', TRAFFIC_LABELS)}
          {values.traffic !== 'none' ? (
            <>
              {input('aisle_width_in', 'Aisle width (in)', { inputMode: 'decimal' })}
              {input('widest_vehicle_in', 'Widest vehicle or load (in)', { inputMode: 'decimal' })}
              {select('pedestrian_separation', 'Pedestrian separation', PEDESTRIAN_SEPARATION_LABELS)}
              {input('speed_limit_mph', 'Speed limit (mph)', { inputMode: 'decimal' })}
            </>
          ) : null}
        </div>
        {values.traffic !== 'none' ? (
          <label className='flex items-center gap-2 text-sm'>
            <input type='checkbox' name='mirrors_at_intersections' checked={values.mirrors_at_intersections} onChange={check('mirrors_at_intersections')} />
            Mirrors at intersections and blind corners
          </label>
        ) : null}
        {needed !== null ? (
          <p className='text-textSecondary text-xs' data-aisle-needed={needed}>
            {values.traffic === 'one_way' ? 'One-way' : 'Two-way'} traffic needs at least {needed} in (OSHA 1910.176(a): the vehicle {values.traffic === 'two_way' ? 'twice ' : ''}plus 3 ft).
          </p>
        ) : null}
      </fieldset>

      <label className='flex flex-col gap-1 text-sm font-medium'>
        Notes
        <textarea name='notes' rows={3} value={values.notes} maxLength={4000} onChange={set('notes')} className={field} />
      </label>

      <div className={'rounded-md border p-3 text-sm ' + (problems.length ? 'border-warning' : '')} data-zone-live-problems={problems.length}>
        {problems.length ? (
          <ul className='text-warning flex list-disc flex-col gap-1 pl-5'>
            {problems.map(problem => (
              <li key={problem.code} data-zone-problem={problem.code}>
                {problem.message}
              </li>
            ))}
          </ul>
        ) : (
          <p className='text-success'>No layout problems.</p>
        )}
      </div>

      <div>
        <Button type='submit' disabled={pending} data-zone-save>
          {pending ? 'Saving...' : zoneId ? 'Save zone' : 'Add zone'}
        </Button>
      </div>
    </form>
  )
}

export default ZoneForm
