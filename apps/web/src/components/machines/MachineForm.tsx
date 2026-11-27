'use client'

import { useState, useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { toast } from '@repo/ui/utils/toast'

import { createMachine, updateMachine } from '@/app/(back)/machines/actions'
import type { MachineValues } from '@/app/(back)/machines/actions'
import { ENERGY_SOURCES, intervalDays, MACHINE_GROUP_LABELS, MACHINE_HAZARDS, MACHINE_TYPES, machineGroup, machineProblems } from '@/lib/forgeMachineRules'

const field = 'bg-background w-full rounded-md border px-3 py-2 text-sm'

type Option = { id: string; name: string }

export type MachineFormValues = Required<Omit<MachineValues, 'energy_sources' | 'hazards'>> & { energy_sources: string[]; hazards: string[] }

/**
 * Port slice 21: add a machine (new equipment, or a profile on existing equipment) or edit one. `mode` 'new' and
 * 'edit' show the equipment fields; 'existing' asks which equipment record to set up instead. The energy sources drive
 * the LOTO requirement; the hazards are what the safeguards and the risk assessment must cover.
 */
const MachineForm = ({
  mode,
  machineId,
  initial,
  locations,
  assets = [],
  companyDays,
  today
}: {
  mode: 'new' | 'existing' | 'edit'
  machineId?: string
  initial: MachineFormValues
  locations: Option[]
  assets?: Option[]
  companyDays: number
  today: string
}) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [values, setValues] = useState<MachineFormValues>(initial)
  const [tried, setTried] = useState(false)
  const set = (key: keyof MachineFormValues) => (event: { target: { value: string } }) => setValues(current => ({ ...current, [key]: event.target.value }))
  const group = values.machine_type ? machineGroup(values.machine_type) : null
  const problems = machineProblems(values, { newAsset: mode !== 'existing' })
  const interval = values.machine_type ? intervalDays(values.machine_type, Number(values.inspection_interval_days) || null, companyDays) : null

  const toggle = (key: 'energy_sources' | 'hazards', value: string, on: boolean) =>
    setValues(current => ({ ...current, [key]: on ? [...current[key], value] : current[key].filter(item => item !== value) }))

  const input = (key: keyof MachineFormValues, label: string, props: Record<string, unknown> = {}) => (
    <label className='flex flex-col gap-1 text-sm font-medium'>
      {label}
      <input name={key} value={(values[key] as string) || ''} onChange={set(key)} className={field} {...props} />
    </label>
  )

  const checks = (key: 'energy_sources' | 'hazards', options: Record<string, string>) => (
    <div className='flex flex-wrap gap-x-4 gap-y-1'>
      {Object.entries(options).map(([value, label]) => (
        <label key={value} className='flex items-center gap-1 text-sm'>
          <input type='checkbox' name={key} value={value} checked={values[key].includes(value)} onChange={event => toggle(key, value, event.target.checked)} />
          {label}
        </label>
      ))}
    </div>
  )

  return (
    <form
      className='flex max-w-3xl flex-col gap-4'
      data-machine-form={mode}
      onSubmit={event => {
        event.preventDefault()
        setTried(true)
        if (problems.length) return void toast('error', problems[0])
        startTransition(async () => {
          const result = mode === 'edit' ? await updateMachine(machineId as string, values) : await createMachine(mode === 'existing' ? values : { ...values, asset_id: '' })

          if (result.error) return void toast('error', result.error)
          toast('success', result.message || 'Saved.')
          router.push('/machines/' + result.id)
        })
      }}
    >
      <fieldset disabled={pending} className='flex flex-col gap-4'>
        {mode === 'existing' ? (
          <label className='flex flex-col gap-1 text-sm font-medium'>
            Equipment
            <select name='asset_id' required value={values.asset_id} onChange={set('asset_id')} className={field}>
              <option value=''>Pick the equipment record</option>
              {assets.map(item => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
            {!assets.length ? <span className='text-textSecondary text-xs font-normal'>All your equipment is already set up, retired, or outside your locations.</span> : null}
          </label>
        ) : (
          <>
            <div className='grid gap-4 md:grid-cols-2'>
              {input('name', 'Name or machine number', { required: true, maxLength: 200 })}
              <label className='flex flex-col gap-1 text-sm font-medium'>
                Location
                <select name='location_id' required value={values.location_id} onChange={set('location_id')} className={field}>
                  <option value=''>Pick one</option>
                  {locations.map(item => (
                    <option key={item.id} value={item.id}>
                      {item.name}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <div className='grid gap-4 md:grid-cols-4'>
              {input('manufacturer', 'Manufacturer', { maxLength: 200 })}
              {input('model', 'Model', { maxLength: 200 })}
              {input('serial_number', 'Serial number', { maxLength: 200 })}
              {input('in_service_date', 'In service since', { type: 'date', max: today })}
            </div>
          </>
        )}

        <div className='grid gap-4 md:grid-cols-3'>
          <label className='flex flex-col gap-1 text-sm font-medium md:col-span-2'>
            Type of machine
            <select name='machine_type' required value={values.machine_type} onChange={set('machine_type')} className={field}>
              <option value=''>Pick one</option>
              {Object.entries(MACHINE_TYPES).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
            {group ? (
              <span className='text-textSecondary text-xs font-normal' data-machine-group>
                Checklist group: {MACHINE_GROUP_LABELS[group]}
              </span>
            ) : null}
          </label>
          <label className='flex flex-col gap-1 text-sm font-medium'>
            Periodic inspection every (days)
            <input
              name='inspection_interval_days'
              type='number'
              min={1}
              max={365}
              step={1}
              placeholder={`Company: ${companyDays}`}
              value={values.inspection_interval_days}
              onChange={set('inspection_interval_days')}
              className={field}
            />
            {interval ? (
              <span className='text-textSecondary text-xs font-normal' data-machine-interval>
                Inspected every {interval} days{values.machine_type === 'mechanical_power_press' ? ' (a power press at least weekly, 1910.217(e))' : ''}.
              </span>
            ) : null}
          </label>
        </div>

        <div className='flex flex-col gap-1'>
          <span className='text-sm font-medium'>Hazardous energy</span>
          {checks('energy_sources', ENERGY_SOURCES)}
          <span className='text-textSecondary text-xs'>A machine with hazardous energy needs an approved LOTO procedure (1910.147(c)(4)).</span>
        </div>
        <div className='flex flex-col gap-1'>
          <span className='text-sm font-medium'>Mechanical hazards</span>
          {checks('hazards', MACHINE_HAZARDS)}
          <span className='text-textSecondary text-xs'>Each one needs a safeguard and must be covered by the guarding risk assessment (1910.212).</span>
        </div>

        <label className='flex flex-col gap-1 text-sm font-medium'>
          Operating instructions
          <textarea name='operating_instructions' rows={3} maxLength={4000} value={values.operating_instructions} onChange={set('operating_instructions')} className={field} />
        </label>
        <label className='flex flex-col gap-1 text-sm font-medium'>
          Notes
          <textarea name='notes' rows={3} maxLength={4000} value={values.notes} onChange={set('notes')} className={field} />
        </label>
        {tried && problems.length ? (
          <ul className='text-error list-disc pl-5 text-sm' data-machine-problems>
            {problems.map(problem => (
              <li key={problem}>{problem}</li>
            ))}
          </ul>
        ) : null}
        <div className='flex gap-2'>
          <Button type='submit'>{pending ? 'Saving...' : mode === 'edit' ? 'Save' : mode === 'existing' ? 'Set up as a machine' : 'Add machine'}</Button>
          <Button type='button' variant='outline' onClick={() => router.back()}>
            Cancel
          </Button>
        </div>
      </fieldset>
    </form>
  )
}

export default MachineForm
