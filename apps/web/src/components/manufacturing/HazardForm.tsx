'use client'

import { useState, useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { toast } from '@repo/ui/utils/toast'

import { saveHazard } from '@/app/(back)/manufacturing/actions'
import { field } from '@/components/manufacturing/MfgActionButtons'
import { RiskBadge } from '@/components/manufacturing/MfgBadges'
import {
  CONTROL_LEVEL_LABELS,
  CONTROL_LEVELS,
  HAZARD_CATEGORY_LABELS,
  hazardLiveResult,
  hazardProblems,
  LIFT_BAND_LABELS,
  LIFT_COUPLING_LABELS,
  LIFT_DURATION_LABELS,
  NOISE_BAND_LABELS,
  numberOrNull
} from '@/lib/forgeManufacturingRules'

export type HazardFormValues = {
  station: string
  asset_id: string
  category: string
  description: string
  severity: string
  likelihood: string
  residual_severity: string
  residual_likelihood: string
  controls: { level: string; text: string }[]
  noise_twa_dba: string
  lift_load_lb: string
  lift_h_in: string
  lift_v_in: string
  lift_d_in: string
  lift_a_deg: string
  lift_per_min: string
  lift_duration: string
  lift_coupling: string
  reviewed_on: string
}

const SCALE = ['1', '2', '3', '4', '5']
const SEVERITY_HINT = ['', 'First aid', 'Medical treatment', 'Lost time', 'Permanent injury', 'Fatality']
const LIKELIHOOD_HINT = ['', 'Rare', 'Unlikely', 'Possible', 'Likely', 'Almost certain']

/**
 * Port slice 25: add or review a line hazard. Shows as you type the risk band before and after controls, a warning when
 * a high or critical risk relies only on administrative controls and PPE, the noise band and permitted hours for a noise
 * hazard (OSHA 1910.95), and the NIOSH recommended weight limit and lifting index for a lifting hazard.
 */
const HazardForm = ({
  lineId,
  hazardId,
  initial,
  machines,
  today
}: {
  lineId: string
  hazardId?: string
  initial: HazardFormValues
  machines: { asset_id: string; label: string; station: string | null }[]
  today: string
}) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [values, setValues] = useState(initial)
  const set = (key: keyof HazardFormValues) => (event: { target: { value: string } }) => setValues(current => ({ ...current, [key]: event.target.value }))
  const live = hazardLiveResult(values)
  const controls = values.controls.filter(item => item.text.trim() || item.level)

  const problems = hazardProblems({
    category: values.category,
    description: values.description,
    severity: numberOrNull(values.severity),
    likelihood: numberOrNull(values.likelihood),
    residual_severity: numberOrNull(values.residual_severity),
    residual_likelihood: numberOrNull(values.residual_likelihood),
    controls,
    noise_twa_dba: numberOrNull(values.noise_twa_dba),
    lift_load_lb: numberOrNull(values.lift_load_lb),
    lift_h_in: numberOrNull(values.lift_h_in),
    lift_v_in: numberOrNull(values.lift_v_in),
    lift_d_in: numberOrNull(values.lift_d_in),
    lift_per_min: numberOrNull(values.lift_per_min)
  })

  const input = (key: keyof HazardFormValues, label: string, props: Record<string, unknown> = {}) => (
    <label className='flex flex-col gap-1 text-sm font-medium'>
      {label}
      <input name={key} value={values[key] as string} onChange={set(key)} className={field} {...props} />
    </label>
  )

  const scale = (key: keyof HazardFormValues, label: string, hints: string[], allowNone: boolean) => (
    <label className='flex flex-col gap-1 text-sm font-medium'>
      {label}
      <select name={key} value={values[key] as string} onChange={set(key)} className={field}>
        <option value=''>{allowNone ? 'Not rated' : 'Choose'}</option>
        {SCALE.map(value => (
          <option key={value} value={value}>
            {value} {hints[Number(value)]}
          </option>
        ))}
      </select>
    </label>
  )

  return (
    <form
      className='flex max-w-4xl flex-col gap-4'
      data-hazard-form={hazardId ? 'edit' : 'new'}
      onSubmit={event => {
        event.preventDefault()
        if (problems.length) return void toast('error', problems[0])
        startTransition(async () => {
          const result = await saveHazard(hazardId || null, { ...values, controls, line_id: lineId })

          if (result.error) return void toast('error', result.error)
          toast('success', result.message || 'Saved.')
          router.push('/manufacturing/lines/' + lineId + '#hazard-' + (result.id || hazardId))
          router.refresh()
        })
      }}
    >
      <div className='grid gap-4 md:grid-cols-3'>
        <label className='flex flex-col gap-1 text-sm font-medium'>
          Kind of hazard
          <select name='category' value={values.category} onChange={set('category')} className={field}>
            <option value=''>Choose</option>
            {Object.entries(HAZARD_CATEGORY_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label className='flex flex-col gap-1 text-sm font-medium'>
          Machine
          <select
            name='asset_id'
            value={values.asset_id}
            onChange={event => {
              const machine = machines.find(item => item.asset_id === event.target.value)

              setValues(current => ({ ...current, asset_id: event.target.value, station: current.station || machine?.station || '' }))
            }}
            className={field}
          >
            <option value=''>Not one machine</option>
            {machines.map(machine => (
              <option key={machine.asset_id} value={machine.asset_id}>
                {machine.label}
              </option>
            ))}
          </select>
        </label>
        {input('station', 'Station', { maxLength: 120 })}
      </div>
      <label className='flex flex-col gap-1 text-sm font-medium'>
        What is the hazard
        <textarea name='description' rows={3} value={values.description} maxLength={2000} onChange={set('description')} className={field} />
      </label>

      <fieldset className='flex flex-col gap-3 rounded-md border p-4'>
        <legend className='px-1 text-sm font-semibold'>Risk before controls</legend>
        <div className='grid gap-4 md:grid-cols-3'>
          {scale('severity', 'Severity', SEVERITY_HINT, false)}
          {scale('likelihood', 'Likelihood', LIKELIHOOD_HINT, false)}
          <div className='flex items-end pb-2' data-hazard-band={live.band || ''}>
            {live.band ? <RiskBadge band={live.band} label={`Risk ${Number(values.severity) * Number(values.likelihood)}`} /> : <span className='text-textSecondary text-sm'>Rate both to see the risk.</span>}
          </div>
        </div>
      </fieldset>

      {values.category === 'noise' ? (
        <fieldset className='flex flex-col gap-3 rounded-md border p-4' data-noise-fields>
          <legend className='px-1 text-sm font-semibold'>Noise exposure (OSHA 1910.95)</legend>
          <div className='grid gap-4 md:grid-cols-3'>{input('noise_twa_dba', '8-hour TWA (dBA)', { inputMode: 'decimal' })}</div>
          {live.noise ? (
            <p className={'text-sm ' + (live.noise.band === 'below_action' ? 'text-success' : live.noise.band === 'over_pel' ? 'text-error' : 'text-warning')} data-noise-band={live.noise.band} data-noise-hours={live.noise.permittedHours}>
              {NOISE_BAND_LABELS[live.noise.band]}. Permitted exposure at this level: {live.noise.permittedHours} hours a day.
            </p>
          ) : null}
        </fieldset>
      ) : null}

      {values.category === 'ergonomic_lifting' ? (
        <fieldset className='flex flex-col gap-3 rounded-md border p-4' data-lift-fields>
          <legend className='px-1 text-sm font-semibold'>Manual lift (revised NIOSH lifting equation)</legend>
          <p className='text-textSecondary text-xs'>Measure at the origin of the lift. Horizontal: hands to the midpoint between the ankles. Vertical: hands above the floor. Travel: how far the load moves up or down.</p>
          <div className='grid gap-4 md:grid-cols-4'>
            {input('lift_load_lb', 'Load (lb)', { inputMode: 'decimal' })}
            {input('lift_h_in', 'Horizontal distance (in)', { inputMode: 'decimal' })}
            {input('lift_v_in', 'Vertical height (in)', { inputMode: 'decimal' })}
            {input('lift_d_in', 'Travel distance (in)', { inputMode: 'decimal' })}
            {input('lift_a_deg', 'Twist (degrees)', { inputMode: 'decimal' })}
            {input('lift_per_min', 'Lifts per minute', { inputMode: 'decimal' })}
            <label className='flex flex-col gap-1 text-sm font-medium'>
              Work time
              <select name='lift_duration' value={values.lift_duration} onChange={set('lift_duration')} className={field}>
                {Object.entries(LIFT_DURATION_LABELS).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <label className='flex flex-col gap-1 text-sm font-medium'>
              Grip
              <select name='lift_coupling' value={values.lift_coupling} onChange={set('lift_coupling')} className={field}>
                {Object.entries(LIFT_COUPLING_LABELS).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {live.lift ? (
            <div className='flex flex-col gap-1 rounded-md border p-3 text-sm' data-lift-result data-lift-rwl={live.lift.rwl} data-lift-index={live.lift.index} data-lift-band={live.lift.band}>
              <p>
                Recommended weight limit <strong>{live.lift.rwl} lb</strong>; lifting index <strong>{live.lift.index}</strong>.
              </p>
              <p className={live.lift.band === 'acceptable' ? 'text-success' : live.lift.band === 'high' ? 'text-error' : 'text-warning'}>{LIFT_BAND_LABELS[live.lift.band]}</p>
              <p className='text-textSecondary text-xs'>
                Multipliers: horizontal {live.lift.hm.toFixed(2)}, vertical {live.lift.vm.toFixed(2)}, distance {live.lift.dm.toFixed(2)}, twist {live.lift.am.toFixed(2)}, frequency {live.lift.fm.toFixed(2)}, grip {live.lift.cm.toFixed(2)}.
              </p>
            </div>
          ) : (
            <p className='text-textSecondary text-sm'>Give the load, the three distances and the lifts per minute to see the lifting index.</p>
          )}
        </fieldset>
      ) : null}

      <fieldset className='flex flex-col gap-3 rounded-md border p-4' data-hazard-controls={controls.length}>
        <legend className='px-1 text-sm font-semibold'>Controls (strongest first: elimination, substitution, engineering, administrative, PPE)</legend>
        {values.controls.map((control, index) => (
          <div key={index} className='flex flex-wrap items-end gap-2' data-control-row={index}>
            <label className='flex flex-col gap-1 text-xs font-medium'>
              Level
              <select
                name={`control_${index}_level`}
                value={control.level}
                onChange={event => setValues(current => ({ ...current, controls: current.controls.map((item, at) => (at === index ? { ...item, level: event.target.value } : item)) }))}
                className={field}
              >
                <option value=''>Choose</option>
                {CONTROL_LEVELS.map(level => (
                  <option key={level} value={level}>
                    {CONTROL_LEVEL_LABELS[level]}
                  </option>
                ))}
              </select>
            </label>
            <label className='flex min-w-64 flex-1 flex-col gap-1 text-xs font-medium'>
              What it is
              <input
                name={`control_${index}_text`}
                value={control.text}
                maxLength={500}
                onChange={event => setValues(current => ({ ...current, controls: current.controls.map((item, at) => (at === index ? { ...item, text: event.target.value } : item)) }))}
                className={field}
              />
            </label>
            <Button type='button' size='sm' variant='outline' onClick={() => setValues(current => ({ ...current, controls: current.controls.filter((_, at) => at !== index) }))}>
              Remove
            </Button>
          </div>
        ))}
        <div>
          <Button type='button' size='sm' variant='outline' data-add-control onClick={() => setValues(current => ({ ...current, controls: [...current.controls, { level: '', text: '' }] }))}>
            Add a control
          </Button>
        </div>
        {live.weak ? (
          <p className='text-warning text-sm' data-weak-controls>
            A {live.band} risk relies only on administrative controls and PPE. Look for an engineering control, substitution or elimination.
          </p>
        ) : null}
      </fieldset>

      <fieldset className='flex flex-col gap-3 rounded-md border p-4'>
        <legend className='px-1 text-sm font-semibold'>Risk with the controls in place</legend>
        <div className='grid gap-4 md:grid-cols-3'>
          {scale('residual_severity', 'Residual severity', SEVERITY_HINT, true)}
          {scale('residual_likelihood', 'Residual likelihood', LIKELIHOOD_HINT, true)}
          <div className='flex items-end pb-2' data-residual-band={live.residual || ''}>
            {live.residual ? <RiskBadge band={live.residual} label='Residual' /> : <span className='text-textSecondary text-sm'>Rate both once the controls are in place; the hazard is then controlled.</span>}
          </div>
        </div>
      </fieldset>

      <div className='grid gap-4 md:grid-cols-3'>{input('reviewed_on', 'Reviewed on', { type: 'date', max: today })}</div>

      {problems.length ? (
        <ul className='text-warning list-disc pl-5 text-sm' data-hazard-problems={problems.length}>
          {problems.map(problem => (
            <li key={problem}>{problem}</li>
          ))}
        </ul>
      ) : null}

      <div>
        <Button type='submit' disabled={pending} data-hazard-save>
          {pending ? 'Saving...' : hazardId ? 'Save review' : 'Add hazard'}
        </Button>
      </div>
    </form>
  )
}

export default HazardForm
