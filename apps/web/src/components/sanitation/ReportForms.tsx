'use client'

import { useState, useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { toast } from '@repo/ui/utils/toast'

import {
  archivePestDevice,
  collectSample,
  createSanitationQr,
  moveConcern,
  moveSpill,
  recordPestCheck,
  recordSampleResult,
  reportConcern,
  reportSpill,
  savePestDevice,
  spillFinding
} from '@/app/(back)/sanitation/actions'
import type { ConcernValues, PestCheckValues, PestDeviceValues, SampleValues, SpillValues } from '@/app/(back)/sanitation/actions'
import {
  ACTIVITY_LEVELS,
  CONCERN_TYPES,
  DEVICE_TYPES,
  PEST_FREQUENCIES,
  pestSeverity,
  SAMPLE_TYPES,
  SEVERITY_LABELS,
  SPILL_HAZARDS,
  TARGET_PESTS
} from '@/lib/forgeSanitationRules'
import type { SpillMove } from '@/lib/forgeSanitationRules'

import { Check, localInput, PhotoPicker, toIso } from './CleaningForms'
import { field } from './SanitationBits'

/** Port slice 30c: forms for spills, concern reports, pest devices and checks, and environmental samples. */

type Choice = { id: string; name: string }
type Located = Choice & { location_id: string | null }

const label = 'flex flex-col gap-1 text-sm font-medium'
const PHOTO_URL = '/sanitation/reports/photos'

const Options = ({ items, blank }: { items: Record<string, string> | Choice[]; blank?: string }) => (
  <>
    {blank !== undefined ? <option value=''>{blank}</option> : null}
    {Array.isArray(items)
      ? items.map(item => (
          <option key={item.id} value={item.id}>
            {item.name}
          </option>
        ))
      : Object.entries(items).map(([key, text]) => (
          <option key={key} value={key}>
            {text}
          </option>
        ))}
  </>
)

/** Location and area pickers shared by the report forms (the area sets the location). */
const Place = ({
  values,
  locations,
  areas,
  onChange,
  areaBlank = 'Not a listed area'
}: {
  values: { location_id: string; area_id: string }
  locations: Choice[]
  areas: Located[]
  onChange: (next: { location_id: string; area_id: string }) => void
  areaBlank?: string
}) => (
  <>
    <label className={label}>
      Location
      <select name='location_id' value={values.location_id} onChange={event => onChange({ location_id: event.target.value, area_id: '' })} className={field}>
        <Options items={locations} blank='Choose' />
      </select>
    </label>
    <label className={label}>
      Area
      <select
        name='area_id'
        value={values.area_id}
        onChange={event => onChange({ location_id: areas.find(area => area.id === event.target.value)?.location_id || values.location_id, area_id: event.target.value })}
        className={field}
      >
        <Options items={areas.filter(area => !values.location_id || area.location_id === values.location_id)} blank={areaBlank} />
      </select>
    </label>
  </>
)

const useSubmit = () => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()

  const submit = (run: () => Promise<{ error?: string; message?: string; id?: string; warning?: string }>, then?: (id?: string) => string | null) =>
    startTransition(async () => {
      const result = await run()

      if (result.error) return void toast('error', result.error)
      toast('success', result.message || 'Saved.')
      if (result.warning) toast('error', result.warning)
      const next = then?.(result.id)

      if (next) router.push(next)
      router.refresh()
    })

  return { pending, submit }
}

// ---------------------------------------------------------------------------
// Spills
// ---------------------------------------------------------------------------

