'use client'

import { useState, useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@repo/ui/components/ui/card'
import { toast } from '@repo/ui/utils/toast'

import type { InspectionSubmission } from '@/app/(back)/machines/actions'
import { recordMachineInspection } from '@/app/(back)/machines/actions'
import type { AnswerValue, InspectionItem, InspectionKind } from '@/lib/forgeMachineRules'
import { answersProblem, INSPECTION_KIND_LABELS, inspectionOutcome, SAFEGUARD_TYPES } from '@/lib/forgeMachineRules'

const field = 'bg-background w-full rounded-md border px-3 py-2 text-sm'

type Answer = { answer: AnswerValue | ''; note: string }

const CHOICES: { value: AnswerValue; label: string }[] = [
  { value: 'ok', label: 'OK' },
  { value: 'defect', label: 'Defect' },
  { value: 'na', label: 'N/A' }
]

export type InspectionSafeguard = { id: string; description: string; safeguard_type: string }

/**
 * Port slice 21: a machine inspection. Pre-use: the inspector is a person, the signed-in person unless they manage
 * machines here; it is dated today. Periodic: a person from the list or an outside inspector by name, and the date it
 * was done (up to 30 days back). Each checklist item is OK / Defect / N/A (N/A only where allowed) and every safeguard
 * is OK / Defect; a defect needs a note. A failed safeguard or critical item takes the machine out of service.
 */
const MachineInspectionForm = ({
  machineId,
  kind,
  items,
  safeguards,
  canPick,
  own,
  people,
  criticalOutOfService,
  today,
  earliest,
  submit,
  doneHref
}: {
  machineId: string
  kind: InspectionKind
  items: InspectionItem[]
  safeguards: InspectionSafeguard[]
  canPick: boolean
  own: { id: string; name: string } | null
  people: { id: string; name: string }[]
  criticalOutOfService: boolean
  today: string
  earliest: string

  /** Scan mode, and the Field app (F8a): a server action bound to the QR token (the machine comes from the token, not the browser). */
  submit?: (input: InspectionSubmission) => Promise<{ error?: string; id?: string; result?: string; message?: string }>

  /** Where to go after saving ({id} is the inspection); defaults to the inspection record. */
  doneHref?: string
}) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [inspectorId, setInspectorId] = useState(kind === 'pre_use' ? own?.id || '' : '')
  const [outside, setOutside] = useState(kind === 'periodic')
  const [inspectorName, setInspectorName] = useState('')
  const [inspectedOn, setInspectedOn] = useState(today)
  const [answers, setAnswers] = useState<Record<string, Answer>>(() => Object.fromEntries(items.map(item => [item.id, { answer: '', note: '' }])))
  const [guardAnswers, setGuardAnswers] = useState<Record<string, Answer>>(() => Object.fromEntries(safeguards.map(guard => [guard.id, { answer: '', note: '' }])))
  const [notes, setNotes] = useState('')
  const [error, setError] = useState<string | null>(null)

  const list = items.map(item => ({ item_id: item.id, answer: answers[item.id]?.answer || null, note: answers[item.id]?.note || '' }))
  const guardList = safeguards.map(guard => ({ safeguard_id: guard.id, answer: (guardAnswers[guard.id]?.answer || null) as 'ok' | 'defect' | null, note: guardAnswers[guard.id]?.note || '' }))
  const outcome = inspectionOutcome(items, list, guardList, criticalOutOfService)
  const setAnswer = (itemId: string, patch: Partial<Answer>) => setAnswers(current => ({ ...current, [itemId]: { ...current[itemId], ...patch } }))
  const setGuard = (guardId: string, patch: Partial<Answer>) => setGuardAnswers(current => ({ ...current, [guardId]: { ...current[guardId], ...patch } }))
  const blocked = kind === 'pre_use' && !inspectorId

  const row = (key: string, label: React.ReactNode, value: Answer | undefined, choices: typeof CHOICES, onAnswer: (patch: Partial<Answer>) => void, attrs: Record<string, string>, noteLabel: string) => (
    <li key={key} className='flex flex-col gap-2 py-3' {...attrs}>
      <div className='flex flex-wrap items-center justify-between gap-2'>
        <span className='text-sm'>{label}</span>
        <span className='flex gap-3 text-sm'>
          {choices.map(choice => (
            <label key={choice.value} className='flex items-center gap-1'>
              <input type='radio' name={'answer-' + key} value={choice.value} checked={value?.answer === choice.value} onChange={() => onAnswer({ answer: choice.value })} />
              {choice.label}
            </label>
          ))}
        </span>
      </div>
      {value?.answer === 'defect' ? (
        <input
          name={'note-' + key}
          aria-label={'Describe the defect: ' + noteLabel}
          placeholder='Describe the defect'
          maxLength={1000}
          value={value.note}
          onChange={event => onAnswer({ note: event.target.value })}
          className={field}
        />
      ) : null}
    </li>
  )

  return (
    <form
      className='flex flex-col gap-4'
      data-inspection-form={kind}
      onSubmit={event => {
        event.preventDefault()
        const found = kind === 'periodic' && (outside ? !inspectorName.trim() : !inspectorId) ? 'Name the inspector.' : answersProblem(items, list, safeguards, guardList)

        setError(found)
        if (found) return void toast('error', found)
        startTransition(async () => {
          const values: InspectionSubmission = {
            kind,
            inspectorPersonnelId: kind === 'periodic' && outside ? null : inspectorId || null,
            inspectorName: kind === 'periodic' && outside ? inspectorName : '',
            inspectedOn,
            answers: list,
            safeguardAnswers: guardList,
            notes
          }

          const result = submit ? await submit(values) : await recordMachineInspection(machineId, values)

          if (result.error) {
            setError(result.error)

            return void toast('error', result.error)
          }

          toast(result.result === 'pass' ? 'success' : 'error', result.message || 'Inspection recorded.')
          router.push(doneHref ? doneHref.replace('{id}', result.id || '') : '/machines/inspections/' + result.id)
        })
      }}
    >
      <Card>
        <CardHeader>
          <CardTitle>Inspector</CardTitle>
        </CardHeader>
        <CardContent className='flex flex-col gap-3'>
          {kind === 'pre_use' ? (
            canPick ? (
              <label className='flex max-w-md flex-col gap-1 text-sm font-medium'>
                Who is doing the inspection
                <select name='inspector' value={inspectorId} onChange={event => setInspectorId(event.target.value)} className={field}>
                  <option value=''>Pick the person</option>
                  {people.map(person => (
                    <option key={person.id} value={person.id}>
                      {person.name}
                      {person.id === own?.id ? ' (you)' : ''}
                    </option>
                  ))}
                </select>
              </label>
            ) : (
              <p className='text-sm' data-inspection-inspector>
                {own ? own.name : 'Your login is not linked to a personnel record, so you cannot do a pre-use inspection.'}
              </p>
            )
          ) : (
            <div className='grid gap-4 md:grid-cols-2'>
              <div className='flex flex-col gap-2 text-sm'>
                <label className='flex items-center gap-2'>
                  <input type='radio' name='inspectorKind' value='outside' checked={outside} onChange={() => setOutside(true)} />
                  An outside inspector
                </label>
                <label className='flex items-center gap-2'>
                  <input type='radio' name='inspectorKind' value='person' checked={!outside} onChange={() => setOutside(false)} />
                  Someone in the company
                </label>
                {outside ? (
                  <label className='flex flex-col gap-1 font-medium'>
                    Inspector name and company
                    <input name='inspectorName' required maxLength={200} value={inspectorName} onChange={event => setInspectorName(event.target.value)} className={field} />
                  </label>
                ) : (
                  <label className='flex flex-col gap-1 font-medium'>
                    Inspector
                    <select name='inspector' value={inspectorId} onChange={event => setInspectorId(event.target.value)} className={field}>
                      <option value=''>Pick the person</option>
                      {people.map(person => (
                        <option key={person.id} value={person.id}>
                          {person.name}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
              </div>
              <label className='flex flex-col gap-1 text-sm font-medium'>
                Date of the inspection
                <input name='inspectedOn' type='date' required min={earliest} max={today} value={inspectedOn} onChange={event => setInspectedOn(event.target.value)} className={field} />
                <span className='text-textSecondary text-xs font-normal'>Up to 30 days ago.</span>
              </label>
            </div>
          )}
        </CardContent>
      </Card>

      <fieldset disabled={pending || blocked} className='flex flex-col gap-4'>
        <Card data-inspection-checklist>
          <CardHeader className='flex flex-row flex-wrap items-center justify-between gap-2'>
            <CardTitle>{INSPECTION_KIND_LABELS[kind]}</CardTitle>
            <Button
              type='button'
              size='sm'
              variant='outline'
              data-all-ok
              onClick={() => {
                setAnswers(current => ({ ...current, ...Object.fromEntries(items.map(item => [item.id, { ...current[item.id], answer: 'ok' as const }])) }))
                setGuardAnswers(current => ({ ...current, ...Object.fromEntries(safeguards.map(guard => [guard.id, { ...current[guard.id], answer: 'ok' as const }])) }))
              }}
            >
              All OK
            </Button>
          </CardHeader>
          <CardContent>
            {items.length ? (
              <ul className='flex flex-col divide-y'>
                {items.map(item =>
                  row(
                    item.id,
                    <>
                      {item.label}
                      {item.critical ? <span className='text-error ml-1 text-xs font-semibold'>critical</span> : null}
                    </>,
                    answers[item.id],
                    CHOICES.filter(choice => choice.value !== 'na' || item.allow_na),
                    patch => setAnswer(item.id, patch),
                    { 'data-inspection-item': item.label },
                    item.label
                  )
                )}
              </ul>
            ) : (
              <p className='text-textSecondary text-sm'>No checklist items apply to this machine.</p>
            )}
          </CardContent>
        </Card>

        <Card data-inspection-safeguards>
          <CardHeader>
            <CardTitle>Safeguards</CardTitle>
          </CardHeader>
          <CardContent>
            {safeguards.length ? (
              <ul className='flex flex-col divide-y'>
                {safeguards.map(guard =>
                  row(
                    guard.id,
                    <>
                      {guard.description}
                      <span className='text-textSecondary ml-1 text-xs'>{SAFEGUARD_TYPES[guard.safeguard_type] || guard.safeguard_type}</span>
                      <span className='text-error ml-1 text-xs font-semibold'>critical</span>
                    </>,
                    guardAnswers[guard.id],
                    CHOICES.filter(choice => choice.value !== 'na'),
                    patch => setGuard(guard.id, patch),
                    { 'data-inspection-safeguard': guard.description },
                    guard.description
                  )
                )}
              </ul>
            ) : (
              <p className='text-textSecondary text-sm'>No safeguards are listed for this machine.</p>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardContent className='flex flex-col gap-4 pt-6'>
            <label className='flex flex-col gap-1 text-sm font-medium'>
              Notes
              <textarea name='notes' rows={3} maxLength={4000} value={notes} onChange={event => setNotes(event.target.value)} className={field} />
            </label>
            {outcome.defects ? (
              <p className={'text-sm font-semibold ' + (outcome.outOfService ? 'text-error' : 'text-warning')} data-inspection-preview>
                {outcome.outOfService
                  ? `${outcome.critical} critical defect${outcome.critical === 1 ? '' : 's'}: the machine will be taken out of service.`
                  : `${outcome.defects} defect${outcome.defects === 1 ? '' : 's'} will be reported.${outcome.critical ? '' : ' The machine stays in service.'}`}
              </p>
            ) : (
              <p className='text-textSecondary text-sm' data-inspection-preview>
                No defects marked: the inspection will pass.
              </p>
            )}
            {error ? (
              <p className='text-error text-sm' data-inspection-error>
                {error}
              </p>
            ) : null}
            <div>
              <Button type='submit'>{pending ? 'Saving...' : 'Submit inspection'}</Button>
            </div>
          </CardContent>
        </Card>
      </fieldset>
    </form>
  )
}

export default MachineInspectionForm
