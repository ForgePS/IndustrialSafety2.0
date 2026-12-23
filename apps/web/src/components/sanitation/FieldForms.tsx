'use client'

import { useMemo, useState, useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { toast } from '@repo/ui/utils/toast'

import { moveFinding, openFindingCapa, recordDust, startInspection } from '@/app/(back)/sanitation/actions'
import type { DustValues, StartValues } from '@/app/(back)/sanitation/actions'
import { appPath } from '@/lib/appPath'
import { dustExceeds, findingMoves, moveNeedsNote, TEMPLATE_CATEGORIES, thresholdLabel, toInches } from '@/lib/forgeSanitationRules'
import type { TemplateCategory } from '@/lib/forgeSanitationRules'

import { field } from './SanitationBits'

/** Port slice 30a: start an inspection, record dust, and move a finding. */

type Choice = { id: string; name: string }
type AreaChoice = Choice & { location_id: string; is_priority: boolean }

/** Uploads one photo to a Sanitation photo route, given without the base path; returns the stored path. */
export const uploadPhoto = async (url: string, file: File) => {
  const body = new FormData()

  body.append('file', file)
  const response = await fetch(appPath(url), { method: 'POST', body })
  const data = await response.json().catch(() => ({}))

  if (!response.ok || !data.path) throw new Error(data.error || 'Unable to upload the photo.')

  return data.path as string
}

export const StartInspectionForm = ({
  initial,
  locations,
  areas,
  templates
}: {
  initial: StartValues
  locations: Choice[]
  areas: AreaChoice[]
  templates: (Choice & { category: string; questions: number; builtIn: boolean })[]
}) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [values, setValues] = useState(initial)
  const set = (key: keyof StartValues) => (event: { target: { value: string } }) => setValues(current => ({ ...current, [key]: event.target.value }))
  const here = areas.filter(area => area.location_id === values.location_id)
  const template = templates.find(item => item.id === values.template_id)
  const preop = template?.category === 'preop'

  return (
    <form
      className='flex max-w-3xl flex-col gap-4'
      data-start-inspection
      onSubmit={event => {
        event.preventDefault()
        if (!values.location_id) return void toast('error', 'Choose the location.')
        if (!values.template_id) return void toast('error', 'Choose a checklist.')
        startTransition(async () => {
          const result = await startInspection(values)

          if (result.error) return void toast('error', result.error)
          router.push('/sanitation/inspections/' + result.id)
        })
      }}
    >
      <div className='grid gap-4 md:grid-cols-2'>
        <label className='flex flex-col gap-1 text-sm font-medium'>
          Location
          <select name='location_id' value={values.location_id} onChange={event => setValues(current => ({ ...current, location_id: event.target.value, area_id: '' }))} className={field}>
            <option value=''>Choose</option>
            {locations.map(location => (
              <option key={location.id} value={location.id}>
                {location.name}
              </option>
            ))}
          </select>
        </label>
        <label className='flex flex-col gap-1 text-sm font-medium'>
          Area
          <select name='area_id' value={values.area_id} onChange={set('area_id')} className={field}>
            <option value=''>The whole location</option>
            {here.map(area => (
              <option key={area.id} value={area.id}>
                {area.name}
                {area.is_priority ? ' (priority)' : ''}
              </option>
            ))}
          </select>
        </label>
        <label className='flex flex-col gap-1 text-sm font-medium md:col-span-2'>
          Checklist
          <select name='template_id' value={values.template_id} onChange={set('template_id')} className={field}>
            <option value=''>Choose</option>
            <optgroup label="Company's checklists">
              {templates
                .filter(item => !item.builtIn)
                .map(item => (
                  <option key={item.id} value={item.id}>
                    {item.name} ({item.questions} questions)
                  </option>
                ))}
            </optgroup>
            <optgroup label='Built-in checklists'>
              {templates
                .filter(item => item.builtIn)
                .map(item => (
                  <option key={item.id} value={item.id}>
                    {item.name}: {TEMPLATE_CATEGORIES[item.category as TemplateCategory] || item.category} ({item.questions} questions)
                  </option>
                ))}
            </optgroup>
          </select>
        </label>
        <label className='flex flex-col gap-1 text-sm font-medium md:col-span-2'>
          Title
          <input name='title' value={values.title} onChange={set('title')} className={field} maxLength={300} placeholder='Made from the checklist and area if blank' />
        </label>
        <label className='flex flex-col gap-1 text-sm font-medium'>
          Shift
          <input name='shift' value={values.shift} onChange={set('shift')} className={field} maxLength={60} />
        </label>
        {preop ? (
          <>
            <label className='flex flex-col gap-1 text-sm font-medium'>
              Product line
              <input name='product_line' value={values.product_line} onChange={set('product_line')} className={field} maxLength={200} />
            </label>
            <label className='flex flex-col gap-1 text-sm font-medium'>
              Production order
              <input name='production_order' value={values.production_order} onChange={set('production_order')} className={field} maxLength={120} />
            </label>
          </>
        ) : null}
      </div>
      {preop ? (
        <p className='text-textSecondary text-sm'>
          A pre-operational inspection releases the line for production when nothing fails, and puts it on production hold when anything does. A failed critical
          item also stops work.
        </p>
      ) : null}
      <div className='flex gap-2'>
        <Button type='submit' disabled={pending} data-start>
          {pending ? 'Starting…' : 'Start inspection'}
        </Button>
        <Button type='button' variant='outline' onClick={() => router.back()}>
          Cancel
        </Button>
      </div>
    </form>
  )
}

