'use client'

import { useState } from 'react'

import { Badge } from '@repo/ui/components/ui/badge'
import { Button } from '@repo/ui/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@repo/ui/components/ui/dialog'
import { toast } from '@repo/ui/utils/toast'

import { useRun } from './MachineActionButtons'
import type { SafeguardValues } from '@/app/(back)/machines/actions'
import { saveSafeguard, setSafeguardArchived } from '@/app/(back)/machines/actions'
import { DISTANCE_DEVICES, formatDate, MACHINE_HAZARDS, minSafetyDistance, PERFORMANCE_LEVELS, SAFEGUARD_TYPES, safeguardProblems, safetyDistanceProblem } from '@/lib/forgeMachineRules'

const field = 'bg-background w-full rounded-md border px-3 py-2 text-sm'

export type SafeguardRow = {
  id: string
  safeguard_type: string
  description: string
  hazard: string | null
  performance_level: string | null
  stopping_time_ms: number | null
  safety_distance_in: number | null
  verified_on: string | null
  notes: string | null
  sort_order: number
  archived_at: string | null
}

const str = (value: unknown) => (value === null || value === undefined ? '' : String(value))

const blank: Required<SafeguardValues> = { safeguard_type: '', description: '', hazard: '', performance_level: '', stopping_time_ms: '', safety_distance_in: '', verified_on: '', notes: '', sort_order: '' }

/**
 * Port slice 21: the safeguards on a machine. Managers add, edit and archive them (archived ones leave the inspections).
 * Presence-sensing devices and two-hand controls show the minimum safety distance, Ds = 63 in/s x stopping time
 * (1910.217(c)(3)(iii)(e)), and warn when the device is mounted closer.
 */