export const SpillForm = ({ initial, locations, areas, assets, doneHref }: { initial: SpillValues; locations: Choice[]; areas: Located[]; assets: Located[]; doneHref?: string }) => {
  const { pending, submit } = useSubmit()
  const [values, setValues] = useState(initial)
  const set = (key: keyof SpillValues) => (event: { target: { value: string } }) => setValues(current => ({ ...current, [key]: event.target.value }))

  return (
    <form
      className='flex max-w-3xl flex-col gap-4'
      data-spill-form
      onSubmit={event => {
        event.preventDefault()
        submit(() => reportSpill(values), id => (doneHref ? doneHref + (id || '') : '/sanitation/spills/' + id))
      }}
    >
      <div className='grid gap-4 md:grid-cols-2'>
        <Place values={values} locations={locations} areas={areas} onChange={next => setValues(current => ({ ...current, ...next }))} />
        <label className={label}>
          What spilled
          <input name='product' value={values.product} onChange={set('product')} className={field} maxLength={300} required placeholder='For example "Soybeans" or "Hydraulic oil"' />
        </label>
        <label className={label}>
          About how much
          <input name='estimated_quantity' value={values.estimated_quantity} onChange={set('estimated_quantity')} className={field} maxLength={120} placeholder='For example "2 tons"' />
        </label>
        <label className={label}>
          Where exactly
          <input name='exact_location' value={values.exact_location} onChange={set('exact_location')} className={field} maxLength={500} />
        </label>
        <label className={label}>
          Equipment involved
          <select name='asset_id' value={values.asset_id} onChange={set('asset_id')} className={field}>
            <Options items={assets.filter(asset => !values.location_id || !asset.location_id || asset.location_id === values.location_id)} blank='None' />
          </select>
        </label>
      </div>
      <label className={label}>
        Cause
        <textarea name='cause' value={values.cause} onChange={set('cause')} className={field} rows={2} maxLength={4000} />
      </label>
      <fieldset className='flex flex-col gap-2'>
        <legend className='text-sm font-medium'>Hazards</legend>
        {SPILL_HAZARDS.map(hazard => (
          <Check key={hazard.key} name={hazard.key} checked={values[hazard.key]} onChange={value => setValues(current => ({ ...current, [hazard.key]: value }))}>
            {hazard.label}
          </Check>
        ))}
      </fieldset>
      <label className={label}>
        Effect on production
        <textarea name='production_impact' value={values.production_impact} onChange={set('production_impact')} className={field} rows={2} maxLength={4000} />
      </label>
      <PhotoPicker url={PHOTO_URL} name='spill_photo' label='Photos' photos={values.photos} onChange={photos => setValues(current => ({ ...current, photos }))} />
      <div>
        <Button type='submit' disabled={pending} data-save-spill>
          {pending ? 'Sending…' : 'Report spill'}
        </Button>
      </div>
    </form>
  )
}

const SPILL_MOVE_LABELS: Record<SpillMove, string> = { start: 'Start clean-up', cleaned: 'Mark cleaned', verify: 'Verify clean-up', close: 'Close spill' }

export const SpillActions = ({ spillId, moves, canFinding }: { spillId: string; moves: SpillMove[]; canFinding: boolean }) => {
  const { pending, submit } = useSubmit()
  const [note, setNote] = useState('')
  const [severity, setSeverity] = useState('major')

  if (!moves.length && !canFinding) return null

  return (
    <section className='flex flex-col gap-3 rounded-md border p-4 print:hidden' data-spill-actions>
      {moves.length ? (
        <>
          <label className={label}>
            Note (what was done)
            <textarea name='spill_note' value={note} onChange={event => setNote(event.target.value)} className={field} rows={2} maxLength={2000} />
          </label>
          <div className='flex flex-wrap gap-2'>
            {moves.map(move => (
              <Button key={move} type='button' disabled={pending} data-spill-move={move} onClick={() => submit(() => moveSpill(spillId, move, note).then(result => (result.error ? result : (setNote(''), result))))}>
                {SPILL_MOVE_LABELS[move]}
              </Button>
            ))}
          </div>
        </>
      ) : null}
      {canFinding ? (
        <div className='flex flex-wrap items-end gap-2 border-t pt-3'>
          <label className={label}>
            Record a finding
            <select name='spill_finding_severity' value={severity} onChange={event => setSeverity(event.target.value)} className={field}>
              <Options items={SEVERITY_LABELS} />
            </select>
          </label>
          <Button type='button' variant='outline' disabled={pending} data-spill-finding onClick={() => submit(() => spillFinding(spillId, severity), id => '/sanitation/findings/' + id)}>
            Record finding
          </Button>
        </div>
      ) : null}
    </section>
  )
}

// ---------------------------------------------------------------------------
// Concern reports
// ---------------------------------------------------------------------------

