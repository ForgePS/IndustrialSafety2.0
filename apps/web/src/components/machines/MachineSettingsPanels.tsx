'use client'

import { useState, useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { toast } from '@repo/ui/utils/toast'

import { addMachineChecklistItem, saveMachineSettings, setMachineChecklistItemArchived } from '@/app/(back)/machines/actions'
import type { ChecklistItemInput } from '@/app/(back)/machines/actions'
import type { InspectionItem, InspectionKind, MachineGroup, MachineSettings } from '@/lib/forgeMachineRules'
import { INSPECTION_KIND_LABELS, MACHINE_GROUP_LABELS, machineSettingsProblems } from '@/lib/forgeMachineRules'

const field = 'bg-background w-full rounded-md border px-3 py-2 text-sm'

type Result = { error?: string; message?: string }

const useRun = () => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()

  const run = (work: () => Promise<Result>, after?: () => void) =>
    startTransition(async () => {
      const result = await work()

      if (result.error) return void toast('error', result.error)
      toast('success', result.message || 'Saved.')
      after?.()
      router.refresh()
    })

  return { pending, run }
}

type NumberKey = 'periodic_inspection_days' | 'assessment_review_months' | 'expiry_notice_days'
type FlagKey = 'require_loto_procedure' | 'critical_defect_out_of_service' | 'medium_residual_needs_action'

const NUMBERS: { key: NumberKey; label: string; min: number; max: number; hint?: string }[] = [
  { key: 'periodic_inspection_days', label: 'Periodic inspection every (days)', min: 1, max: 365, hint: 'A machine may set a shorter interval. Mechanical power presses are always at least weekly (1910.217(e)).' },
  { key: 'assessment_review_months', label: 'Review a risk assessment every (months)', min: 6, max: 60, hint: 'ANSI B11.0: review on change, and periodically.' },
  { key: 'expiry_notice_days', label: 'Remind before something is due (days)', min: 1, max: 90 }
]

const FLAGS: { key: FlagKey; label: string }[] = [
  { key: 'critical_defect_out_of_service', label: 'A critical defect or a failed safeguard takes the machine out of service' },
  { key: 'require_loto_procedure', label: 'A machine with hazardous energy needs an approved LOTO procedure (1910.147(c)(4))' },
  { key: 'medium_residual_needs_action', label: 'An assessment can leave medium risk only with a corrective action for it' }
]

/** Port slice 21: company machine safety settings. */
export const MachineSettingsForm = ({ initial, canEdit }: { initial: MachineSettings; canEdit: boolean }) => {
  const { pending, run } = useRun()
  const [numbers, setNumbers] = useState<Record<NumberKey, string>>(() => Object.fromEntries(NUMBERS.map(item => [item.key, String(initial[item.key])])) as Record<NumberKey, string>)
  const [flags, setFlags] = useState<Record<FlagKey, boolean>>(() => Object.fromEntries(FLAGS.map(item => [item.key, initial[item.key]])) as Record<FlagKey, boolean>)

  return (
    <form
      className='flex flex-col gap-4'
      data-machine-settings-form
      onSubmit={event => {
        event.preventDefault()
        const values = { ...Object.fromEntries(Object.entries(numbers).map(([key, value]) => [key, Number(value)])), ...flags } as unknown as MachineSettings
        const problems = machineSettingsProblems(values)

        if (problems.length) return void toast('error', problems[0])
        run(() => saveMachineSettings(values as unknown as Record<string, unknown>))
      }}
    >
      <fieldset disabled={pending || !canEdit} className='flex flex-col gap-4'>
        <div className='grid gap-4 md:grid-cols-3'>
          {NUMBERS.map(item => (
            <label key={item.key} className='flex flex-col gap-1 text-sm font-medium'>
              {item.label}
              <input
                type='number'
                name={item.key}
                required
                min={item.min}
                max={item.max}
                step={1}
                value={numbers[item.key]}
                onChange={event => setNumbers(current => ({ ...current, [item.key]: event.target.value }))}
                className={field}
              />
              {item.hint ? <span className='text-textSecondary text-xs font-normal'>{item.hint}</span> : null}
            </label>
          ))}
        </div>
        {FLAGS.map(item => (
          <label key={item.key} className='flex items-center gap-2 text-sm font-medium'>
            <input type='checkbox' name={item.key} checked={flags[item.key]} onChange={event => setFlags(current => ({ ...current, [item.key]: event.target.checked }))} />
            {item.label}
          </label>
        ))}
        {canEdit ? (
          <div>
            <Button type='submit'>{pending ? 'Saving...' : 'Save settings'}</Button>
          </div>
        ) : null}
      </fieldset>
    </form>
  )
}

type Item = InspectionItem & { builtIn: boolean }

