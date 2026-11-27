'use client'

import { useState, useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { toast } from '@repo/ui/utils/toast'

import { saveRack } from '@/app/(back)/warehouse/actions'
import type { RackType, SprinklerType, WarehouseSettings } from '@/lib/forgeWarehouseRules'
import { numberOrNull, RACK_TYPE_LABELS, rackSetupProblems } from '@/lib/forgeWarehouseRules'

const field = 'bg-background w-full rounded-md border px-3 py-2 text-sm'

export type RackFormValues = {
  location_id: string
  zone_id: string
  label: string
  rack_type: string
  manufacturer: string
  bays: string
  levels: string
  beam_capacity_lb: string
  bay_capacity_lb: string
  top_of_storage_in: string
  flue_space_in: string
  load_plaque_posted: boolean
  anchored: boolean
  column_protection: boolean
  end_of_aisle_guards: boolean
  installed_on: string
  last_internal_on: string
  last_expert_on: string
  notes: string
}

export type ZoneChoice = { id: string; name: string; location_id: string; sprinkler_type: string; sprinkler_deflector_in: number | null }

const FLAGS: [keyof RackFormValues, string][] = [
  ['load_plaque_posted', 'Load capacity plaque posted'],
  ['anchored', 'Uprights anchored to the floor'],
  ['column_protection', 'Column protectors on aisle-facing uprights'],
  ['end_of_aisle_guards', 'End-of-aisle guards']
]

/** Port slice 24: add or edit a rack; set-up problems (plaque, anchors, capacities, flue, sprinkler clearance) show live. */
const RackForm = ({ rackId, initial, locations, zones, settings }: { rackId?: string; initial: RackFormValues; locations: { id: string; name: string }[]; zones: ZoneChoice[]; settings: WarehouseSettings }) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [values, setValues] = useState(initial)
  const set = (key: keyof RackFormValues) => (event: { target: { value: string } }) => setValues(current => ({ ...current, [key]: event.target.value }))
  const zonesHere = zones.filter(zone => zone.location_id === values.location_id)
  const zone = zonesHere.find(item => item.id === values.zone_id) || null

  const problems = rackSetupProblems(
    {
      rack_type: values.rack_type as RackType,
      beam_capacity_lb: numberOrNull(values.beam_capacity_lb),
      bay_capacity_lb: numberOrNull(values.bay_capacity_lb),
      top_of_storage_in: numberOrNull(values.top_of_storage_in),
      flue_space_in: numberOrNull(values.flue_space_in),
      load_plaque_posted: values.load_plaque_posted,
      anchored: values.anchored
    },
    zone ? { sprinkler_type: zone.sprinkler_type as SprinklerType, sprinkler_deflector_in: zone.sprinkler_deflector_in } : null,
    settings
  )

  const input = (key: keyof RackFormValues, label: string, props: Record<string, unknown> = {}) => (
    <label className='flex flex-col gap-1 text-sm font-medium'>
      {label}
      <input name={key} value={values[key] as string} onChange={set(key)} className={field} {...props} />
    </label>
  )

  return (
    <form
      className='flex max-w-3xl flex-col gap-4'
      data-rack-form={rackId ? 'edit' : 'new'}
      onSubmit={event => {
        event.preventDefault()
        if (!values.location_id) return void toast('error', 'Choose the location.')
        if (!values.label.trim()) return void toast('error', 'Give the rack a label (for example "Row A, bays 1-10").')
        startTransition(async () => {
          const result = await saveRack(rackId || null, values)

          if (result.error) return void toast('error', result.error)
          toast('success', result.message || 'Saved.')
          router.push('/warehouse/racks/' + (result.id || rackId))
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
            {zonesHere.map(item => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </label>
        {input('label', 'Label', { maxLength: 120, placeholder: 'Row A, bays 1-10' })}
        <label className='flex flex-col gap-1 text-sm font-medium'>
          Type
          <select name='rack_type' value={values.rack_type} onChange={set('rack_type')} className={field}>
            {Object.entries(RACK_TYPE_LABELS).map(([value, text]) => (
              <option key={value} value={value}>
                {text}
              </option>
            ))}
          </select>
        </label>
        {input('manufacturer', 'Manufacturer', { maxLength: 200 })}
        {input('installed_on', 'Installed', { type: 'date' })}
      </div>

      <fieldset className='flex flex-col gap-3 rounded-md border p-4'>
        <legend className='px-1 text-sm font-semibold'>Capacities (from the load plaque)</legend>
        <div className='grid gap-4 md:grid-cols-3'>
          {input('bays', 'Bays', { inputMode: 'numeric' })}
          {input('levels', 'Beam levels', { inputMode: 'numeric' })}
          {input('beam_capacity_lb', 'Capacity per beam level (lb)', { inputMode: 'decimal' })}
          {input('bay_capacity_lb', 'Capacity per bay (lb)', { inputMode: 'decimal' })}
          {input('top_of_storage_in', 'Top of storage (in)', { inputMode: 'decimal' })}
          {input('flue_space_in', 'Flue space (in)', { inputMode: 'decimal' })}
        </div>
        <div className='grid gap-2 md:grid-cols-2'>
          {FLAGS.map(([key, label]) => (
            <label key={key} className='flex items-center gap-2 text-sm'>
              <input type='checkbox' name={key} checked={values[key] as boolean} onChange={event => setValues(current => ({ ...current, [key]: event.target.checked }))} />
              {label}
            </label>
          ))}
        </div>
      </fieldset>

      <fieldset className='flex flex-col gap-3 rounded-md border p-4'>
        <legend className='px-1 text-sm font-semibold'>Inspections already done</legend>
        <p className='text-textSecondary text-xs'>For a rack you are adding: the last inspections done before it was recorded here. New inspections update these.</p>
        <div className='grid gap-4 md:grid-cols-2'>
          {input('last_internal_on', 'Last internal inspection', { type: 'date' })}
          {input('last_expert_on', 'Last expert inspection', { type: 'date' })}
        </div>
      </fieldset>

      <label className='flex flex-col gap-1 text-sm font-medium'>
        Notes
        <textarea name='notes' rows={3} value={values.notes} maxLength={4000} onChange={set('notes')} className={field} />
      </label>

      <div className={'rounded-md border p-3 text-sm ' + (problems.length ? 'border-warning' : '')} data-rack-live-problems={problems.length}>
        {problems.length ? (
          <ul className='text-warning flex list-disc flex-col gap-1 pl-5'>
            {problems.map(problem => (
              <li key={problem} data-rack-problem>
                {problem}
              </li>
            ))}
          </ul>
        ) : (
          <p className='text-success'>No set-up problems.</p>
        )}
      </div>

      <div>
        <Button type='submit' disabled={pending} data-rack-save>
          {pending ? 'Saving...' : rackId ? 'Save rack' : 'Add rack'}
        </Button>
      </div>
    </form>
  )
}

export default RackForm