export const ConcernForm = ({ initial, locations, areas, doneHref }: { initial: ConcernValues; locations: Choice[]; areas: Located[]; doneHref?: string }) => {
  const { pending, submit } = useSubmit()
  const [values, setValues] = useState(initial)

  return (
    <form
      className='flex max-w-3xl flex-col gap-4'
      data-concern-form
      onSubmit={event => {
        event.preventDefault()
        submit(() => reportConcern(values), id => (doneHref ? doneHref + (id || '') : '/sanitation/concerns/' + id))
      }}
    >
      <div className='grid gap-4 md:grid-cols-2'>
        <Place values={values} locations={locations} areas={areas} onChange={next => setValues(current => ({ ...current, ...next }))} />
        <label className={label}>
          Kind of concern
          <select name='concern_type' value={values.concern_type} onChange={event => setValues(current => ({ ...current, concern_type: event.target.value }))} className={field}>
            <Options items={CONCERN_TYPES} />
          </select>
        </label>
      </div>
      <label className={label}>
        What did you see?
        <textarea
          name='description'
          value={values.description}
          onChange={event => setValues(current => ({ ...current, description: event.target.value }))}
          className={field}
          rows={4}
          maxLength={4000}
          required
        />
      </label>
      <PhotoPicker url={PHOTO_URL} name='concern_photo' label='Photos' photos={values.photos} onChange={photos => setValues(current => ({ ...current, photos }))} />
      <div>
        <Button type='submit' disabled={pending} data-save-concern>
          {pending ? 'Sending…' : 'Report concern'}
        </Button>
      </div>
    </form>
  )
}

export const ConcernActions = ({ concernId, moves }: { concernId: string; moves: ('review' | 'resolve' | 'dismiss' | 'convert')[] }) => {
  const { pending, submit } = useSubmit()
  const [note, setNote] = useState('')
  const [severity, setSeverity] = useState('minor')

  if (!moves.length) return null
  const LABELS = { review: 'Mark in review', resolve: 'Resolve', dismiss: 'Dismiss', convert: 'Record as finding' }

  return (
    <section className='flex flex-col gap-3 rounded-md border p-4 print:hidden' data-concern-actions>
      <label className={label}>
        Note (how it was resolved, why it is dismissed, or the finding&apos;s title)
        <textarea name='concern_note' value={note} onChange={event => setNote(event.target.value)} className={field} rows={2} maxLength={2000} />
      </label>
      {moves.includes('convert') ? (
        <label className={label + ' max-w-xs'}>
          Finding severity
          <select name='concern_severity' value={severity} onChange={event => setSeverity(event.target.value)} className={field}>
            <Options items={SEVERITY_LABELS} />
          </select>
        </label>
      ) : null}
      <div className='flex flex-wrap gap-2'>
        {moves.map(move => (
          <Button
            key={move}
            type='button'
            variant={move === 'dismiss' ? 'outline' : 'default'}
            disabled={pending}
            data-concern-move={move}
            onClick={() => {
              if ((move === 'resolve' || move === 'dismiss') && !note.trim()) return void toast('error', move === 'resolve' ? 'Say how it was resolved.' : 'Say why it is dismissed.')
              submit(() => moveConcern(concernId, move, note, severity), id => (move === 'convert' && id ? '/sanitation/findings/' + id : null))
            }}
          >
            {LABELS[move]}
          </Button>
        ))}
      </div>
    </section>
  )
}

// ---------------------------------------------------------------------------
// Pest devices and checks
// ---------------------------------------------------------------------------

