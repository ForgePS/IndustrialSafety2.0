'use client'

import { useState, useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { toast } from '@repo/ui/utils/toast'

import { saveImportSettingsForm } from '@/app/(back)/imports/actions'
import type { ImportSettings } from '@/lib/forgeImportRules'
import { importSettingsProblems } from '@/lib/forgeImportRules'

const field = 'bg-background w-full rounded-md border px-3 py-2 text-sm'

const NUMBERS: { key: Exclude<keyof ImportSettings, 'default_personnel_email'>; label: string; min: number; max: number; hint: string }[] = [
  { key: 'approval_row_threshold', label: 'Approval needed from (rows)', min: 1, max: 100000, hint: 'An import that creates or updates this many rows needs approval by someone other than the uploader.' },
  { key: 'rollback_days', label: 'Rollback allowed for (days)', min: 0, max: 365, hint: 'After this, a finished import can no longer be rolled back.' },
  { key: 'max_rows', label: 'Largest file (rows)', min: 1, max: 50000, hint: 'Bigger files are refused at upload.' }
]

/** Port slice 23: Import Center settings (imports.manage). */
const ImportSettingsForm = ({ initial }: { initial: ImportSettings }) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(NUMBERS.map(item => [item.key, String(initial[item.key])])))
  const [email, setEmail] = useState(initial.default_personnel_email || '')

  return (
    <form
      className='flex flex-col gap-4'
      data-import-settings-form
      onSubmit={event => {
        event.preventDefault()
        const numbers = Object.fromEntries(Object.entries(values).map(([key, value]) => [key, Number(value)]))
        const settings = { ...numbers, default_personnel_email: email.trim() || null } as ImportSettings
        const problems = importSettingsProblems(settings)

        if (problems.length) return void toast('error', problems[0])
        startTransition(async () => {
          const result = await saveImportSettingsForm(settings as unknown as Record<string, unknown>)

          if (result.error) return void toast('error', result.error)
          toast('success', result.message || 'Saved.')
          router.refresh()
        })
      }}
    >
      <fieldset disabled={pending} className='grid gap-4 md:grid-cols-3'>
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
              value={values[item.key]}
              onChange={event => setValues(current => ({ ...current, [item.key]: event.target.value }))}
              className={field}
            />
            <span className='text-textSecondary text-xs font-normal'>{item.hint}</span>
          </label>
        ))}
        <label className='flex flex-col gap-1 text-sm font-medium md:col-span-3'>
          Email for people without one
          <input type='email' name='default_personnel_email' maxLength={254} value={email} onChange={event => setEmail(event.target.value)} placeholder='None' className={field} />
          <span className='text-textSecondary text-xs font-normal'>
            A personnel import gives this address to people who have no email. It is never used to match people, and anything the app emails them goes to this inbox. Leave blank to keep their email empty.
          </span>
        </label>
      </fieldset>
      <div>
        <Button type='submit' disabled={pending}>
          {pending ? 'Saving...' : 'Save settings'}
        </Button>
      </div>
    </form>
  )
}

export default ImportSettingsForm
