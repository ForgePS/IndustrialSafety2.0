'use client'

import { useState, useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { toast } from '@repo/ui/utils/toast'

import { createChemical, updateChemical } from '@/app/(back)/chemicals/actions'
import type { ChemicalValues, ComponentValues } from '@/app/(back)/chemicals/actions'
import { Pictogram } from '@/components/chemicals/ChemicalBadges'
import {
  casValid,
  chemicalProblems,
  CORROSIVE_CLASSES,
  densityLbPerGal,
  HAZARD_CLASSES,
  NFPA_SPECIALS,
  PHYSICAL_STATES,
  PICTOGRAMS,
  PPE_OPTIONS,
  reportingProblems,
  SIGNAL_WORDS,
  storageGroups,
  STORAGE_GROUP_LABELS,
  suggestedPictograms
} from '@/lib/forgeChemicalRules'

const field = 'bg-background w-full rounded-md border px-3 py-2 text-sm'

export type ChemicalFormValues = Required<Omit<ChemicalValues, 'pictograms' | 'hazard_classes' | 'ppe_required' | 'required_course_ids'>> & {
  pictograms: string[]
  hazard_classes: string[]
  ppe_required: string[]
  required_course_ids: string[]
}

export type ComponentRow = Required<Omit<ComponentValues, 'carcinogen'>> & { carcinogen: boolean; key: string }

export const emptyComponent = (): ComponentRow => ({ key: Math.random().toString(36).slice(2), name: '', cas_number: '', percent_min: '', percent_max: '', osha_pel: '', acgih_tlv: '', carcinogen: false })

/**
 * Port slice 22: request a new chemical, or edit one. Live feedback from chemicalProblems; suggested pictograms from the
 * hazard classes (the SDS is the source); an ingredient editor with CAS check-digit validation.
 */
const ChemicalForm = ({
  mode,
  chemicalId,
  initial,
  initialComponents,
  requestOnly,
  courses = []
}: {
  mode: 'new' | 'edit'
  chemicalId?: string
  initial: ChemicalFormValues
  initialComponents: ComponentRow[]

  /** The person can only request (a reason is required). */
  requestOnly: boolean

  /** Training courses the chemical can require (port slice 22c). */
  courses?: { id: string; title: string; active: boolean }[]
}) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [values, setValues] = useState<ChemicalFormValues>(initial)
  const [components, setComponents] = useState<ComponentRow[]>(initialComponents)
  const [tried, setTried] = useState(false)

  const set = (key: keyof ChemicalFormValues) => (event: { target: { value: string } }) => setValues(current => ({ ...current, [key]: event.target.value }))

  const toggle = (key: 'pictograms' | 'hazard_classes' | 'ppe_required', value: string, on: boolean) =>
    setValues(current => {
      const next = { ...current, [key]: on ? [...new Set([...current[key], value])] : current[key].filter(item => item !== value) }

      // Keep dependent fields consistent: a category only for flammable liquids, an acid/base only for corrosives.
      if (key === 'hazard_classes') {
        if (!next.hazard_classes.includes('flammable_liquid')) next.flammable_category = ''
        if (!next.hazard_classes.some(item => CORROSIVE_CLASSES.includes(item))) next.corrosive_kind = ''
      }

      return next
    })

  const problems = [...chemicalProblems(values, components), ...reportingProblems(values)]
  const density = densityLbPerGal(values.density_lb_per_gal, values.specific_gravity)
  const reasonMissing = mode === 'new' && requestOnly && !values.request_reason.trim()
  const suggested = suggestedPictograms(values.hazard_classes)
  const missingSuggested = suggested.filter(item => !values.pictograms.includes(item))
  const extra = values.pictograms.filter(item => !suggested.includes(item))
  const groups = storageGroups(values.hazard_classes, values.corrosive_kind)
  const isFlammableLiquid = values.hazard_classes.includes('flammable_liquid')
  const isCorrosive = values.hazard_classes.some(item => CORROSIVE_CLASSES.includes(item))

  const input = (key: keyof ChemicalFormValues, label: string, props: Record<string, unknown> = {}) => (
    <label className='flex flex-col gap-1 text-sm font-medium'>
      {label}
      <input name={key} value={(values[key] as string) || ''} onChange={set(key)} className={field} {...props} />
    </label>
  )

  const area = (key: keyof ChemicalFormValues, label: string, hint?: string) => (
    <label className='flex flex-col gap-1 text-sm font-medium'>
      {label}
      <textarea name={key} rows={4} value={(values[key] as string) || ''} onChange={set(key)} className={field} maxLength={6000} />
      {hint ? <span className='text-textSecondary text-xs font-normal'>{hint}</span> : null}
    </label>
  )

  const setComponent = (index: number, key: keyof ComponentRow, value: string | boolean) =>
    setComponents(current => current.map((row, i) => (i === index ? { ...row, [key]: value } : row)))

  return (
    <form
      className='flex max-w-4xl flex-col gap-6'
      data-chemical-form={mode}
      onSubmit={event => {
        event.preventDefault()
        setTried(true)
        if (reasonMissing) return void toast('error', 'Say why the chemical is needed and where it will be used.')
        if (problems.length) return void toast('error', problems[0])
        startTransition(async () => {
          const rows: ComponentValues[] = components.map(row => ({
            name: row.name,
            cas_number: row.cas_number,
            percent_min: row.percent_min,
            percent_max: row.percent_max,
            osha_pel: row.osha_pel,
            acgih_tlv: row.acgih_tlv,
            carcinogen: row.carcinogen
          }))

          const result = mode === 'edit' ? await updateChemical(chemicalId as string, values, rows) : await createChemical(values, rows)

          if (result.error) return void toast('error', result.error)
          toast('success', result.message || 'Saved.')
          router.push('/chemicals/' + result.id)
          router.refresh()
        })
      }}
    >
      <fieldset disabled={pending} className='flex flex-col gap-6'>
        <section className='flex flex-col gap-3'>
          <h2 className='text-lg font-semibold'>Product</h2>
          <div className='grid gap-3 md:grid-cols-2'>
            {input('product_name', 'Product name (as on the label and SDS)', { required: true, maxLength: 300 })}
            {input('manufacturer', 'Manufacturer or supplier', { maxLength: 300 })}
            {input('manufacturer_phone', 'Supplier phone', { maxLength: 60 })}
            {input('emergency_phone', 'Emergency phone (SDS section 1)', { maxLength: 60 })}
            {input('product_code', 'Product code', { maxLength: 120 })}
            {input('synonyms', 'Other names', { maxLength: 1000 })}
            <label className='flex flex-col gap-1 text-sm font-medium'>
              Physical state
              <select name='physical_state' value={values.physical_state} onChange={set('physical_state')} className={field}>
                {Object.entries(PHYSICAL_STATES).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            {input('intended_use', 'What it is used for', { maxLength: 1000 })}
          </div>
          {mode === 'new' ? (
            <label className='flex flex-col gap-1 text-sm font-medium'>
              {requestOnly ? 'Why is it needed, and where will it be used?' : 'Reason for adding (optional)'}
              <textarea name='request_reason' rows={2} value={values.request_reason} onChange={set('request_reason')} className={field} maxLength={2000} />
              {tried && reasonMissing ? <span className='text-error text-xs'>Say why the chemical is needed.</span> : null}
            </label>
          ) : null}
        </section>

        <section className='flex flex-col gap-3'>
          <h2 className='text-lg font-semibold'>GHS hazards (SDS section 2)</h2>
          <div className='flex flex-col gap-1'>
            <span className='text-sm font-medium'>Hazard classes</span>
            <div className='grid gap-x-4 gap-y-1 sm:grid-cols-2 lg:grid-cols-3'>
              {Object.entries(HAZARD_CLASSES).map(([value, label]) => (
                <label key={value} className='flex items-center gap-1 text-sm'>
                  <input type='checkbox' name='hazard_classes' value={value} checked={values.hazard_classes.includes(value)} onChange={event => toggle('hazard_classes', value, event.target.checked)} />
                  {label}
                </label>
              ))}
            </div>
          </div>
          <div className='grid gap-3 md:grid-cols-3'>
            {isFlammableLiquid ? (
              <label className='flex flex-col gap-1 text-sm font-medium'>
                Flammable liquid category
                <select name='flammable_category' value={values.flammable_category} onChange={set('flammable_category')} className={field}>
                  <option value=''>Choose</option>
                  <option value='1'>Category 1 (flash point below 73 °F, boils at or below 95 °F)</option>
                  <option value='2'>Category 2 (flash point below 73 °F, boils above 95 °F)</option>
                  <option value='3'>Category 3 (flash point 73-140 °F)</option>
                  <option value='4'>Category 4 (flash point 140-199.4 °F)</option>
                </select>
              </label>
            ) : null}
            {isFlammableLiquid ? input('flash_point_f', 'Flash point (°F)', { type: 'number', step: 'any' }) : null}
            {isCorrosive ? (
              <label className='flex flex-col gap-1 text-sm font-medium'>
                Corrosive: acid or base?
                <select name='corrosive_kind' value={values.corrosive_kind} onChange={set('corrosive_kind')} className={field}>
                  <option value=''>Neither / not known</option>
                  <option value='acid'>Acid</option>
                  <option value='base'>Base (alkali)</option>
                </select>
              </label>
            ) : null}
            <label className='flex flex-col gap-1 text-sm font-medium'>
              Signal word
              <select name='signal_word' value={values.signal_word} onChange={set('signal_word')} className={field}>
                {Object.entries(SIGNAL_WORDS).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {groups.length ? (
            <p className='text-textSecondary text-xs' data-storage-groups>
              Stored as: {groups.map(group => STORAGE_GROUP_LABELS[group]).join(', ')}.
            </p>
          ) : null}
          <div className='flex flex-col gap-1'>
            <span className='text-sm font-medium'>Pictograms</span>
            <div className='flex flex-wrap gap-3'>
              {Object.keys(PICTOGRAMS).map(value => (
                <label key={value} className='flex flex-col items-center gap-1 rounded-md border p-2 text-xs'>
                  <Pictogram pictogram={value} size={36} />
                  <input type='checkbox' name='pictograms' value={value} checked={values.pictograms.includes(value)} onChange={event => toggle('pictograms', value, event.target.checked)} />
                </label>
              ))}
            </div>
            {missingSuggested.length || extra.length ? (
              <div className='border-warning text-warning mt-1 flex flex-wrap items-center gap-2 rounded-md border p-2 text-xs' data-pictogram-hint>
                {missingSuggested.length ? (
                  <span>
                    The hazard classes usually carry: {missingSuggested.map(item => `${PICTOGRAMS[item].code} ${PICTOGRAMS[item].label}`).join(', ')}. Check section 2 of the SDS.
                  </span>
                ) : null}
                {extra.length ? <span>Not usually used for these classes: {extra.map(item => PICTOGRAMS[item].code).join(', ')}.</span> : null}
                {missingSuggested.length ? (
                  <Button type='button' size='sm' variant='outline' data-use-suggested onClick={() => setValues(current => ({ ...current, pictograms: [...new Set([...current.pictograms, ...missingSuggested])] }))}>
                    Add suggested
                  </Button>
                ) : null}
              </div>
            ) : null}
          </div>
          <div className='grid gap-3 md:grid-cols-2'>
            {area('hazard_statements', 'Hazard statements', 'One per line, for example "H225 Highly flammable liquid and vapor."')}
            {area('precautionary_statements', 'Precautionary statements', 'One per line, for example "P210 Keep away from heat."')}
          </div>
          {area('first_aid', 'First aid (SDS section 4)')}
        </section>

        <section className='flex flex-col gap-3'>
          <h2 className='text-lg font-semibold'>PPE and NFPA 704</h2>
          <div className='grid gap-x-4 gap-y-1 sm:grid-cols-2 lg:grid-cols-3'>
            {Object.entries(PPE_OPTIONS).map(([value, label]) => (
              <label key={value} className='flex items-center gap-1 text-sm'>
                <input type='checkbox' name='ppe_required' value={value} checked={values.ppe_required.includes(value)} onChange={event => toggle('ppe_required', value, event.target.checked)} />
                {label}
              </label>
            ))}
          </div>
          <div className='grid gap-3 md:grid-cols-2'>
            {input('glove_type', 'Glove material', { maxLength: 300 })}
            {input('respirator_type', 'Respirator / cartridge', { maxLength: 300 })}
          </div>
          <div className='grid gap-3 md:grid-cols-4'>
            {(
              [
                ['nfpa_health', 'Health (blue)'],
                ['nfpa_flammability', 'Flammability (red)'],
                ['nfpa_instability', 'Instability (yellow)']
              ] as const
            ).map(([key, label]) => (
              <label key={key} className='flex flex-col gap-1 text-sm font-medium'>
                {label}
                <select name={key} value={values[key]} onChange={set(key)} className={field}>
                  <option value=''>Not rated</option>
                  {[0, 1, 2, 3, 4].map(n => (
                    <option key={n} value={String(n)}>
                      {n}
                    </option>
                  ))}
                </select>
              </label>
            ))}
            <label className='flex flex-col gap-1 text-sm font-medium'>
              Special (white)
              <select name='nfpa_special' value={values.nfpa_special} onChange={set('nfpa_special')} className={field}>
                <option value=''>None</option>
                {Object.entries(NFPA_SPECIALS).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          </div>
        </section>

        <section className='flex flex-col gap-3' data-reporting-fields>
          <h2 className='text-lg font-semibold'>Tier II reporting and training</h2>
          <p className='text-textSecondary text-sm'>
            EPCRA Tier II amounts are in pounds. Containers measured by volume need the density (SDS section 9) or the specific gravity.
          </p>
          <div className='grid gap-3 md:grid-cols-3'>
            {input('density_lb_per_gal', 'Density (lb/gal)', { type: 'number', min: 0, step: 'any' })}
            {input('specific_gravity', 'Specific gravity (water = 1)', { type: 'number', min: 0, step: 'any' })}
            <p className='text-textSecondary self-end pb-2 text-xs' data-density-used>
              {density ? `${Math.round(density * 1000) / 1000} lb/gal used for Tier II.` : 'No density: volumes are left out of Tier II amounts.'}
            </p>
          </div>
          <div className='flex flex-wrap items-end gap-4'>
            <label className='flex items-center gap-2 text-sm'>
              <input
                type='checkbox'
                name='ehs'
                checked={values.ehs}
                onChange={event => setValues(current => ({ ...current, ehs: event.target.checked, ehs_tpq_lb: event.target.checked ? current.ehs_tpq_lb : '' }))}
              />
              Extremely hazardous substance (40 CFR 355)
            </label>
            {values.ehs ? <div className='w-56'>{input('ehs_tpq_lb', 'Threshold planning quantity (lb)', { type: 'number', min: 1, max: 10000, step: 'any' })}</div> : null}
          </div>
          <p className='text-textSecondary text-xs'>Ingredients with a CAS number on the EPA list mark the chemical an EHS on their own.</p>
          {courses.length ? (
            <fieldset className='flex flex-col gap-1' data-required-courses>
              <legend className='text-sm font-medium'>Training required for anyone working where it is used</legend>
              <div className='grid gap-1 md:grid-cols-2'>
                {courses
                  .filter(course => course.active || values.required_course_ids.includes(course.id))
                  .map(course => (
                    <label key={course.id} className='flex items-center gap-2 text-sm'>
                      <input
                        type='checkbox'
                        name='required_course_ids'
                        value={course.id}
                        checked={values.required_course_ids.includes(course.id)}
                        onChange={event =>
                          setValues(current => ({
                            ...current,
                            required_course_ids: event.target.checked ? [...new Set([...current.required_course_ids, course.id])] : current.required_course_ids.filter(id => id !== course.id)
                          }))
                        }
                      />
                      {course.title}
                    </label>
                  ))}
              </div>
            </fieldset>
          ) : null}
        </section>

        <section className='flex flex-col gap-3' data-components-editor>
          <h2 className='text-lg font-semibold'>Ingredients (SDS section 3) and exposure limits (section 8)</h2>
          {components.length ? (
            <div className='flex flex-col gap-2'>
              {components.map((row, index) => {
                const casBad = Boolean(row.cas_number.trim()) && !casValid(row.cas_number.trim())

                return (
                  <div key={row.key} className='grid gap-2 rounded-md border p-2 md:grid-cols-12' data-component-row={index + 1}>
                    <label className='flex flex-col gap-1 text-xs font-medium md:col-span-3'>
                      Ingredient
                      <input name='component_name' aria-label={`Ingredient ${index + 1}`} value={row.name} maxLength={300} onChange={event => setComponent(index, 'name', event.target.value)} className={field} />
                    </label>
                    <label className='flex flex-col gap-1 text-xs font-medium md:col-span-2'>
                      CAS number
                      <input
                        name='component_cas'
                        aria-label={`CAS number ${index + 1}`}
                        value={row.cas_number}
                        placeholder='67-64-1'
                        maxLength={20}
                        onChange={event => setComponent(index, 'cas_number', event.target.value)}
                        className={field + (casBad ? ' border-error' : '')}
                      />
                      {casBad ? <span className='text-error text-[11px] font-normal'>Not a valid CAS number</span> : null}
                    </label>
                    <label className='flex flex-col gap-1 text-xs font-medium'>
                      % low
                      <input name='component_min' type='number' step='any' min={0} max={100} value={row.percent_min} onChange={event => setComponent(index, 'percent_min', event.target.value)} className={field} />
                    </label>
                    <label className='flex flex-col gap-1 text-xs font-medium'>
                      % high
                      <input name='component_max' type='number' step='any' min={0} max={100} value={row.percent_max} onChange={event => setComponent(index, 'percent_max', event.target.value)} className={field} />
                    </label>
                    <label className='flex flex-col gap-1 text-xs font-medium md:col-span-2'>
                      OSHA PEL
                      <input name='component_pel' value={row.osha_pel} placeholder='1000 ppm TWA' maxLength={200} onChange={event => setComponent(index, 'osha_pel', event.target.value)} className={field} />
                    </label>
                    <label className='flex flex-col gap-1 text-xs font-medium md:col-span-2'>
                      ACGIH TLV
                      <input name='component_tlv' value={row.acgih_tlv} placeholder='250 ppm TWA' maxLength={200} onChange={event => setComponent(index, 'acgih_tlv', event.target.value)} className={field} />
                    </label>
                    <div className='flex items-end justify-between gap-2'>
                      <label className='flex items-center gap-1 text-xs'>
                        <input type='checkbox' name='component_carcinogen' checked={row.carcinogen} onChange={event => setComponent(index, 'carcinogen', event.target.checked)} />
                        Carcinogen
                      </label>
                      <Button type='button' size='sm' variant='outline' aria-label={`Remove ingredient ${index + 1}`} onClick={() => setComponents(current => current.filter((_, i) => i !== index))}>
                        ✕
                      </Button>
                    </div>
                  </div>
                )
              })}
            </div>
          ) : (
            <p className='text-textSecondary text-sm'>No ingredients listed.</p>
          )}
          <div>
            <Button type='button' size='sm' variant='outline' data-add-component onClick={() => setComponents(current => [...current, emptyComponent()])}>
              Add ingredient
            </Button>
          </div>
        </section>

        {problems.length && tried ? (
          <ul className='border-error text-error flex list-disc flex-col gap-1 rounded-md border p-3 pl-8 text-sm' data-chemical-problems>
            {problems.map(problem => (
              <li key={problem}>{problem}</li>
            ))}
          </ul>
        ) : null}

        <div className='flex gap-2'>
          <Button type='submit' data-chemical-save>
            {pending ? 'Saving...' : mode === 'edit' ? 'Save changes' : requestOnly ? 'Submit request' : 'Add chemical'}
          </Button>
          <Button type='button' variant='outline' onClick={() => router.back()}>
            Cancel
          </Button>
        </div>
      </fieldset>
    </form>
  )
}

export default ChemicalForm