export const PestDeviceForm = ({
  id,
  initial,
  locations,
  zones,
  areas
}: {
  id: string | null
  initial: PestDeviceValues
  locations: Choice[]
  zones: Located[]
  areas: Located[]
}) => {
  const { pending, submit } = useSubmit()
  const [values, setValues] = useState({ ...initial, next_check_at: localInput(initial.next_check_at) })
  const set = (key: keyof PestDeviceValues) => (event: { target: { value: string } }) => setValues(current => ({ ...current, [key]: event.target.value }))

  return (
    <form
      className='flex max-w-3xl flex-col gap-4'
      data-pest-device-form
      onSubmit={event => {
        event.preventDefault()
        submit(() => savePestDevice(id, { ...values, next_check_at: toIso(values.next_check_at) }), saved => '/sanitation/pests/' + (id || saved))
      }}
    >
      <div className='grid gap-4 md:grid-cols-2'>
        {id ? null : <Place values={values} locations={locations} areas={areas} onChange={next => setValues(current => ({ ...current, ...next, zone_id: '' }))} />}
        {id ? (
          <label className={label}>
            Area
            <select name='area_id' value={values.area_id} onChange={set('area_id')} className={field}>
              <Options items={areas.filter(area => area.location_id === values.location_id)} blank='Not a listed area' />
            </select>
          </label>
        ) : null}
        <label className={label}>
          Zone
          <select name='zone_id' value={values.zone_id} onChange={set('zone_id')} className={field}>
            <Options items={zones.filter(zone => zone.location_id === values.location_id)} blank='The area’s zone' />
          </select>
        </label>
        <label className={label}>
          Device number
          <input name='device_number' value={values.device_number} onChange={set('device_number')} className={field} maxLength={40} placeholder='Blank for the next PD- number' />
        </label>
        <label className={label}>
          Type
          <select name='device_type' value={values.device_type} onChange={set('device_type')} className={field}>
            <Options items={DEVICE_TYPES} />
          </select>
        </label>
        <label className={label}>
          Target pest
          <select name='target_pest' value={values.target_pest} onChange={set('target_pest')} className={field}>
            <Options items={TARGET_PESTS} />
          </select>
        </label>
        <label className={label}>
          Placement
          <input name='placement' value={values.placement} onChange={set('placement')} className={field} maxLength={300} placeholder='For example "North wall by dock 3"' />
        </label>
        <label className={label}>
          Pest control vendor
          <input name='vendor' value={values.vendor} onChange={set('vendor')} className={field} maxLength={200} />
        </label>
        <label className={label}>
          Checked
          <select name='service_frequency' value={values.service_frequency} onChange={set('service_frequency')} className={field}>
            <Options items={PEST_FREQUENCIES} />
          </select>
        </label>
        <label className={label}>
          Next check
          <input name='next_check_at' type='datetime-local' value={values.next_check_at} onChange={set('next_check_at')} className={field} />
        </label>
        {id ? (
          <label className={label}>
            Status
            <select name='status' value={values.status} onChange={set('status')} className={field}>
              <option value='active'>Active</option>
              <option value='inactive'>Inactive</option>
            </select>
          </label>
        ) : null}
      </div>
      <label className={label}>
        Notes
        <textarea name='notes' value={values.notes} onChange={set('notes')} className={field} rows={2} maxLength={2000} />
      </label>
      <div>
        <Button type='submit' disabled={pending} data-save-pest-device>
          {pending ? 'Saving…' : id ? 'Save device' : 'Add device'}
        </Button>
      </div>
    </form>
  )
}

export const PestCheckForm = ({
  initial,
  locations,
  areas,
  deviceLabel,
  doneHref
}: {
  initial: PestCheckValues
  locations: Choice[]
  areas: Located[]
  deviceLabel: string | null
  doneHref?: string
}) => {
  const { pending, submit } = useSubmit()
  const [values, setValues] = useState(initial)
  const set = (key: keyof PestCheckValues) => (event: { target: { value: string } }) => setValues(current => ({ ...current, [key]: event.target.value }))
  const flag = (key: 'droppings' | 'nesting' | 'product_exposure') => (value: boolean) => setValues(current => ({ ...current, [key]: value }))
  const quiet = values.activity_level === 'none'
  const severity = pestSeverity({ activity: values.activity_level, nesting: values.nesting, productExposure: values.product_exposure })

  return (
    <form
      className='flex max-w-3xl flex-col gap-4'
      data-pest-check-form
      onSubmit={event => {
        event.preventDefault()
        submit(() => recordPestCheck({ ...values, observed_at: toIso(values.observed_at) }), () => doneHref || (values.device_id ? '/sanitation/pests/' + values.device_id : '/sanitation/pests?tab=activity'))
      }}
    >
      <div className='grid gap-4 md:grid-cols-2'>
        {deviceLabel ? (
          <p className='text-sm md:col-span-2'>
            Device: <span className='font-medium'>{deviceLabel}</span>
          </p>
        ) : (
          <Place values={values} locations={locations} areas={areas} onChange={next => setValues(current => ({ ...current, ...next }))} />
        )}
        <label className={label}>
          Activity seen
          <select
            name='activity_level'
            value={values.activity_level}
            onChange={event =>
              setValues(current => ({
                ...current,
                activity_level: event.target.value,
                ...(event.target.value === 'none' ? { pest_category: '', number_observed: '', nesting: false, product_exposure: false, droppings: false } : {})
              }))
            }
            className={field}
          >
            <Options items={deviceLabel ? ACTIVITY_LEVELS : Object.fromEntries(Object.entries(ACTIVITY_LEVELS).filter(([key]) => key !== 'none'))} />
          </select>
        </label>
        <label className={label}>
          When
          <input name='observed_at' type='datetime-local' value={values.observed_at} onChange={set('observed_at')} className={field} />
        </label>
        {quiet ? null : (
          <>
            <label className={label}>
              Kind of pest
              <select name='pest_category' value={values.pest_category} onChange={set('pest_category')} className={field}>
                <Options items={TARGET_PESTS} blank='Choose' />
              </select>
            </label>
            <label className={label}>
              Species
              <input name='species' value={values.species} onChange={set('species')} className={field} maxLength={120} />
            </label>
            <label className={label}>
              Number seen
              <input name='number_observed' inputMode='numeric' value={values.number_observed} onChange={set('number_observed')} className={field} />
            </label>
            <label className={label}>
              Entry point
              <input name='entry_point' value={values.entry_point} onChange={set('entry_point')} className={field} maxLength={300} />
            </label>
          </>
        )}
      </div>
      {quiet ? null : (
        <>
          <div className='flex flex-wrap gap-4'>
            <Check name='droppings' checked={values.droppings} onChange={flag('droppings')}>
              Droppings
            </Check>
            <Check name='nesting' checked={values.nesting} onChange={flag('nesting')}>
              Nesting
            </Check>
            <Check name='product_exposure' checked={values.product_exposure} onChange={flag('product_exposure')}>
              Product exposed to pests
            </Check>
          </div>
          <label className={label}>
            Evidence
            <textarea name='evidence' value={values.evidence} onChange={set('evidence')} className={field} rows={2} maxLength={4000} />
          </label>
        </>
      )}
      <label className={label}>
        Service done
        <textarea name='service_performed' value={values.service_performed} onChange={set('service_performed')} className={field} rows={2} maxLength={2000} placeholder='For example "Bait replaced, board changed"' />
      </label>
      <PhotoPicker url={PHOTO_URL} name='pest_photo' label='Photos' photos={values.photos} onChange={photos => setValues(current => ({ ...current, photos }))} />
      {severity ? (
        <p className='text-sm' data-pest-severity={severity}>
          Saving opens a {SEVERITY_LABELS[severity].toLowerCase()} finding{severity === 'minor' ? '' : ' and a corrective action'}.
        </p>
      ) : null}
      <div>
        <Button type='submit' disabled={pending} data-save-pest-check>
          {pending ? 'Saving…' : 'Record check'}
        </Button>
      </div>
    </form>
  )
}

