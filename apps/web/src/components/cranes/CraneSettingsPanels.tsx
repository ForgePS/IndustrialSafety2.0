'use client'

import { useState, useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { toast } from '@repo/ui/utils/toast'

import { addCraneChecklistItem, saveCraneSettings, setCraneChecklistItemArchived } from '@/app/(back)/cranes/actions'
import type { ChecklistItemInput } from '@/app/(back)/cranes/actions'
import type { CraneGroup, CraneSettings, InspectionItem, InspectionKind } from '@/lib/forgeCraneRules'
import { INSPECTION_KIND_LABELS, settingsProblems } from '@/lib/forgeCraneRules'

const field = 'bg-background w-full rounded-md border px-3 py-2 text-sm'

const GROUP_NAMES: Record<CraneGroup, string> = { overhead: 'Overhead', mobile: 'Mobile', tower: 'Tower', other: 'Other' }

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

type NumberKey = 'periodic_months' | 'rigging_inspection_months' | 'employer_qualification_months' | 'critical_lift_percent' | 'power_line_clearance_ft' | 'expiry_notice_days' | 'tandem_max_percent'
type FlagKey = 'require_qualified_crew' | 'require_frequent_inspection' | 'allow_self_approve_standard' | 'critical_defect_out_of_service' | 'chart_interpolation'

const NUMBERS: { key: NumberKey; label: string; min: number; max: number; hint?: string }[] = [
  { key: 'periodic_months', label: 'Periodic crane inspection every (months)', min: 1, max: 12, hint: 'At least every 12 months (1910.179(j), 1926.1412(f)).' },
  { key: 'rigging_inspection_months', label: 'Rigging inspection every (months)', min: 1, max: 12, hint: 'At least yearly (1910.184, ASME B30.9).' },
  { key: 'employer_qualification_months', label: 'Employer qualifications last (months)', min: 12, max: 60 },
  { key: 'critical_lift_percent', label: 'Critical lift from (% of capacity)', min: 50, max: 95 },
  { key: 'power_line_clearance_ft', label: 'Power line clearance (ft)', min: 10, max: 50, hint: 'OSHA 1926.1408 uses 20 ft.' },
  { key: 'expiry_notice_days', label: 'Remind before something is due (days)', min: 1, max: 120 },
  { key: 'tandem_max_percent', label: 'Tandem lift limit per crane (% of capacity)', min: 50, max: 100, hint: 'ASME B30.5 practice is 75%.' }
]

const FLAGS: { key: FlagKey; label: string }[] = [
  { key: 'critical_defect_out_of_service', label: 'A critical defect takes the crane out of service' },
  { key: 'require_qualified_crew', label: 'Lift plans need a qualified operator, rigger and signal person' },
  { key: 'require_frequent_inspection', label: 'A lift is completed only after a passing shift inspection that day' },
  { key: 'allow_self_approve_standard', label: 'Planners may approve their own standard lifts (critical lifts always need someone else)' },
  {
    key: 'chart_interpolation',
    label: 'Read load charts by straight-line interpolation between listed radii (off: the capacity at the next listed radius, the conservative reading)'
  }
]

/** Port slice 20: company crane & rigging settings. */
export const CraneSettingsForm = ({ initial, canEdit }: { initial: CraneSettings; canEdit: boolean }) => {
  const { pending, run } = useRun()
  const [numbers, setNumbers] = useState<Record<NumberKey, string>>(() => Object.fromEntries(NUMBERS.map(item => [item.key, String(initial[item.key])])) as Record<NumberKey, string>)
  const [flags, setFlags] = useState<Record<FlagKey, boolean>>(() => Object.fromEntries(FLAGS.map(item => [item.key, initial[item.key]])) as Record<FlagKey, boolean>)

  return (
    <form
      className='flex flex-col gap-4'
      data-crane-settings-form
      onSubmit={event => {
        event.preventDefault()
        const values = { ...Object.fromEntries(Object.entries(numbers).map(([key, value]) => [key, Number(value)])), ...flags } as unknown as CraneSettings
        const problems = settingsProblems(values)

        if (problems.length) return void toast('error', problems[0])
        run(() => saveCraneSettings(values as unknown as Record<string, unknown>))
      }}
    >
      <fieldset disabled={pending || !canEdit} className='flex flex-col gap-4'>
        <div className='grid gap-4 md:grid-cols-2'>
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

const blank: Required<ChecklistItemInput> = { kind: 'frequent', label: '', crane_groups: [], critical: true, allow_na: false, sort_order: '500' }

const describe = (item: Item) =>
  [
    item.builtIn ? 'built in' : 'company',
    item.critical ? 'critical' : 'not critical',
    item.allow_na ? 'N/A allowed' : null,
    item.crane_groups?.length ? item.crane_groups.map(group => GROUP_NAMES[group as CraneGroup] || group).join(', ') : 'every crane',
    item.archived_at ? 'archived' : null
  ]
    .filter(Boolean)
    .join(', ')

/** Port slice 20: the inspection checklists: built-in items (read-only) and the company's own (add, archive, restore). */
export const CraneChecklistPanel = ({ items, canEdit }: { items: Item[]; canEdit: boolean }) => {
  const { pending, run } = useRun()
  const [adding, setAdding] = useState<Required<ChecklistItemInput>>(blank)

  return (
    <div className='flex flex-col gap-4' data-crane-checklist>
      {(['frequent', 'periodic'] as InspectionKind[]).map(kind => (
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
                    <Button type='button' size='sm' variant='outline' disabled={pending} onClick={() => run(() => setCraneChecklistItemArchived(item.id, !item.archived_at))}>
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
              () => addCraneChecklistItem(adding),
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
                <option value='frequent'>Shift (frequent)</option>
                <option value='periodic'>Periodic (annual)</option>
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
            <span className='text-textSecondary text-xs'>Only for (none = every crane):</span>
            {(Object.keys(GROUP_NAMES) as CraneGroup[]).map(group => (
              <label key={group} className='flex items-center gap-1 text-xs'>
                <input
                  type='checkbox'
                  name='itemGroup'
                  value={group}
                  checked={adding.crane_groups.includes(group)}
                  onChange={event => setAdding({ ...adding, crane_groups: event.target.checked ? [...adding.crane_groups, group] : adding.crane_groups.filter(item => item !== group) })}
                />
                {GROUP_NAMES[group]}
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
