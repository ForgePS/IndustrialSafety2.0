'use client'

import { useState, useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { toast } from '@repo/ui/utils/toast'

import { recordStartupCheck } from '@/app/(back)/manufacturing/actions'
import type { StartupValues } from '@/app/(back)/manufacturing/shared'
import { scanStartupCheck } from '@/app/scan/[token]/manufacturing/actions'
import { field } from '@/components/manufacturing/MfgActionButtons'
import { StartupResultBadge } from '@/components/manufacturing/MfgBadges'
import { evaluateStartup, MFG_STARTUP_CHECKLIST } from '@/lib/forgeManufacturingRules'

export type CrewChoice = { id: string; name: string; employee_number: string | null }

/**
 * Port slice 25: the pre-shift startup check, from the line page or the line's QR code (scanToken). Each item is yes, no
 * or n/a (guards, emergency stops and lock removal can't be n/a); a failed critical item holds the line. Crew members
 * without current required training are flagged as they are picked: refused when the company blocks untrained crew,
 * otherwise recorded as a problem.
 */
const StartupCheckForm = ({
  lineId,
  shifts,
  today,
  crew,
  gaps,
  blockUntrained,
  doneHref,
  scanToken,
  submit
}: {
  lineId: string
  shifts: number
  today: string
  crew: CrewChoice[]
  gaps: Record<string, string[]>
  blockUntrained: boolean
  doneHref: string
  scanToken?: string

  /** Field slice F8a: the Field app sends through its own connection check; same server action. */
  submit?: (values: StartupValues) => Promise<{ error?: string; message?: string; id?: string; result?: string }>
}) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [shift, setShift] = useState(shifts === 1 ? '1' : '')
  const [date, setDate] = useState(today)
  const [answers, setAnswers] = useState<Record<string, string>>({})
  const [picked, setPicked] = useState<string[]>([])
  const [filter, setFilter] = useState('')
  const [notes, setNotes] = useState('')
  const yesterday = new Date(Date.parse(today + 'T12:00:00Z') - 86400_000).toISOString().slice(0, 10)
  const nameOf = new Map(crew.map(person => [person.id, person.name]))
  const gapLines = picked.flatMap(id => (gaps[id] || []).map(course => `${nameOf.get(id) || 'A crew member'} has no current ${course} training.`))
  const live = evaluateStartup(answers, gapLines)
  const shown = crew.filter(person => picked.includes(person.id) || !filter.trim() || `${person.name} ${person.employee_number || ''}`.toLowerCase().includes(filter.trim().toLowerCase())).slice(0, 200)

  return (
    <form
      className='flex max-w-3xl flex-col gap-4'
      data-startup-form
      onSubmit={event => {
        event.preventDefault()
        if (!shift) return void toast('error', 'Choose the shift.')
        if (!live.complete) return void toast('error', 'Answer every check before the line starts.')
        if (blockUntrained && gapLines.length) return void toast('error', gapLines[0])
        startTransition(async () => {
          const values = { shift, check_date: date, answers, crew: picked, notes }
          const result = submit ? await submit(values) : scanToken ? await scanStartupCheck(scanToken, values) : await recordStartupCheck(lineId, values)

          if (result.error) return void toast('error', result.error)
          toast(result.result === 'hold' ? 'error' : 'success', result.message || 'Recorded.')
          router.push(doneHref.replace('{id}', result.id || ''))
          router.refresh()
        })
      }}
    >
      <div className='grid gap-4 md:grid-cols-2'>
        <label className='flex flex-col gap-1 text-sm font-medium'>
          Shift
          <select name='shift' value={shift} onChange={event => setShift(event.target.value)} className={field}>
            <option value=''>Choose</option>
            {Array.from({ length: shifts }, (_, index) => String(index + 1)).map(value => (
              <option key={value} value={value}>
                Shift {value}
              </option>
            ))}
          </select>
        </label>
        <label className='flex flex-col gap-1 text-sm font-medium'>
          Date
          <select name='check_date' value={date} onChange={event => setDate(event.target.value)} className={field}>
            <option value={today}>Today</option>
            <option value={yesterday}>Yesterday (last night&apos;s shift)</option>
          </select>
        </label>
      </div>

      <fieldset className='flex flex-col gap-2 rounded-md border p-4'>
        <legend className='px-1 text-sm font-semibold'>Before the line starts</legend>
        <div>
          <Button type='button' size='sm' variant='outline' data-all-yes onClick={() => setAnswers(Object.fromEntries(MFG_STARTUP_CHECKLIST.map(item => [item.key, 'yes'])))}>
            Mark all yes
          </Button>
        </div>
        {MFG_STARTUP_CHECKLIST.map(item => (
          <div key={item.key} className='flex flex-wrap items-center justify-between gap-2 border-b py-2 last:border-b-0' data-check-item={item.key} data-answer={answers[item.key] || ''}>
            <span className='text-sm'>
              {item.label}
              {item.critical ? <span className='text-error'> (holds the line)</span> : null}
              {item.guidance ? <span className='text-textSecondary text-xs'> · {item.guidance}</span> : null}
            </span>
            <span className='flex gap-3 text-sm'>
              {(['yes', 'no', 'na'] as const).map(value =>
                value === 'na' && !item.allowNa ? null : (
                  <label key={value} className='flex items-center gap-1'>
                    <input type='radio' name={`check_${item.key}`} value={value} checked={answers[item.key] === value} onChange={() => setAnswers(current => ({ ...current, [item.key]: value }))} />
                    {value === 'na' ? 'N/A' : value === 'yes' ? 'Yes' : 'No'}
                  </label>
                )
              )}
            </span>
          </div>
        ))}
      </fieldset>

      <fieldset className='flex flex-col gap-2 rounded-md border p-4' data-crew-picked={picked.length}>
        <legend className='px-1 text-sm font-semibold'>Crew on the line</legend>
        <input name='crew_filter' value={filter} onChange={event => setFilter(event.target.value)} placeholder='Find by name or employee number' className={field} />
        <div className='flex max-h-64 flex-col gap-1 overflow-auto'>
          {shown.map(person => (
            <label key={person.id} className='flex items-center gap-2 text-sm' data-crew-person={person.employee_number || person.id}>
              <input
                type='checkbox'
                name='crew'
                value={person.id}
                checked={picked.includes(person.id)}
                onChange={() => setPicked(current => (current.includes(person.id) ? current.filter(id => id !== person.id) : [...current, person.id]))}
              />
              {person.name}
              {person.employee_number ? <span className='text-textSecondary text-xs'>#{person.employee_number}</span> : null}
              {gaps[person.id]?.length ? <span className='text-warning text-xs'>missing {gaps[person.id].join(', ')}</span> : null}
            </label>
          ))}
          {!shown.length ? <p className='text-textSecondary text-sm'>No one matches.</p> : null}
        </div>
        {gapLines.length ? (
          <ul className={(blockUntrained ? 'text-error' : 'text-warning') + ' list-disc pl-5 text-sm'} data-crew-gaps={gapLines.length}>
            {gapLines.map(line => (
              <li key={line}>{line}</li>
            ))}
            <li className='list-none'>{blockUntrained ? 'Untrained crew members must be replaced before the line starts.' : 'The line can start, and this is recorded as a problem.'}</li>
          </ul>
        ) : null}
      </fieldset>

      <label className='flex flex-col gap-1 text-sm font-medium'>
        Notes
        <textarea name='notes' rows={2} value={notes} maxLength={4000} onChange={event => setNotes(event.target.value)} className={field} />
      </label>

      <div className='flex flex-col gap-2 rounded-md border p-3 text-sm' data-startup-live={live.complete ? live.result : 'incomplete'}>
        {live.complete ? <StartupResultBadge result={live.result} /> : <span className='text-textSecondary'>{live.missing.length} item{live.missing.length === 1 ? '' : 's'} still to answer.</span>}
        {live.problems.length ? (
          <ul className={(live.result === 'hold' ? 'text-error' : 'text-warning') + ' list-disc pl-5'}>
            {live.problems.map(problem => (
              <li key={problem}>{problem}</li>
            ))}
          </ul>
        ) : null}
      </div>

      <div>
        <Button type='submit' disabled={pending} data-startup-save>
          {pending ? 'Saving...' : 'Record startup check'}
        </Button>
      </div>
    </form>
  )
}

export default StartupCheckForm