export const PestDeviceButtons = ({ deviceId, canCheck, canManage, hasQr }: { deviceId: string; canCheck: boolean; canManage: boolean; hasQr: boolean }) => {
  const router = useRouter()
  const { pending, submit } = useSubmit()

  return (
    <div className='flex flex-wrap gap-2 print:hidden'>
      {canCheck ? (
        <Button onClick={() => router.push(`/sanitation/pests/${deviceId}/check`)} data-pest-check>
          Record a check
        </Button>
      ) : null}
      {canManage ? (
        <>
          <Button variant='outline' onClick={() => router.push(`/sanitation/pests/${deviceId}/edit`)}>
            Edit
          </Button>
          <Button variant='outline' disabled={pending} data-new-qr onClick={() => submit(() => createSanitationQr('pest_device', deviceId))}>
            {hasQr ? 'Another QR code' : 'Make a QR code'}
          </Button>
          <Button
            variant='destructive'
            disabled={pending}
            data-archive-pest-device
            onClick={() => window.confirm('Remove this device? Its checks stay on record.') && submit(() => archivePestDevice(deviceId), () => '/sanitation/pests')}
          >
            Remove device
          </Button>
        </>
      ) : null}
    </div>
  )
}

export const AreaQrButton = ({ areaId, hasQr }: { areaId: string; hasQr: boolean }) => {
  const { pending, submit } = useSubmit()

  return (
    <Button variant='outline' disabled={pending} data-new-qr onClick={() => submit(() => createSanitationQr('sanitation_area', areaId))}>
      {hasQr ? 'Another QR code' : 'Make a QR code'}
    </Button>
  )
}

// ---------------------------------------------------------------------------
// Environmental samples
// ---------------------------------------------------------------------------