const SafeguardsCard = ({ machineId, safeguards, hazards, canManage, today }: { machineId: string; safeguards: SafeguardRow[]; hazards: string[]; canManage: boolean; today: string }) => {
  const [editing, setEditing] = useState<string | 'new' | null>(null)
  const [values, setValues] = useState<Required<SafeguardValues>>(blank)
  const { pending, run } = useRun(() => setEditing(null))
  const current = safeguards.filter(guard => !guard.archived_at)
  const archived = safeguards.filter(guard => guard.archived_at)
  const set = (key: keyof SafeguardValues) => (event: { target: { value: string } }) => setValues(before => ({ ...before, [key]: event.target.value }))
  const needed = minSafetyDistance(values.safeguard_type, values.stopping_time_ms)
  const tooClose = safetyDistanceProblem({ ...values, description: values.description || 'This device' })
  const uncovered = hazards.filter(hazard => !current.some(guard => guard.hazard === hazard))

  const start = (guard: SafeguardRow | null) => {
    setValues(
      guard
        ? {
            safeguard_type: guard.safeguard_type,
            description: guard.description,
            hazard: str(guard.hazard),
            performance_level: str(guard.performance_level),
            stopping_time_ms: str(guard.stopping_time_ms),
            safety_distance_in: str(guard.safety_distance_in),
            verified_on: str(guard.verified_on),
            notes: str(guard.notes),
            sort_order: str(guard.sort_order)
          }
        : blank
    )
    setEditing(guard ? guard.id : 'new')
  }

  const describe = (guard: SafeguardRow) => {
    const min = minSafetyDistance(guard.safeguard_type, guard.stopping_time_ms)

    return [
      guard.hazard ? MACHINE_HAZARDS[guard.hazard] || guard.hazard : null,
      guard.performance_level ? PERFORMANCE_LEVELS[guard.performance_level] : null,
      guard.stopping_time_ms !== null ? `stops in ${guard.stopping_time_ms} ms` : null,
      guard.safety_distance_in !== null ? `mounted ${guard.safety_distance_in} in` : null,
      min !== null ? `needs ${min} in` : null,
      guard.verified_on ? `verified ${formatDate(guard.verified_on)}` : null
    ]
      .filter(Boolean)
      .join(' · ')
  }

  const item = (guard: SafeguardRow) => {
    const problem = safetyDistanceProblem(guard)

    return (
      <li key={guard.id} className={'flex flex-wrap items-start justify-between gap-2 py-2' + (guard.archived_at ? ' opacity-60' : '')} data-safeguard-row={guard.description}>
        <span className='text-sm'>
          <span className='font-medium'>{guard.description}</span> <span className='text-textSecondary'>{SAFEGUARD_TYPES[guard.safeguard_type] || guard.safeguard_type}</span>
          <span className='text-textSecondary block text-xs'>{describe(guard)}</span>
          {problem && !guard.archived_at ? (
            <span className='text-error block text-xs font-semibold' data-safeguard-distance-warning>
              {problem}
            </span>
          ) : null}
        </span>
        {canManage ? (
          <span className='flex gap-2'>
            {!guard.archived_at ? (
              <Button type='button' size='sm' variant='outline' disabled={pending} data-safeguard-edit onClick={() => start(guard)}>
                Edit
              </Button>
            ) : null}
            <Button type='button' size='sm' variant='outline' disabled={pending} data-safeguard-archive onClick={() => run(() => setSafeguardArchived(guard.id, !guard.archived_at))}>
              {guard.archived_at ? 'Restore' : 'Archive'}
            </Button>
          </span>
        ) : null}
      </li>
    )
  }

  return (
    <div className='flex flex-col gap-3' data-safeguards>
      {current.length ? <ul className='flex flex-col divide-y'>{current.map(item)}</ul> : <p className='text-textSecondary text-sm'>No safeguards listed yet.</p>}
      {uncovered.length ? (
        <p className='text-warning text-xs' data-uncovered-hazards>
          No safeguard is listed for: {uncovered.map(hazard => MACHINE_HAZARDS[hazard] || hazard).join(', ')}.
        </p>
      ) : null}
      {archived.length ? (
        <details className='text-sm'>
          <summary className='cursor-pointer font-medium'>Archived ({archived.length})</summary>
          <ul className='mt-2 flex flex-col divide-y'>{archived.map(item)}</ul>
        </details>
      ) : null}
      {canManage ? (
        <div>
          <Button type='button' size='sm' variant='outline' disabled={pending} data-add-safeguard onClick={() => start(null)}>
            Add safeguard
          </Button>
        </div>
      ) : null}

      <Dialog open={Boolean(editing)} onOpenChange={value => !value && !pending && setEditing(null)}>
        <DialogContent className='max-w-lg' data-safeguard-dialog>
          <DialogHeader>
            <DialogTitle>{editing === 'new' ? 'Add a safeguard' : 'Edit the safeguard'}</DialogTitle>
            <DialogDescription>Every safeguard is checked on each inspection. A failed safeguard takes the machine out of service.</DialogDescription>
          </DialogHeader>
          <form
            className='flex flex-col gap-3'
            data-safeguard-form
            onSubmit={event => {
              event.preventDefault()
              const problems = safeguardProblems(values, today)

              if (problems.length) return void toast('error', problems[0])
              run(() => saveSafeguard(machineId, editing === 'new' ? null : editing, values))
            }}
          >
            <div className='grid gap-3 md:grid-cols-2'>
              <label className='flex flex-col gap-1 text-sm font-medium'>
                Type
                <select name='safeguard_type' required value={values.safeguard_type} onChange={set('safeguard_type')} className={field}>
                  <option value=''>Pick one</option>
                  {Object.entries(SAFEGUARD_TYPES).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              <label className='flex flex-col gap-1 text-sm font-medium'>
                Hazard it protects against
                <select name='hazard' value={values.hazard} onChange={set('hazard')} className={field}>
                  <option value=''>Not recorded</option>
                  {Object.entries(MACHINE_HAZARDS).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <label className='flex flex-col gap-1 text-sm font-medium'>
              What it protects and where
              <input name='description' required maxLength={300} placeholder='For example "Point of operation, front of die"' value={values.description} onChange={set('description')} className={field} />
            </label>
            <div className='grid gap-3 md:grid-cols-3'>
              <label className='flex flex-col gap-1 text-sm font-medium'>
                Performance level
                <select name='performance_level' value={values.performance_level} onChange={set('performance_level')} className={field}>
                  <option value=''>Unknown</option>
                  {Object.entries(PERFORMANCE_LEVELS).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              <label className='flex flex-col gap-1 text-sm font-medium'>
                Stopping time (ms)
                <input name='stopping_time_ms' type='number' min={0.1} max={10000} step={0.1} value={values.stopping_time_ms} onChange={set('stopping_time_ms')} className={field} />
              </label>
              <label className='flex flex-col gap-1 text-sm font-medium'>
                Distance from hazard (in)
                <input name='safety_distance_in' type='number' min={0} max={500} step={0.1} value={values.safety_distance_in} onChange={set('safety_distance_in')} className={field} />
              </label>
            </div>
            {DISTANCE_DEVICES.includes(values.safeguard_type) ? (
              <p className={'text-xs ' + (tooClose ? 'text-error font-semibold' : 'text-textSecondary')} data-safety-distance-hint>
                {needed === null
                  ? 'Enter the machine’s measured stopping time to see the minimum safety distance (63 in/s x stopping time).'
                  : tooClose || `Minimum safety distance: ${needed} in (63 in/s x stopping time).`}
              </p>
            ) : null}
            <div className='grid gap-3 md:grid-cols-2'>
              <label className='flex flex-col gap-1 text-sm font-medium'>
                Last verified
                <input name='verified_on' type='date' max={today} value={values.verified_on} onChange={set('verified_on')} className={field} />
              </label>
              <label className='flex flex-col gap-1 text-sm font-medium'>
                Order
                <input name='sort_order' type='number' min={0} max={10000} step={1} value={values.sort_order} onChange={set('sort_order')} className={field} />
              </label>
            </div>
            <label className='flex flex-col gap-1 text-sm font-medium'>
              Notes
              <textarea name='notes' rows={2} maxLength={2000} value={values.notes} onChange={set('notes')} className={field} />
            </label>
            <DialogFooter>
              <Button type='button' variant='outline' disabled={pending} onClick={() => setEditing(null)}>
                Back
              </Button>
              <Button type='submit' disabled={pending} data-safeguard-save>
                {pending ? 'Saving...' : 'Save safeguard'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      {current.some(guard => safetyDistanceProblem(guard)) ? (
        <Badge size='sm' variant='destructive' className='self-start' data-safeguards-short>
          A device is mounted too close
        </Badge>
      ) : null}
    </div>
  )
}

export default SafeguardsCard
