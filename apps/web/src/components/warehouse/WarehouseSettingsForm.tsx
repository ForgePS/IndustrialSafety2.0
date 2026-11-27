'use client'

import { useState, useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { toast } from '@repo/ui/utils/toast'

import { saveWarehouseSettings } from '@/app/(back)/warehouse/actions'
import type { WarehouseSettings } from '@/lib/forgeWarehouseRules'
import { warehouseSettingsProblems } from '@/lib/forgeWarehouseRules'

const field = 'bg-background w-full rounded-md border px-3 py-2 text-sm'

const FIELDS: { key: keyof WarehouseSettings; label: string; help: string }[] = [
  { key: 'internal_rack_days', label: 'Internal rack inspection every (days)', help: 'A trained person walks every rack. SEMA suggests at least monthly.' },
  { key: 'expert_rack_days', label: 'Expert rack inspection every (days)', help: 'A qualified rack inspector, at least once a year (SEMA / RMI).' },
  { key: 'amber_repair_days', label: 'Amber damage repaired within (days)', help: 'SEMA: amber damage is repaired within four weeks or it becomes red.' },
  { key: 'sprinkler_clearance_in', label: 'Clearance below standard sprinklers (in)', help: 'NFPA 13: 18 in below the deflectors.' },
  { key: 'esfr_clearance_in', label: 'Clearance below ESFR sprinklers (in)', help: 'NFPA 13: 36 in below ESFR deflectors.' },
  { key: 'reminder_days', label: 'Remind this many days before an inspection is due', help: 'Inspectors at the location get an in-app notice and an email.' }
]

/** Port slice 24: company-wide warehouse settings. */
const WarehouseSettingsForm = ({ initial }: { initial: WarehouseSettings }) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [values, setValues] = useState<Record<string, string>>(Object.fromEntries(FIELDS.map(item => [item.key, String(initial[item.key])])))
  const numbers = Object.fromEntries(FIELDS.map(item => [item.key, Number(values[item.key])])) as WarehouseSettings
  const problems = warehouseSettingsProblems(numbers)

  return (
    <form
      className='flex max-w-2xl flex-col gap-4'
      data-warehouse-settings
      onSubmit={event => {
        event.preventDefault()
        if (problems.length) return void toast('error', problems[0])
        startTransition(async () => {
          const result = await saveWarehouseSettings(numbers)

          if (result.error) return void toast('error', result.error)
          toast('success', result.message || 'Saved.')
          router.refresh()
        })
      }}
    >
      {FIELDS.map(item => (
        <label key={item.key} className='flex flex-col gap-1 text-sm font-medium'>
          {item.label}
          <input name={item.key} inputMode='numeric' value={values[item.key]} onChange={event => setValues(current => ({ ...current, [item.key]: event.target.value }))} className={field} />
          <span className='text-textSecondary text-xs font-normal'>{item.help}</span>
        </label>
      ))}
      {problems.length ? (
        <ul className='text-warning list-disc pl-5 text-sm' data-settings-problems={problems.length}>
          {problems.map(problem => (
            <li key={problem}>{problem}</li>
          ))}
        </ul>
      ) : null}
      <div>
        <Button type='submit' disabled={pending} data-settings-save>
          {pending ? 'Saving...' : 'Save settings'}
        </Button>
      </div>
    </form>
  )
}

export default WarehouseSettingsForm
