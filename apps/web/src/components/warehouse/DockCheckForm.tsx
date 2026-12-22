'use client'

import { useState, useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { toast } from '@repo/ui/utils/toast'

import { recordDockCheck } from '@/app/(back)/warehouse/actions'
import type { DockCheckValues } from '@/app/(back)/warehouse/shared'
import { scanDockCheck } from '@/app/scan/[token]/warehouse/actions'
import type { Answer, DockLike } from '@/lib/forgeWarehouseRules'
import { DOCK_OPERATION_LABELS, dockChecklistFor, evaluateDockCheck, numberOrNull } from '@/lib/forgeWarehouseRules'

const field = 'bg-background w-full rounded-md border px-3 py-2 text-sm'

/**
 * Port slice 24: a dock check before a trailer is loaded or unloaded (OSHA 1910.178(k), 1910.30(a)). The items asked
 * depend on the dock and whether the tractor is attached; the result shows live and is the one the database stores.
 */
const DockCheckForm = ({
  dockId,
  dock,
  doneHref,
  scanToken,
  submit
}: {
  dockId: string
  dock: DockLike

  /** Where to go after saving; {id} is the dock check. */
  doneHref: string
  scanToken?: string

  /** Field slice F8a: the Field app sends through its own connection check; same server action. */
  submit?: (values: DockCheckValues) => Promise<{ error?: string; message?: string; id?: string; result?: string }>
}) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [operation, setOperation] = useState('unloading')
  const [carrier, setCarrier] = useState('')
  const [trailer, setTrailer] = useState('')
  const [tractorAttached, setTractorAttached] = useState(true)
  const [heaviest, setHeaviest] = useState('')
  const [notes, setNotes] = useState('')
  const [answers, setAnswers] = useState<Record<string, Answer>>({})
  const asked = dockChecklistFor(dock, tractorAttached)
  const relevant = Object.fromEntries(asked.filter(item => answers[item.key]).map(item => [item.key, answers[item.key]])) as Record<string, Answer>
  const evaluation = evaluateDockCheck(dock, { tractorAttached, heaviestLoadLb: numberOrNull(heaviest), answers: relevant })

  return (
    <form
      className='flex max-w-3xl flex-col gap-4'
      data-dock-check-form
      onSubmit={event => {
        event.preventDefault()
        if (!trailer.trim()) return void toast('error', 'Give the trailer number.')
        if (evaluation.missing.length) return void toast('error', 'Answer every check: ' + evaluation.missing[0])
        startTransition(async () => {
          const values = { operation, carrier, trailer_number: trailer, tractor_attached: tractorAttached, heaviest_load_lb: heaviest, answers: relevant, notes }
          const result = submit ? await submit(values) : scanToken ? await scanDockCheck(scanToken, values) : await recordDockCheck(dockId, values)

          if (result.error) return void toast('error', result.error)
          toast(result.result === 'unsafe' ? 'error' : 'success', result.message || 'Dock check recorded.')
          router.push(doneHref.replace('{id}', result.id || ''))
          router.refresh()
        })
      }}
    >
      <div className='grid gap-4 md:grid-cols-3'>
        <label className='flex flex-col gap-1 text-sm font-medium'>
          Operation
          <select name='operation' value={operation} onChange={event => setOperation(event.target.value)} className={field}>
            {Object.entries(DOCK_OPERATION_LABELS).map(([value, text]) => (
              <option key={value} value={value}>
                {text}
              </option>
            ))}
          </select>
        </label>
        <label className='flex flex-col gap-1 text-sm font-medium'>
          Trailer number
          <input name='trailer_number' value={trailer} maxLength={60} onChange={event => setTrailer(event.target.value)} className={field} />
        </label>
        <label className='flex flex-col gap-1 text-sm font-medium'>
          Carrier
          <input name='carrier' value={carrier} maxLength={200} onChange={event => setCarrier(event.target.value)} className={field} />
        </label>
        <label className='flex flex-col gap-1 text-sm font-medium'>
          Heaviest truck and load over the plate (lb)
          <input name='heaviest_load_lb' inputMode='decimal' value={heaviest} onChange={event => setHeaviest(event.target.value)} className={field} />
        </label>
      </div>
      <label className='flex items-center gap-2 text-sm'>
        <input type='checkbox' name='tractor_attached' checked={tractorAttached} onChange={event => setTractorAttached(event.target.checked)} />
        Tractor attached to the trailer
      </label>

      <fieldset className='flex flex-col gap-2 rounded-md border p-4'>
        <legend className='px-1 text-sm font-semibold'>Checks</legend>
        {asked.map(item => (
          <div key={item.key} className='flex flex-wrap items-center justify-between gap-2 border-b py-1 last:border-b-0' data-dock-item={item.key}>
            <span className='text-sm'>
              {item.label} <span className='text-textSecondary text-xs'>{item.cite}</span>
            </span>
            <span className='flex gap-3 text-sm'>
              {(['yes', 'no', 'na'] as const).map(answer => (
                <label key={answer} className='flex items-center gap-1'>
                  <input type='radio' name={'dock_' + item.key} value={answer} checked={answers[item.key] === answer} onChange={() => setAnswers(current => ({ ...current, [item.key]: answer }))} />
                  {answer === 'na' ? 'N/A' : answer === 'yes' ? 'Yes' : 'No'}
                </label>
              ))}
            </span>
          </div>
        ))}
      </fieldset>

      <label className='flex flex-col gap-1 text-sm font-medium'>
        Notes
        <textarea name='notes' rows={2} value={notes} maxLength={4000} onChange={event => setNotes(event.target.value)} className={field} />
      </label>

      <div
        className={'rounded-md border p-3 text-sm ' + (evaluation.missing.length ? '' : evaluation.result === 'safe' ? 'border-success text-success' : 'border-error text-error')}
        data-dock-live-result={evaluation.missing.length ? 'incomplete' : evaluation.result}
      >
        {evaluation.missing.length ? (
          <p className='text-textSecondary'>{evaluation.missing.length} check(s) still to answer.</p>
        ) : evaluation.result === 'safe' ? (
          <p>Safe to load or unload.</p>
        ) : (
          <>
            <p className='font-semibold'>Not safe: do not enter the trailer.</p>
            <ul className='list-disc pl-5'>
              {evaluation.problems.map(problem => (
                <li key={problem}>{problem}</li>
              ))}
            </ul>
          </>
        )}
      </div>

      <div>
        <Button type='submit' disabled={pending} data-dock-check-save>
          {pending ? 'Saving...' : 'Record dock check'}
        </Button>
      </div>
    </form>
  )
}

export default DockCheckForm