export const DustForm = ({
  initial,
  locations,
  areas,
  thresholds,
  units,
  inspectionLabel,
  doneHref
}: {
  initial: DustValues
  locations: Choice[]
  areas: AreaChoice[]
  thresholds: Record<string, number>
  units: Record<string, 'in' | 'mm'>
  inspectionLabel?: string | null
  doneHref: string
}) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [uploading, setUploading] = useState(false)
  const [values, setValues] = useState(initial)
  const set = (key: keyof DustValues) => (event: { target: { value: string } }) => setValues(current => ({ ...current, [key]: event.target.value }))
  const here = areas.filter(area => area.location_id === values.location_id)
  const area = areas.find(item => item.id === values.area_id)
  const priority = Boolean(values.is_priority || area?.is_priority)
  const threshold = thresholds[values.location_id] ?? 0.125
  const depth = Number(values.depth)

  const preview = useMemo(() => {
    if (values.depth.trim() === '' || !Number.isFinite(depth) || depth < 0) return null
    const inches = toInches(depth, values.unit === 'mm' ? 'mm' : 'in')

    return { inches, exceeds: dustExceeds(inches, threshold, priority) }
  }, [depth, values.depth, values.unit, threshold, priority])

  return (
    <form
      className='flex max-w-3xl flex-col gap-4'
      data-dust-form
      onSubmit={event => {
        event.preventDefault()
        if (!values.location_id) return void toast('error', 'Choose the location.')
        if (!preview) return void toast('error', 'Enter the dust depth as a number of 0 or more.')
        startTransition(async () => {
          const result = await recordDust({ ...values, measured_at: values.measured_at ? new Date(values.measured_at).toISOString() : '' })

          if (result.error) return void toast('error', result.error)
          toast(result.exceeds ? 'error' : 'success', result.message || 'Recorded.')
          if (result.warning) toast('error', result.warning)
          router.push(doneHref)
          router.refresh()
        })
      }}
    >
      {inspectionLabel ? <p className='text-sm'>For inspection {inspectionLabel}.</p> : null}
      <div className='grid gap-4 md:grid-cols-2'>
        <label className='flex flex-col gap-1 text-sm font-medium'>
          Location
          <select
            name='location_id'
            value={values.location_id}
            disabled={Boolean(initial.inspection_id)}
            onChange={event => {
              const next = event.target.value

              setValues(current => ({ ...current, location_id: next, area_id: '', unit: units[next] || current.unit }))
            }}
            className={field}
          >
            <option value=''>Choose</option>
            {locations.map(location => (
              <option key={location.id} value={location.id}>
                {location.name}
              </option>
            ))}
          </select>
        </label>
        <label className='flex flex-col gap-1 text-sm font-medium'>
          Area
          <select name='area_id' value={values.area_id} onChange={set('area_id')} className={field}>
            <option value=''>No particular area</option>
            {here.map(item => (
              <option key={item.id} value={item.id}>
                {item.name}
                {item.is_priority ? ' (priority)' : ''}
              </option>
            ))}
          </select>
        </label>
        <label className='flex flex-col gap-1 text-sm font-medium'>
          Surface
          <input name='surface' value={values.surface} onChange={set('surface')} className={field} maxLength={200} placeholder='For example "Floor", "Beam", "Motor top"' />
        </label>
        <label className='flex flex-col gap-1 text-sm font-medium'>
          Measurement point
          <input name='measurement_point' value={values.measurement_point} onChange={set('measurement_point')} className={field} maxLength={300} />
        </label>
        <div className='flex gap-2'>
          <label className='flex flex-1 flex-col gap-1 text-sm font-medium'>
            Dust depth
            <input name='depth' type='number' step='any' min='0' value={values.depth} onChange={set('depth')} className={field} required />
          </label>
          <label className='flex w-32 flex-col gap-1 text-sm font-medium'>
            Unit
            <select name='unit' value={values.unit} onChange={set('unit')} className={field}>
              <option value='in'>inches</option>
              <option value='mm'>mm</option>
            </select>
          </label>
        </div>
        <label className='flex flex-col gap-1 text-sm font-medium'>
          Method
          <input name='method' value={values.method} onChange={set('method')} className={field} maxLength={120} placeholder='For example "Depth gauge" or "Ruler"' />
        </label>
        <label className='flex flex-col gap-1 text-sm font-medium'>
          Measured at (blank for now)
          <input name='measured_at' type='datetime-local' value={values.measured_at} onChange={set('measured_at')} className={field} />
        </label>
        <div className='flex items-end pb-2'>
          <label className='flex items-center gap-2 text-sm'>
            <input
              type='checkbox'
              name='is_priority'
              checked={priority}
              disabled={area?.is_priority}
              onChange={event => setValues(current => ({ ...current, is_priority: event.target.checked }))}
            />
            Priority housekeeping area
          </label>
        </div>
      </div>
      {preview ? (
        <p className={'rounded-md border p-3 text-sm ' + (preview.exceeds ? 'border-destructive text-destructive' : '')} data-dust-preview={preview.exceeds ? 'over' : 'ok'}>
          {preview.inches} in.{' '}
          {priority
            ? preview.exceeds
              ? `Over the ${thresholdLabel(threshold)} action level: saving opens a critical finding and a corrective action, and notifies the location's sanitation managers.`
              : `Within the ${thresholdLabel(threshold)} action level.`
            : 'Not a priority housekeeping area, so no fixed limit applies.'}
        </p>
      ) : null}
      <label className='flex flex-col gap-1 text-sm font-medium'>
        Comments
        <textarea name='comments' value={values.comments} onChange={set('comments')} className={field} rows={2} maxLength={2000} />
      </label>
      <div className='flex flex-col gap-2'>
        <span className='text-sm font-medium'>Photos</span>
        <div className='flex flex-wrap gap-2'>
          {values.photos.map(path => (
            <span key={path} className='text-textSecondary rounded-md border px-2 py-1 text-xs'>
              Photo {values.photos.indexOf(path) + 1}
              <button type='button' className='ml-2 underline' onClick={() => setValues(current => ({ ...current, photos: current.photos.filter(item => item !== path) }))}>
                Remove
              </button>
            </span>
          ))}
        </div>
        {values.photos.length < 10 ? (
          <input
            type='file'
            accept='image/jpeg,image/png,image/webp'
            capture='environment'
            disabled={uploading}
            data-dust-photo
            onChange={async event => {
              const file = event.target.files?.[0]

              event.target.value = ''
              if (!file) return
              setUploading(true)

              try {
                const path = await uploadPhoto('/sanitation/dust/photos', file)

                setValues(current => ({ ...current, photos: [...current.photos, path] }))
              } catch (error) {
                toast('error', error instanceof Error ? error.message : 'Unable to upload the photo.')
              } finally {
                setUploading(false)
              }
            }}
          />
        ) : null}
      </div>
      <div className='flex gap-2'>
        <Button type='submit' disabled={pending || uploading} data-save-dust>
          {pending ? 'Saving…' : 'Record measurement'}
        </Button>
        <Button type='button' variant='outline' onClick={() => router.back()}>
          Cancel
        </Button>
      </div>
    </form>
  )
}

