'use client'

import { useState, useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { toast } from '@repo/ui/utils/toast'

import { saveChemicalSettings } from '@/app/(back)/chemicals/actions'
import type { ChemicalSettings } from '@/lib/forgeChemicalRules'
import { chemicalSettingsProblems } from '@/lib/forgeChemicalRules'

const field = 'bg-background w-full rounded-md border px-3 py-2 text-sm'

type NumberKey = 'sds_review_months' | 'inventory_count_days' | 'expiry_notice_days'
type FlagKey = 'require_approval' | 'require_sds_for_approval' | 'block_storage_problems'

const NUMBERS: { key: NumberKey; label: string; min: number; max: number; hint?: string }[] = [
  { key: 'sds_review_months', label: 'Check each SDS against the latest revision every (months)', min: 6, max: 60 },
  { key: 'inventory_count_days', label: 'Count each container every (days)', min: 30, max: 730 },
  { key: 'expiry_notice_days', label: 'Remind before something is due (days)', min: 1, max: 120, hint: 'SDS reviews, container expiry and counts.' }
]

const FLAGS: { key: FlagKey; label: string }[] = [
  { key: 'require_approval', label: 'A new chemical must be approved before containers can be recorded' },
  { key: 'require_sds_for_approval', label: 'Approval needs a current safety data sheet on file' },
  { key: 'block_storage_problems', label: 'Refuse a container that puts its area over a flammable liquid limit or next to an incompatible group' }
]

/** Port slice 22: company chemical safety settings (company-wide chemicals.manage only). */
const ChemicalSettingsForm = ({
  initial,
  canEdit,
  hazcomCourseId = null,
  courses = []
}: {
  initial: ChemicalSettings
  canEdit: boolean

  /** Port slice 22c: HazCom training everyone at a location with a chemical in use must have current. */
  hazcomCourseId?: string | null
  courses?: { id: string; title: string; active: boolean }[]
}) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [numbers, setNumbers] = useState<Record<NumberKey, string>>(() => Object.fromEntries(NUMBERS.map(item => [item.key, String(initial[item.key])])) as Record<NumberKey, string>)
  const [flags, setFlags] = useState<Record<FlagKey, boolean>>(() => Object.fromEntries(FLAGS.map(item => [item.key, initial[item.key]])) as Record<FlagKey, boolean>)
  const [hazcom, setHazcom] = useState(hazcomCourseId || '')

  return (
    <form
      className='flex flex-col gap-4'
      data-chemical-settings-form
      onSubmit={event => {
        event.preventDefault()
        const values = { ...Object.fromEntries(Object.entries(numbers).map(([key, value]) => [key, Number(value)])), ...flags } as unknown as ChemicalSettings
        const problems = chemicalSettingsProblems(values)

        if (problems.length) return void toast('error', problems[0])
        startTransition(async () => {
          const result = await saveChemicalSettings({ ...(values as unknown as Record<string, unknown>), hazcom_course_id: hazcom || null })

          if (result.error) return void toast('error', result.error)
          toast('success', result.message || 'Saved.')
          router.refresh()
        })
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
        <label className='flex max-w-xl flex-col gap-1 text-sm font-medium'>
          HazCom training course
          <select name='hazcom_course_id' value={hazcom} onChange={event => setHazcom(event.target.value)} className={field}>
            <option value=''>None</option>
            {courses
              .filter(course => course.active || course.id === hazcom)
              .map(course => (
                <option key={course.id} value={course.id}>
                  {course.title}
                </option>
              ))}
          </select>
          <span className='text-textSecondary text-xs font-normal'>Everyone at a location with a chemical in use must have it current (1910.1200(h)). Gaps show on the inventory and in reminders.</span>
        </label>
        {canEdit ? (
          <div>
            <Button type='submit'>{pending ? 'Saving...' : 'Save settings'}</Button>
          </div>
        ) : null}
      </fieldset>
    </form>
  )
}

export default ChemicalSettingsForm
