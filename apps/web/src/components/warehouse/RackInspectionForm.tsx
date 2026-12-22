'use client'

import { useState, useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { toast } from '@repo/ui/utils/toast'

import { inspectRack } from '@/app/(back)/warehouse/actions'
import type { InspectionSubmission } from '@/app/(back)/warehouse/shared'
import { scanInspectRack } from '@/app/scan/[token]/warehouse/actions'
import DamageFields, { emptyDamage, rowProblems, rowSeverity } from '@/components/warehouse/DamageFields'
import type { DamageRow, ForkliftOption } from '@/components/warehouse/DamageFields'
import { SeverityBadge } from '@/components/warehouse/WarehouseBadges'
import { WAREHOUSE_RACK_CHECKLIST } from '@/lib/forgeWarehouseRules'

const field = 'bg-background w-full rounded-md border px-3 py-2 text-sm'

/**
 * Port slice 24: a rack inspection: the checklist, then any number of damage entries graded live. A 'no' needs at
 * least one damage entry. Expert inspections need the inspector's name and also count as the internal inspection.
 * Used on the rack page and from the rack's QR code (scanToken).
 */
const RackInspectionForm = ({
  rackId,
  today,
  uploadUrl,
  doneHref,
  scanToken,
  forklifts,
  submit
}: {
  rackId: string
  today: string
  uploadUrl: string
  doneHref: string
  scanToken?: string
  forklifts?: ForkliftOption[] | null

  /** Field slice F8a: the Field app sends through its own connection check; same server action. */
  submit?: (input: InspectionSubmission) => Promise<{ error?: string; message?: string; id?: string; result?: string }>
}) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [kind, setKind] = useState('internal')
  const [inspectedOn, setInspectedOn] = useState(today)
  const [inspector, setInspector] = useState('')
  const [notes, setNotes] = useState('')
  const [answers, setAnswers] = useState<Record<string, string>>({})
  const [damage, setDamage] = useState<DamageRow[]>([])
  const failed = WAREHOUSE_RACK_CHECKLIST.filter(item => answers[item.key] === 'no')
  const unanswered = WAREHOUSE_RACK_CHECKLIST.filter(item => !answers[item.key])
  const grades = damage.map(rowSeverity)
  const worst = grades.includes('red') ? 'red' : grades.includes('amber') ? 'amber' : grades.includes('green') ? 'green' : null

  return (
    <form
      className='flex max-w-3xl flex-col gap-4'
      data-rack-inspection-form
      onSubmit={event => {
        event.preventDefault()
        if (unanswered.length) return void toast('error', 'Answer every checklist item (yes, no or n/a).')
        if (kind === 'expert' && !inspector.trim()) return void toast('error', 'Give the name of the qualified person who did the expert inspection.')
        if (failed.length && !damage.length) return void toast('error', 'A checklist item failed: add the damage you found.')
        const bad = damage.findIndex(row => rowProblems(row).length)

        if (bad >= 0) return void toast('error', `Damage ${bad + 1}: ${rowProblems(damage[bad])[0]}`)
        startTransition(async () => {
          const input = { kind, inspected_on: inspectedOn, inspector_name: inspector, checklist: answers, notes, damage }
          const result = submit ? await submit(input) : scanToken ? await scanInspectRack(scanToken, input) : await inspectRack(rackId, input)

          if (result.error) return void toast('error', result.error)
          toast('success', result.message || 'Inspection recorded.')
          router.push(doneHref.replace('{id}', result.id || ''))
          router.refresh()
        })
      }}
    >
      <div className='grid gap-4 md:grid-cols-3'>
        <label className='flex flex-col gap-1 text-sm font-medium'>
          Inspection
          <select name='kind' value={kind} onChange={event => setKind(event.target.value)} className={field}>
            <option value='internal'>Internal (trained person)</option>
            <option value='expert'>Expert (qualified rack inspector)</option>
          </select>
        </label>
        <label className='flex flex-col gap-1 text-sm font-medium'>
          Date
          <input name='inspected_on' type='date' max={today} value={inspectedOn} onChange={event => setInspectedOn(event.target.value)} className={field} />
        </label>
        <label className='flex flex-col gap-1 text-sm font-medium'>
          Inspector name{kind === 'expert' ? '' : ' (if not you)'}
          <input name='inspector_name' value={inspector} maxLength={200} onChange={event => setInspector(event.target.value)} className={field} />
        </label>
      </div>
      {kind === 'expert' ? <p className='text-textSecondary text-xs'>An expert inspection also counts as this period&apos;s internal inspection.</p> : null}

      <fieldset className='flex flex-col gap-2 rounded-md border p-4'>
        <legend className='px-1 text-sm font-semibold'>Checklist</legend>
        {WAREHOUSE_RACK_CHECKLIST.map(item => (
          <div key={item.key} className='flex flex-wrap items-center justify-between gap-2 border-b py-1 last:border-b-0' data-check-item={item.key}>
            <span className='text-sm'>
              {item.label} <span className='text-textSecondary text-xs'>{item.cite}</span>
            </span>
            <span className='flex gap-3 text-sm'>
              {(['yes', 'no', 'na'] as const).map(answer => (
                <label key={answer} className='flex items-center gap-1'>
                  <input
                    type='radio'
                    name={'check_' + item.key}
                    value={answer}
                    checked={answers[item.key] === answer}
                    onChange={() => setAnswers(current => ({ ...current, [item.key]: answer }))}
                  />
                  {answer === 'na' ? 'N/A' : answer === 'yes' ? 'Yes' : 'No'}
                </label>
              ))}
            </span>
          </div>
        ))}
        <button
          type='button'
          className='text-primary self-start text-xs hover:underline'
          data-all-yes
          onClick={() => setAnswers(current => Object.fromEntries(WAREHOUSE_RACK_CHECKLIST.map(item => [item.key, current[item.key] || 'yes'])))}
        >
          Mark the rest yes
        </button>
      </fieldset>

      {failed.length ? (
        <p className='text-warning text-sm' data-failed-items={failed.length}>
          {failed.length} item{failed.length === 1 ? '' : 's'} failed: record the damage below.
        </p>
      ) : null}

      <div className='flex flex-col gap-3'>
        {damage.map((row, index) => (
          <DamageFields
            key={index}
            index={index}
            row={row}
            uploadUrl={uploadUrl}
            forklifts={scanToken ? null : forklifts}
            onChange={next => setDamage(current => current.map((item, at) => (at === index ? next : item)))}
            onRemove={() => setDamage(current => current.filter((_, at) => at !== index))}
          />
        ))}
        <div>
          <Button type='button' variant='outline' size='sm' data-add-damage onClick={() => setDamage(current => [...current, emptyDamage()])}>
            Add damage
          </Button>
        </div>
      </div>

      <label className='flex flex-col gap-1 text-sm font-medium'>
        Notes
        <textarea name='notes' rows={3} value={notes} maxLength={4000} onChange={event => setNotes(event.target.value)} className={field} />
      </label>

      <div className='rounded-md border p-3 text-sm' data-inspection-outcome={worst || 'none'}>
        {worst ? (
          <span className='flex items-center gap-2'>
            Worst damage: <SeverityBadge severity={worst} />
            {worst === 'red' ? 'The rack will go out of service.' : worst === 'amber' ? 'The rack will be restricted.' : 'Recorded for recheck.'}
          </span>
        ) : (
          'No damage recorded.'
        )}
      </div>

      <div>
        <Button type='submit' disabled={pending} data-inspection-save>
          {pending ? 'Saving...' : 'Record inspection'}
        </Button>
      </div>
    </form>
  )
}

export default RackInspectionForm
