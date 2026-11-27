'use client'

import { useState, useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { toast } from '@repo/ui/utils/toast'

import { recordExposure } from '@/app/(back)/chemicals/actions'
import type { ExposureValues } from '@/app/(back)/chemicals/actions'
import { ExposureBadge } from '@/components/chemicals/ChemicalBadges'
import { EXPOSURE_UNITS, exposureProblems, LIMIT_TYPES, percentOfLimit, SAMPLE_TYPES } from '@/lib/forgeChemicalRules'

const field = 'bg-background w-full rounded-md border px-3 py-2 text-sm'

type Option = { id: string; name: string }

export type ExposureChemical = Option & { components: { name: string; osha_pel: string | null; acgih_tlv: string | null }[] }

/** Port slice 22: record an exposure monitoring sample (1910.1020 record), with the result against the limit shown live. */
const ExposureForm = ({ chemicals, people, locations, today, initialChemicalId = '' }: { chemicals: ExposureChemical[]; people: Option[]; locations: Option[]; today: string; initialChemicalId?: string }) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()

  const blank: Required<ExposureValues> = {
    chemical_id: initialChemicalId,
    component_name: '',
    sample_type: 'personal',
    personnel_id: '',
    location_id: locations.length === 1 ? locations[0].id : '',
    task: '',
    sampled_on: today,
    duration_minutes: '',
    limit_type: 'twa',
    result: '',
    limit_value: '',
    unit: 'ppm',
    method: '',
    lab_name: '',
    notes: ''
  }

  const [values, setValues] = useState(blank)
  const set = (key: keyof ExposureValues) => (event: { target: { value: string } }) => setValues(current => ({ ...current, [key]: event.target.value }))
  const problems = exposureProblems(values, today)
  const chemical = chemicals.find(item => item.id === values.chemical_id)
  const component = chemical?.components.find(item => item.name === values.component_name)
  const result = Number(values.result)
  const limit = Number(values.limit_value)
  const showResult = values.result !== '' && values.limit_value !== '' && result >= 0 && limit > 0

  return (
    <form
      className='flex max-w-3xl flex-col gap-4'
      data-exposure-form
      onSubmit={event => {
        event.preventDefault()
        if (problems.length) return void toast('error', problems[0])
        if (!values.location_id) return void toast('error', 'Choose the location where the sample was taken.')
        startTransition(async () => {
          const saved = await recordExposure(values)

          if (saved.error) return void toast('error', saved.error)
          toast('success', saved.message || 'Saved.')
          setValues(blank)
          router.refresh()
        })
      }}
    >
      <fieldset disabled={pending} className='flex flex-col gap-4'>
        <div className='grid gap-3 md:grid-cols-2'>
          <label className='flex flex-col gap-1 text-sm font-medium'>
            Chemical
            <select name='chemical_id' value={values.chemical_id} onChange={event => setValues(current => ({ ...current, chemical_id: event.target.value, component_name: '' }))} className={field}>
              <option value=''>Choose a chemical</option>
              {chemicals.map(item => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
          </label>
          <label className='flex flex-col gap-1 text-sm font-medium'>
            Ingredient sampled
            <select name='component_name' value={values.component_name} onChange={set('component_name')} className={field}>
              <option value=''>The product</option>
              {(chemical?.components || []).map(item => (
                <option key={item.name} value={item.name}>
                  {item.name}
                </option>
              ))}
            </select>
            {component && (component.osha_pel || component.acgih_tlv) ? (
              <span className='text-textSecondary text-xs font-normal'>
                {component.osha_pel ? `OSHA PEL ${component.osha_pel}` : ''}
                {component.osha_pel && component.acgih_tlv ? ' · ' : ''}
                {component.acgih_tlv ? `ACGIH TLV ${component.acgih_tlv}` : ''}
              </span>
            ) : null}
          </label>
          <label className='flex flex-col gap-1 text-sm font-medium'>
            Sample type
            <select name='sample_type' value={values.sample_type} onChange={set('sample_type')} className={field}>
              {Object.entries(SAMPLE_TYPES).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label className='flex flex-col gap-1 text-sm font-medium'>
            Person sampled{values.sample_type === 'area' ? ' (optional)' : ''}
            <select name='personnel_id' value={values.personnel_id} onChange={set('personnel_id')} className={field}>
              <option value=''>Choose a person</option>
              {people.map(item => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
          </label>
          <label className='flex flex-col gap-1 text-sm font-medium'>
            Location
            <select name='location_id' value={values.location_id} onChange={set('location_id')} className={field}>
              <option value=''>Choose a location</option>
              {locations.map(item => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
          </label>
          <label className='flex flex-col gap-1 text-sm font-medium'>
            Task or work area
            <input name='task' value={values.task} maxLength={500} onChange={set('task')} className={field} />
          </label>
        </div>
        <div className='grid gap-3 md:grid-cols-3'>
          <label className='flex flex-col gap-1 text-sm font-medium'>
            Sampled on
            <input name='sampled_on' type='date' max={today} value={values.sampled_on} onChange={set('sampled_on')} className={field} />
          </label>
          <label className='flex flex-col gap-1 text-sm font-medium'>
            Duration (minutes)
            <input name='duration_minutes' type='number' min={1} max={1440} step={1} value={values.duration_minutes} onChange={set('duration_minutes')} className={field} />
          </label>
          <label className='flex flex-col gap-1 text-sm font-medium'>
            Limit type
            <select name='limit_type' value={values.limit_type} onChange={set('limit_type')} className={field}>
              {Object.entries(LIMIT_TYPES).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label className='flex flex-col gap-1 text-sm font-medium'>
            Result
            <input name='result' type='number' min={0} step='any' value={values.result} onChange={set('result')} className={field} />
          </label>
          <label className='flex flex-col gap-1 text-sm font-medium'>
            Limit it is compared with (PEL or TLV)
            <input name='limit_value' type='number' min={0} step='any' value={values.limit_value} onChange={set('limit_value')} className={field} />
          </label>
          <label className='flex flex-col gap-1 text-sm font-medium'>
            Unit
            <select name='unit' value={values.unit} onChange={set('unit')} className={field}>
              {Object.entries(EXPOSURE_UNITS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        </div>
        {showResult ? (
          <p className='flex items-center gap-2 text-sm' data-exposure-preview>
            <ExposureBadge result={result} limit={limit} /> {percentOfLimit(result, limit)}% of the limit.
          </p>
        ) : null}
        <div className='grid gap-3 md:grid-cols-2'>
          <label className='flex flex-col gap-1 text-sm font-medium'>
            Sampling and analysis method
            <input name='method' value={values.method} maxLength={300} placeholder='NIOSH 1300' onChange={set('method')} className={field} />
          </label>
          <label className='flex flex-col gap-1 text-sm font-medium'>
            Laboratory
            <input name='lab_name' value={values.lab_name} maxLength={300} onChange={set('lab_name')} className={field} />
          </label>
        </div>
        <label className='flex flex-col gap-1 text-sm font-medium'>
          Notes
          <textarea name='notes' rows={2} value={values.notes} maxLength={2000} onChange={set('notes')} className={field} />
        </label>
        <div>
          <Button type='submit' data-exposure-save>
            {pending ? 'Saving...' : 'Record sample'}
          </Button>
        </div>
      </fieldset>
    </form>
  )
}

export default ExposureForm
