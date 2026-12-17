'use client'

import { useState, useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { toast } from '@repo/ui/utils/toast'

import { createFinding, saveArea, saveProfile, saveZone } from '@/app/(back)/sanitation/actions'
import type { AreaValues, FindingValues, ProfileValues, ZoneValues } from '@/app/(back)/sanitation/actions'
import { AREA_TYPES, COMPLIANCE_FRAMEWORKS, FACILITY_TYPES, SEVERITY_LABELS } from '@/lib/forgeSanitationRules'

import { field } from './SanitationBits'

/** Port slice 30a: zone, area, facility profile and by-hand finding forms. */

type Choice = { id: string; name: string }

const Label = ({ children, label, wide = false }: { children: React.ReactNode; label: string; wide?: boolean }) => (
  <label className={'flex flex-col gap-1 text-sm font-medium' + (wide ? ' md:col-span-2' : '')}>
    {label}
    {children}
  </label>
)

const Check = ({ checked, onChange, label, name }: { checked: boolean; onChange: (value: boolean) => void; label: string; name: string }) => (
  <label className='flex items-center gap-2 text-sm'>
    <input type='checkbox' name={name} checked={checked} onChange={event => onChange(event.target.checked)} />
    {label}
  </label>
)

const useSave = () => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()

  const run = (action: () => Promise<{ error?: string; message?: string; id?: string; warning?: string }>, then: (id?: string) => string | null) =>
    startTransition(async () => {
      const result = await action()

      if (result.error) return void toast('error', result.error)
      toast('success', result.message || 'Saved.')
      if (result.warning) toast('error', result.warning)
      const next = then(result.id)

      if (next) router.push(next)
      router.refresh()
    })

  return { pending, run, router }
}

export const ZoneForm = ({ zoneId, initial, locations }: { zoneId?: string; initial: ZoneValues; locations: Choice[] }) => {
  const { pending, run, router } = useSave()
  const [values, setValues] = useState(initial)
  const set = (key: keyof ZoneValues) => (event: { target: { value: string } }) => setValues(current => ({ ...current, [key]: event.target.value }))

  return (
    <form
      className='flex max-w-3xl flex-col gap-4'
      data-zone-form={zoneId ? 'edit' : 'new'}
      onSubmit={event => {
        event.preventDefault()
        if (!values.location_id) return void toast('error', 'Choose the location.')
        if (!values.name.trim()) return void toast('error', 'Give the zone a name.')
        run(() => saveZone(zoneId || null, values), () => '/sanitation/areas')
      }}
    >
      <div className='grid gap-4 md:grid-cols-2'>
        <Label label='Location'>
          <select name='location_id' value={values.location_id} onChange={set('location_id')} className={field} disabled={Boolean(zoneId)}>
            <option value=''>Choose</option>
            {locations.map(location => (
              <option key={location.id} value={location.id}>
                {location.name}
              </option>
            ))}
          </select>
        </Label>
        <Label label='Code'>
          <input name='code' value={values.code} onChange={set('code')} className={field} maxLength={30} placeholder='For example "Z1"' />
        </Label>
        <Label label='Name' wide>
          <input name='name' value={values.name} onChange={set('name')} className={field} maxLength={200} required />
        </Label>
        <Label label='Description' wide>
          <textarea name='description' value={values.description} onChange={set('description')} className={field} rows={2} maxLength={2000} />
        </Label>
        <Label label='Order'>
          <input name='sort_order' type='number' value={values.sort_order} onChange={set('sort_order')} className={field} />
        </Label>
        <div className='flex items-end pb-2'>
          <Check name='is_food_contact' checked={values.is_food_contact} onChange={value => setValues(current => ({ ...current, is_food_contact: value }))} label='Food-contact zone' />
        </div>
      </div>
      <div className='flex gap-2'>
        <Button type='submit' disabled={pending} data-save-zone>
          {pending ? 'Saving…' : zoneId ? 'Save zone' : 'Add zone'}
        </Button>
        <Button type='button' variant='outline' onClick={() => router.back()}>
          Cancel
        </Button>
      </div>
    </form>
  )
}