const MOVE_LABELS: Record<string, string> = { in_progress: 'Start correction', closed: 'Close finding', open: 'Reopen' }

export const FindingActions = ({ findingId, status, needsCapa }: { findingId: string; status: string; needsCapa: boolean }) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [move, setMove] = useState<string | null>(null)
  const [note, setNote] = useState('')

  const run = (to: string) =>
    startTransition(async () => {
      const result = await moveFinding(findingId, to, note)

      if (result.error) return void toast('error', result.error)
      toast('success', result.message || 'Saved.')
      setMove(null)
      setNote('')
      router.refresh()
    })

  return (
    <div className='flex flex-col gap-3 print:hidden' data-finding-actions>
      <div className='flex flex-wrap gap-2'>
        {findingMoves(status).map(to => (
          <Button
            key={to}
            type='button'
            variant={to === 'closed' ? 'default' : 'outline'}
            disabled={pending}
            data-move={to}
            onClick={() => (moveNeedsNote(to) ? setMove(to) : run(to))}
          >
            {MOVE_LABELS[to]}
          </Button>
        ))}
        {needsCapa ? (
          <Button
            type='button'
            variant='outline'
            disabled={pending}
            onClick={() =>
              startTransition(async () => {
                const result = await openFindingCapa(findingId)

                if (result.error) return void toast('error', result.error)
                toast('success', result.message || 'Done.')
                router.refresh()
              })
            }
          >
            Open corrective action
          </Button>
        ) : null}
      </div>
      {move ? (
        <form
          className='flex max-w-2xl flex-col gap-2'
          onSubmit={event => {
            event.preventDefault()
            if (!note.trim()) return void toast('error', move === 'closed' ? 'Say how the finding was corrected.' : 'Say why the finding is being reopened.')
            run(move)
          }}
        >
          <label className='flex flex-col gap-1 text-sm font-medium'>
            {move === 'closed' ? 'How was it corrected?' : 'Why is it being reopened?'}
            <textarea name='note' value={note} onChange={event => setNote(event.target.value)} className={field} rows={3} maxLength={2000} />
          </label>
          <div className='flex gap-2'>
            <Button type='submit' disabled={pending} data-confirm-move={move}>
              {move === 'closed' ? 'Close finding' : 'Reopen finding'}
            </Button>
            <Button type='button' variant='outline' onClick={() => setMove(null)}>
              Cancel
            </Button>
          </div>
        </form>
      ) : null}
    </div>
  )
}

