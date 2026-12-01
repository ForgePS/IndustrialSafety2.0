'use client'

import { useState, useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { toast } from '@repo/ui/utils/toast'

import { saveMfgSettings } from '@/app/(back)/manufacturing/actions'
import { field } from '@/components/manufacturing/MfgActionButtons'
import type { MfgSettings } from '@/lib/forgeManufacturingRules'
import { mfgSettingsProblems } from '@/lib/forgeManufacturingRules'

const NUMBERS: { key: 'hazard_review_months' | 'stop_review_days' | 'reminder_days'; label: string; help: string }[] = [
  { key: 'hazard_review_months', label: 'Review each hazard every (months)', help: 'A new review date is set each time the hazard is reviewed.' },
  { key: 'stop_review_days', label: 'Review a safety stop within (days of the restart)', help: 'Managers are reminded when a resumed stop has not been reviewed in time.' },
  { key: 'reminder_days', label: 'Start hazard review reminders (days ahead)', help: 'Reminders go to everyone who manages manufacturing safety at the location.' }
]

/** Port slice 25: company-wide manufacturing safety settings (company-wide manufacturing.manage). */
const MfgSettingsForm = ({ initial }: { initial: MfgSettings }) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [flags, setFlags] = useState({ require_startup_check: initial.require_startup_check, block_untrained_crew: initial.block_untrained_crew })
  const [values, setValues] = useState<Record<string, string>>(Object.fromEntries(NUMBERS.map(item => [item.key, String(initial[item.key])])))
  const row: MfgSettings = { ...flags, hazard_review_months: Number(values.hazard_review_months), stop_review_days: Number(values.stop_review_days), reminder_days: Number(values.reminder_days) }
  const problems = mfgSettingsProblems(row)

  return (
    <form
      className='flex max-w-2xl flex-col gap-4'
      data-mfg-settings
      onSubmit={event => {
        event.preventDefault()
        if (problems.length) return void toast('error', problems[0])
        startTransition(async () => {
          const result = await saveMfgSettings(row)

          if (result.error) return void toast('error', result.error)
          toast('success', result.message || 'Saved.')
          router.refresh()
        })
      }}
    >
      <label className='flex items-start gap-2 text-sm'>
        <input type='checkbox' name='require_startup_check' className='mt-1' checked={flags.require_startup_check} onChange={event => setFlags(current => ({ ...current, require_startup_check: event.target.checked }))} />
        <span>
          <span className='font-medium'>Running lines need a startup check every day</span>
          <span className='text-textSecondary block text-xs'>Operators are reminded when a running line has no startup check by 10:00.</span>
        </span>
      </label>
      <label className='flex items-start gap-2 text-sm'>
        <input type='checkbox' name='block_untrained_crew' className='mt-1' checked={flags.block_untrained_crew} onChange={event => setFlags(current => ({ ...current, block_untrained_crew: event.target.checked }))} />
        <span>
          <span className='font-medium'>Refuse a startup check when a crew member lacks the line&apos;s required training</span>
          <span className='text-textSecondary block text-xs'>When off, the check is recorded as started with problems and managers are told.</span>
        </span>
      </label>
      {NUMBERS.map(item => (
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

export default MfgSettingsForm