export const AreaForm = ({
  areaId,
  initial,
  locations,
  zones
}: {
  areaId?: string
  initial: AreaValues
  locations: Choice[]
  zones: (Choice & { location_id: string })[]
}) => {
  const { pending, run, router } = useSave()
  const [values, setValues] = useState(initial)
  const set = (key: keyof AreaValues) => (event: { target: { value: string } }) => setValues(current => ({ ...current, [key]: event.target.value }))
  const here = zones.filter(zone => zone.location_id === values.location_id)

  return (
    <form
      className='flex max-w-3xl flex-col gap-4'
      data-area-form={areaId ? 'edit' : 'new'}
      onSubmit={event => {
        event.preventDefault()
        if (!values.location_id) return void toast('error', 'Choose the location.')
        if (!values.name.trim()) return void toast('error', 'Give the area a name.')
        run(() => saveArea(areaId || null, values), () => '/sanitation/areas')
      }}
    >
      <div className='grid gap-4 md:grid-cols-2'>
        <Label label='Location'>
          <select
            name='location_id'
            value={values.location_id}
            onChange={event => setValues(current => ({ ...current, location_id: event.target.value, zone_id: '' }))}
            className={field}
            disabled={Boolean(areaId)}
          >
            <option value=''>Choose</option>
            {locations.map(location => (
              <option key={location.id} value={location.id}>
                {location.name}
              </option>
            ))}
          </select>
        </Label>
        <Label label='Zone'>
          <select name='zone_id' value={values.zone_id} onChange={set('zone_id')} className={field}>
            <option value=''>No zone</option>
            {here.map(zone => (
              <option key={zone.id} value={zone.id}>
                {zone.name}
              </option>
            ))}
          </select>
        </Label>
        <Label label='Name'>
          <input name='name' value={values.name} onChange={set('name')} className={field} maxLength={200} placeholder='For example "Headhouse, leg 2"' required />
        </Label>
        <Label label='Kind'>
          <select name='area_type' value={values.area_type} onChange={set('area_type')} className={field}>
            {Object.entries(AREA_TYPES).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </Label>
        <Label label='Building'>
          <input name='building' value={values.building} onChange={set('building')} className={field} maxLength={200} />
        </Label>
        <Label label='Floor or area'>
          <input name='floor_area' value={values.floor_area} onChange={set('floor_area')} className={field} maxLength={200} />
        </Label>
      </div>
      <div className='flex flex-col gap-2 rounded-md border p-3'>
        <Check
          name='is_priority'
          checked={values.is_priority}
          onChange={value => setValues(current => ({ ...current, is_priority: value }))}
          label='Priority housekeeping area (dust measured against the action level, OSHA 1910.272(j)(2))'
        />
        {values.is_priority ? (
          <Label label='Why it is a priority area'>
            <input
              name='priority_reason'
              value={values.priority_reason}
              onChange={set('priority_reason')}
              className={field}
              maxLength={300}
              placeholder='For example "Within 35 ft of the inside bucket elevator"'
            />
          </Label>
        ) : null}
      </div>
      <Label label='Notes'>
        <textarea name='notes' value={values.notes} onChange={set('notes')} className={field} rows={2} maxLength={2000} />
      </Label>
      <div className='flex gap-2'>
        <Button type='submit' disabled={pending} data-save-area>
          {pending ? 'Saving…' : areaId ? 'Save area' : 'Add area'}
        </Button>
        <Button type='button' variant='outline' onClick={() => router.back()}>
          Cancel
        </Button>
      </div>
    </form>
  )
}

const Multi = ({ label, options, value, onChange, name }: { label: string; options: readonly string[]; value: string[]; onChange: (next: string[]) => void; name: string }) => (
  <fieldset className='flex flex-col gap-2'>
    <legend className='text-sm font-medium'>{label}</legend>
    <div className='grid gap-1 sm:grid-cols-2'>
      {options.map(option => (
        <label key={option} className='flex items-center gap-2 text-sm'>
          <input
            type='checkbox'
            name={name}
            value={option}
            checked={value.includes(option)}
            onChange={event => onChange(event.target.checked ? [...value, option] : value.filter(item => item !== option))}
          />
          {option}
        </label>
      ))}
    </div>
  </fieldset>
)

export const ProfileForm = ({ locationId, initial, canManage }: { locationId: string; initial: ProfileValues; canManage: boolean }) => {
  const { pending, run } = useSave()
  const [values, setValues] = useState(initial)

  return (
    <form
      className='flex flex-col gap-4'
      data-profile-form={locationId}
      onSubmit={event => {
        event.preventDefault()
        run(() => saveProfile(locationId, values), () => null)
      }}
    >
      <fieldset disabled={!canManage} className='flex flex-col gap-4'>
        <div className='grid gap-4 md:grid-cols-3'>
          <Label label='Dust action level (inches)'>
            <input
              name='dust_threshold_in'
              type='number'
              step='0.001'
              min='0.001'
              max='12'
              value={values.dust_threshold_in}
              onChange={event => setValues(current => ({ ...current, dust_threshold_in: event.target.value }))}
              className={field}
            />
          </Label>
          <Label label='Dust is usually measured in'>
            <select name='dust_unit' value={values.dust_unit} onChange={event => setValues(current => ({ ...current, dust_unit: event.target.value }))} className={field}>
              <option value='in'>Inches</option>
              <option value='mm'>Millimetres</option>
            </select>
          </Label>
          <div className='flex items-end pb-2'>
            <Check
              name='independent_verification'
              checked={values.independent_verification}
              onChange={value => setValues(current => ({ ...current, independent_verification: value }))}
              label='Cleaning verified by someone else'
            />
          </div>
        </div>
        <p className='text-textSecondary text-xs'>
          OSHA 29 CFR 1910.272(j)(2) limits dust in priority housekeeping areas to 1/8 inch (0.125). A stricter company level can be set here. Measurements over it in a
          priority area open a critical finding.
        </p>
        <Multi label='Facility types' name='facility_types' options={FACILITY_TYPES} value={values.facility_types} onChange={next => setValues(current => ({ ...current, facility_types: next }))} />
        <Multi label='Compliance frameworks' name='frameworks' options={COMPLIANCE_FRAMEWORKS} value={values.frameworks} onChange={next => setValues(current => ({ ...current, frameworks: next }))} />
        <Label label='Notes'>
          <textarea name='notes' value={values.notes} onChange={event => setValues(current => ({ ...current, notes: event.target.value }))} className={field} rows={2} maxLength={2000} />
        </Label>
      </fieldset>
      {canManage ? (
        <div>
          <Button type='submit' disabled={pending} data-save-profile>
            {pending ? 'Saving…' : 'Save profile'}
          </Button>
        </div>
      ) : null}
    </form>
  )
}

export const FindingForm = ({
  initial,
  locations,
  areas
}: {
  initial: FindingValues
  locations: Choice[]
  areas: (Choice & { location_id: string })[]
}) => {
  const { pending, run, router } = useSave()
  const [values, setValues] = useState(initial)
  const set = (key: keyof FindingValues) => (event: { target: { value: string } }) => setValues(current => ({ ...current, [key]: event.target.value }))
  const here = areas.filter(area => area.location_id === values.location_id)

  return (
    <form
      className='flex max-w-3xl flex-col gap-4'
      data-finding-form
      onSubmit={event => {
        event.preventDefault()
        if (!values.location_id) return void toast('error', 'Choose the location.')
        if (!values.title.trim()) return void toast('error', 'Describe the finding in a title.')
        run(() => createFinding(values), id => (id ? '/sanitation/findings/' + id : '/sanitation/findings'))
      }}
    >
      <div className='grid gap-4 md:grid-cols-2'>
        <Label label='Location'>
          <select name='location_id' value={values.location_id} onChange={event => setValues(current => ({ ...current, location_id: event.target.value, area_id: '' }))} className={field}>
            <option value=''>Choose</option>
            {locations.map(location => (
              <option key={location.id} value={location.id}>
                {location.name}
              </option>
            ))}
          </select>
        </Label>
        <Label label='Area'>
          <select name='area_id' value={values.area_id} onChange={set('area_id')} className={field}>
            <option value=''>No particular area</option>
            {here.map(area => (
              <option key={area.id} value={area.id}>
                {area.name}
              </option>
            ))}
          </select>
        </Label>
        <Label label='Title' wide>
          <input name='title' value={values.title} onChange={set('title')} className={field} maxLength={300} required />
        </Label>
        <Label label='Severity'>
          <select name='severity' value={values.severity} onChange={set('severity')} className={field}>
            {Object.entries(SEVERITY_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </Label>
        <Label label='Category'>
          <input name='category' value={values.category} onChange={set('category')} className={field} maxLength={40} placeholder='For example "housekeeping" or "pest"' />
        </Label>
        <Label label='What was found' wide>
          <textarea name='description' value={values.description} onChange={set('description')} className={field} rows={3} maxLength={4000} />
        </Label>
        <Label label='Regulation or standard'>
          <input name='regulation' value={values.regulation} onChange={set('regulation')} className={field} maxLength={200} placeholder='For example "FDA 21 CFR 117.35(a)"' />
        </Label>
        <div className='flex flex-col justify-end gap-2 pb-2'>
          <Check name='stop_work' checked={values.stop_work} onChange={value => setValues(current => ({ ...current, stop_work: value }))} label='Stop work' />
          <Check name='product_hold' checked={values.product_hold} onChange={value => setValues(current => ({ ...current, product_hold: value }))} label='Hold product' />
        </div>
      </div>
      <p className='text-textSecondary text-xs'>Critical and major findings open a corrective action. Critical findings notify the location&apos;s sanitation managers.</p>
      <div className='flex gap-2'>
        <Button type='submit' disabled={pending} data-save-finding>
          {pending ? 'Saving…' : 'Record finding'}
        </Button>
        <Button type='button' variant='outline' onClick={() => router.back()}>
          Cancel
        </Button>
      </div>
    </form>
  )
}