export const SampleForm = ({ initial, locations, zones, areas }: { initial: SampleValues; locations: Choice[]; zones: Located[]; areas: Located[] }) => {
  const { pending, submit } = useSubmit()
  const [values, setValues] = useState(initial)
  const set = (key: keyof SampleValues) => (event: { target: { value: string } }) => setValues(current => ({ ...current, [key]: event.target.value }))

  return (
    <form
      className='flex max-w-3xl flex-col gap-4'
      data-sample-form
      onSubmit={event => {
        event.preventDefault()
        submit(() => collectSample({ ...values, collected_at: toIso(values.collected_at) }), id => '/sanitation/samples/' + id)
      }}
    >
      <div className='grid gap-4 md:grid-cols-2'>
        <Place values={values} locations={locations} areas={areas} onChange={next => setValues(current => ({ ...current, ...next, zone_id: '' }))} />
        <label className={label}>
          Zone
          <select name='zone_id' value={values.zone_id} onChange={set('zone_id')} className={field}>
            <Options items={zones.filter(zone => zone.location_id === values.location_id)} blank='The area’s zone' />
          </select>
        </label>
        <label className={label}>
          Sample point
          <input name='sample_point' value={values.sample_point} onChange={set('sample_point')} className={field} maxLength={300} required placeholder='For example "Conveyor belt, packing line 2"' />
        </label>
        <label className={label}>
          Type
          <select name='sample_type' value={values.sample_type} onChange={set('sample_type')} className={field}>
            <Options items={SAMPLE_TYPES} />
          </select>
        </label>
        <label className={label}>
          Test
          <input name='test_name' value={values.test_name} onChange={set('test_name')} className={field} maxLength={200} placeholder='For example "Listeria spp."' />
        </label>
        <label className={label}>
          Laboratory
          <input name='laboratory' value={values.laboratory} onChange={set('laboratory')} className={field} maxLength={200} />
        </label>
        <label className={label}>
          Lot or batch
          <input name='lot_batch' value={values.lot_batch} onChange={set('lot_batch')} className={field} maxLength={120} />
        </label>
        <label className={label}>
          Collected
          <input name='collected_at' type='datetime-local' value={values.collected_at} onChange={set('collected_at')} className={field} />
        </label>
      </div>
      <label className={label}>
        Notes
        <textarea name='notes' value={values.notes} onChange={set('notes')} className={field} rows={2} maxLength={2000} />
      </label>
      <div>
        <Button type='submit' disabled={pending} data-save-sample>
          {pending ? 'Saving…' : 'Record sample'}
        </Button>
      </div>
    </form>
  )
}

export const SampleResultForm = ({ sampleId, defaultSeverity }: { sampleId: string; defaultSeverity: string }) => {
  const { pending, submit } = useSubmit()
  const [values, setValues] = useState({ result: '', result_units: '', detection_limit: '', notes: '', severity: defaultSeverity, photos: [] as string[] })

  const set = (key: 'result' | 'result_units' | 'detection_limit' | 'notes' | 'severity') => (event: { target: { value: string } }) =>
    setValues(current => ({ ...current, [key]: event.target.value }))

  const send = (outcome: 'passed' | 'failed' | 'cancelled') => {
    if (outcome !== 'cancelled' && !values.result.trim()) return void toast('error', 'Enter the result.')
    if (outcome === 'cancelled' && !values.notes.trim()) return void toast('error', 'Say why the sample is cancelled.')
    submit(() => recordSampleResult(sampleId, { ...values, outcome }))
  }

  return (
    <section className='flex flex-col gap-3 rounded-md border p-4 print:hidden' data-sample-result>
      <div className='grid gap-4 md:grid-cols-3'>
        <label className={label}>
          Result
          <input name='result' value={values.result} onChange={set('result')} className={field} maxLength={200} placeholder='For example "Negative" or "850"' />
        </label>
        <label className={label}>
          Units
          <input name='result_units' value={values.result_units} onChange={set('result_units')} className={field} maxLength={64} placeholder='RLU, CFU/swab…' />
        </label>
        <label className={label}>
          Detection limit
          <input name='detection_limit' value={values.detection_limit} onChange={set('detection_limit')} className={field} maxLength={64} />
        </label>
        <label className={label}>
          Finding severity if it failed
          <select name='severity' value={values.severity} onChange={set('severity')} className={field}>
            <Options items={SEVERITY_LABELS} />
          </select>
        </label>
      </div>
      <label className={label}>
        Notes
        <textarea name='result_notes' value={values.notes} onChange={set('notes')} className={field} rows={2} maxLength={2000} />
      </label>
      <PhotoPicker url={PHOTO_URL} name='result_photo' label='Lab report or photos' photos={values.photos} onChange={photos => setValues(current => ({ ...current, photos }))} />
      <div className='flex flex-wrap gap-2'>
        <Button type='button' disabled={pending} data-sample-outcome='passed' onClick={() => send('passed')}>
          Passed
        </Button>
        <Button type='button' variant='destructive' disabled={pending} data-sample-outcome='failed' onClick={() => send('failed')}>
          Failed
        </Button>
        <Button type='button' variant='outline' disabled={pending} data-sample-outcome='cancelled' onClick={() => send('cancelled')}>
          Cancel sample
        </Button>
      </div>
    </section>
  )
}
