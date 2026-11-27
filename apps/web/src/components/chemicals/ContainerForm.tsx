'use client'

import { useState, useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { toast } from '@repo/ui/utils/toast'

import { saveContainer } from '@/app/(back)/chemicals/actions'
import type { ContainerValues } from '@/app/(back)/chemicals/actions'
import type { StoredContainer } from '@/lib/forgeChemicalRules'
import { CHEMICAL_STATUS_LABELS, containerProblems, CONTAINER_TYPES, gallons, newStorageProblems, STORAGE_TYPES, UNITS } from '@/lib/forgeChemicalRules'

const field = 'bg-background w-full rounded-md border px-3 py-2 text-sm'

export type ContainerChemical = {
  id: string
  chemical_number: string
  product_name: string
  status: string
  allowed_location_ids: string[]
  hazard_classes: string[]
  corrosive_kind: string | null
  flammable_category: number | null
}

export type ContainerFormValues = Required<Omit<ContainerValues, 'secondary_container' | 'labeled'>> & { secondary_container: boolean; labeled: boolean }

/**
 * Port slice 22: add or edit a container. The storage problems the container would add to its area (incompatible groups,
 * flammable liquid limits) show live from newStorageProblems; when the company blocks them the database refuses the save.
 */
const ContainerForm = ({
  containerId,
  initial,
  chemicals,
  locations,
  existing,
  requireApproval,
  blockStorageProblems,
  today
}: {
  containerId?: string
  initial: ContainerFormValues
  chemicals: ContainerChemical[]
  locations: { id: string; name: string }[]

  /** In-use containers (with their id) that the new one is checked against. */
  existing: (StoredContainer & { id: string })[]
  requireApproval: boolean
  blockStorageProblems: boolean
  today: string
}) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [values, setValues] = useState<ContainerFormValues>(initial)
  const [tried, setTried] = useState(false)
  const set = (key: keyof ContainerFormValues) => (event: { target: { value: string } }) => setValues(current => ({ ...current, [key]: event.target.value }))
  const chemical = chemicals.find(item => item.id === values.chemical_id) || null
  const problems = containerProblems(values, chemical, requireApproval, today)
  const size = Number(values.size)
  const count = Number(values.container_count || 1)

  const storage =
    chemical && values.location_id && values.area.trim() && size > 0 && values.unit
      ? newStorageProblems(
          existing,
          {
            location_id: values.location_id,
            area: values.area,
            storage_type: values.storage_type,
            container_count: count,
            size,
            unit: values.unit,
            chemical: { id: chemical.id, product_name: chemical.product_name, hazard_classes: chemical.hazard_classes, corrosive_kind: chemical.corrosive_kind, flammable_category: chemical.flammable_category }
          },
          containerId ? existing.findIndex(row => row.id === containerId) : undefined
        )
      : []

  const areas = [...new Set(existing.filter(row => row.location_id === values.location_id).map(row => row.area))].sort()
  const gal = size > 0 && values.unit ? gallons(count * size, values.unit) : null

  return (
    <form
      className='flex max-w-3xl flex-col gap-4'
      data-container-form={containerId ? 'edit' : 'new'}
      onSubmit={event => {
        event.preventDefault()
        setTried(true)
        if (problems.length) return void toast('error', problems[0])
        if (storage.length && blockStorageProblems) return void toast('error', storage[0].message)
        startTransition(async () => {
          const result = await saveContainer(containerId || null, values)

          if (result.error) return void toast('error', result.error)
          toast('success', result.message || 'Saved.')
          router.push('/chemicals/inventory/' + result.id)
          router.refresh()
        })
      }}
    >
      <fieldset disabled={pending} className='flex flex-col gap-4'>
        <div className='grid gap-3 md:grid-cols-2'>
          <label className='flex flex-col gap-1 text-sm font-medium md:col-span-2'>
            Chemical
            <select name='chemical_id' value={values.chemical_id} disabled={Boolean(containerId)} onChange={set('chemical_id')} className={field}>
              <option value=''>Choose a chemical</option>
              {chemicals.map(item => (
                <option key={item.id} value={item.id}>
                  {item.chemical_number} {item.product_name}
                  {item.status !== 'approved' ? ` (${CHEMICAL_STATUS_LABELS[item.status] || item.status})` : ''}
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
            Room or storage area
            <input name='area' list='container-areas' value={values.area} maxLength={200} placeholder='Paint room, cabinet 2' onChange={set('area')} className={field} />
            <datalist id='container-areas'>
              {areas.map(item => (
                <option key={item} value={item} />
              ))}
            </datalist>
          </label>
          <label className='flex flex-col gap-1 text-sm font-medium'>
            Stored in
            <select name='storage_type' value={values.storage_type} onChange={set('storage_type')} className={field}>
              {Object.entries(STORAGE_TYPES).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label className='flex flex-col gap-1 text-sm font-medium'>
            Container
            <select name='container_type' value={values.container_type} onChange={set('container_type')} className={field}>
              {Object.entries(CONTAINER_TYPES).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className='grid gap-3 md:grid-cols-3'>
          <label className='flex flex-col gap-1 text-sm font-medium'>
            Number of containers
            <input name='container_count' type='number' min={1} max={10000} step={1} value={values.container_count} onChange={set('container_count')} className={field} />
          </label>
          <label className='flex flex-col gap-1 text-sm font-medium'>
            Size of each
            <input name='size' type='number' min={0} step='any' value={values.size} onChange={set('size')} className={field} />
          </label>
          <label className='flex flex-col gap-1 text-sm font-medium'>
            Unit
            <select name='unit' value={values.unit} onChange={set('unit')} className={field}>
              <option value=''>Choose</option>
              {Object.entries(UNITS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        </div>
        {gal !== null ? <p className='text-textSecondary text-xs'>{Math.round(gal * 100) / 100} gal in all.</p> : null}
        <div className='grid gap-3 md:grid-cols-3'>
          <label className='flex flex-col gap-1 text-sm font-medium'>
            Lot number
            <input name='lot_number' value={values.lot_number} maxLength={120} onChange={set('lot_number')} className={field} />
          </label>
          <label className='flex flex-col gap-1 text-sm font-medium'>
            Received
            <input name='received_on' type='date' max={today} value={values.received_on} onChange={set('received_on')} className={field} />
          </label>
          <label className='flex flex-col gap-1 text-sm font-medium'>
            Expires
            <input name='expires_on' type='date' value={values.expires_on} onChange={set('expires_on')} className={field} />
          </label>
        </div>
        <div className='flex flex-wrap gap-4 text-sm'>
          <label className='flex items-center gap-1'>
            <input type='checkbox' name='secondary_container' checked={values.secondary_container} onChange={event => setValues(current => ({ ...current, secondary_container: event.target.checked, labeled: event.target.checked ? current.labeled : true }))} />
            Secondary (workplace) container, filled from the original
          </label>
          {values.secondary_container ? (
            <label className='flex items-center gap-1'>
              <input type='checkbox' name='labeled' checked={values.labeled} onChange={event => setValues(current => ({ ...current, labeled: event.target.checked }))} />
              Labeled (1910.1200(f)(6))
            </label>
          ) : null}
        </div>
        <label className='flex flex-col gap-1 text-sm font-medium'>
          Notes
          <textarea name='notes' rows={2} value={values.notes} maxLength={2000} onChange={set('notes')} className={field} />
        </label>

        {storage.length ? (
          <div className={'rounded-md border p-3 text-sm ' + (blockStorageProblems ? 'border-error text-error' : 'border-warning text-warning')} data-storage-warning>
            <p className='font-semibold'>{blockStorageProblems ? 'This container would be refused:' : 'Storage warning:'}</p>
            <ul className='list-disc pl-5'>
              {storage.map(problem => (
                <li key={problem.message} data-storage-warning-item={problem.kind}>
                  {problem.message}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        {problems.length && (tried || values.chemical_id) ? (
          <ul className='text-error flex list-disc flex-col gap-1 pl-5 text-sm' data-container-problems>
            {problems.map(problem => (
              <li key={problem}>{problem}</li>
            ))}
          </ul>
        ) : null}
        <div className='flex gap-2'>
          <Button type='submit' data-container-save>
            {pending ? 'Saving...' : containerId ? 'Save container' : 'Add container'}
          </Button>
          <Button type='button' variant='outline' onClick={() => router.back()}>
            Cancel
          </Button>
        </div>
      </fieldset>
    </form>
  )
}

export default ContainerForm