const blank: Required<ChecklistItemInput> = { kind: 'pre_use', label: '', machine_groups: [], critical: true, allow_na: false, sort_order: '500' }

const describe = (item: Item) =>
  [
    item.builtIn ? 'built in' : 'company',
    item.critical ? 'critical' : 'not critical',
    item.allow_na ? 'N/A allowed' : null,
    item.machine_groups?.length ? item.machine_groups.map(group => MACHINE_GROUP_LABELS[group as MachineGroup] || group).join(', ') : 'every machine',
    item.archived_at ? 'archived' : null
  ]
    .filter(Boolean)
    .join(', ')

/** Port slice 21: the inspection checklists: built-in items (read-only) and the company's own (add, archive, restore). */
export const MachineChecklistPanel = ({ items, canEdit }: { items: Item[]; canEdit: boolean }) => {
  const { pending, run } = useRun()
  const [adding, setAdding] = useState<Required<ChecklistItemInput>>(blank)

  return (
    <div className='flex flex-col gap-4' data-machine-checklist>
      {(['pre_use', 'periodic'] as InspectionKind[]).map(kind => (
        <div key={kind} className='flex flex-col gap-1'>
          <h3 className='font-semibold'>{INSPECTION_KIND_LABELS[kind]}</h3>
          <ul className='flex flex-col gap-1 text-sm'>
            {items
              .filter(item => item.kind === kind)
              .map(item => (
                <li key={item.id} className={'flex items-center justify-between gap-2' + (item.archived_at ? ' opacity-60' : '')} data-checklist-item={item.label}>
                  <span>
                    {item.label}
                    <span className='text-textSecondary text-xs'> ({describe(item)})</span>
                  </span>
                  {canEdit && !item.builtIn ? (
                    <Button type='button' size='sm' variant='outline' disabled={pending} onClick={() => run(() => setMachineChecklistItemArchived(item.id, !item.archived_at))}>
                      {item.archived_at ? 'Restore' : 'Archive'}
                    </Button>
                  ) : null}
                </li>
              ))}
          </ul>
        </div>
      ))}
      {canEdit ? (
        <form
          className='flex flex-col gap-2 rounded-md border p-3'
          data-add-checklist-item
          onSubmit={event => {
            event.preventDefault()
            run(
              () => addMachineChecklistItem(adding),
              () => setAdding(blank)
            )
          }}
        >
          <div className='flex flex-wrap items-end gap-2'>
            <label className='flex min-w-64 flex-1 flex-col gap-1 text-xs font-medium'>
              Item
              <input name='itemLabel' required maxLength={300} value={adding.label} onChange={event => setAdding({ ...adding, label: event.target.value })} placeholder='New checklist item' className={field} />
            </label>
            <label className='flex flex-col gap-1 text-xs font-medium'>
              Inspection
              <select name='itemKind' value={adding.kind} onChange={event => setAdding({ ...adding, kind: event.target.value })} className={field}>
                <option value='pre_use'>Pre-use</option>
                <option value='periodic'>Periodic</option>
              </select>
            </label>
            <label className='flex w-24 flex-col gap-1 text-xs font-medium'>
              Order
              <input name='itemOrder' type='number' min={0} max={10000} step={1} value={String(adding.sort_order)} onChange={event => setAdding({ ...adding, sort_order: event.target.value })} className={field} />
            </label>
          </div>
          <div className='flex flex-wrap items-center gap-3 text-sm'>
            <label className='flex items-center gap-1'>
              <input type='checkbox' name='itemCritical' checked={adding.critical} onChange={event => setAdding({ ...adding, critical: event.target.checked })} />
              Critical
            </label>
            <label className='flex items-center gap-1'>
              <input type='checkbox' name='itemAllowNa' checked={adding.allow_na} onChange={event => setAdding({ ...adding, allow_na: event.target.checked })} />
              N/A allowed
            </label>
            <span className='text-textSecondary text-xs'>Only for (none = every machine):</span>
            {(Object.keys(MACHINE_GROUP_LABELS) as MachineGroup[]).map(group => (
              <label key={group} className='flex items-center gap-1 text-xs'>
                <input
                  type='checkbox'
                  name='itemGroup'
                  value={group}
                  checked={adding.machine_groups.includes(group)}
                  onChange={event => setAdding({ ...adding, machine_groups: event.target.checked ? [...adding.machine_groups, group] : adding.machine_groups.filter(item => item !== group) })}
                />
                {MACHINE_GROUP_LABELS[group]}
              </label>
            ))}
          </div>
          <div>
            <Button type='submit' size='sm' disabled={pending || !adding.label.trim()}>
              Add item
            </Button>
          </div>
        </form>
      ) : null}
    </div>
  )
}
