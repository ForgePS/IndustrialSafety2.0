'use client'

import { useState, useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@repo/ui/components/ui/card'
import { toast } from '@repo/ui/utils/toast'

import type { InspectionSubmission } from '@/app/(back)/cranes/actions'
import { recordCraneInspection } from '@/app/(back)/cranes/actions'
import type { AnswerValue, InspectionItem, InspectionKind } from '@/lib/forgeCraneRules'
import { answersProblem, INSPECTION_KIND_LABELS, inspectionOutcome } from '@/lib/forgeCraneRules'

const field = 'bg-background w-full rounded-md border px-3 py-2 text-sm'

type Answer = { answer: AnswerValue | ''; note: string }

const CHOICES: { value: AnswerValue; label: string }[] = [
  { value: 'ok', label: 'OK' },
  { value: 'defect', label: 'Defect' },
  { value: 'na', label: 'N/A' }
]

/**
 * Port slice 20: a crane inspection. Shift (frequent): the inspector is a person, the signed-in person unless they
 * manage cranes here; it is dated today. Periodic: the inspector's name, company and certificate, and the date it was
 * done (up to 90 days back). Each item is OK / Defect / N/A (N/A only where allowed); a defect needs a note.
 */
const InspectionForm = ({
  craneId,
  kind,
  items,
  canPick,
  own,
  people,
  criticalOutOfService,
  today,
  earliest,
  submit,
  doneHref
}: {
  craneId: string
  kind: InspectionKind
  items: InspectionItem[]
  canPick: boolean
  own: { id: string; name: string } | null
  people: { id: string; name: string }[]
  criticalOutOfService: boolean
  today: string
  earliest: string

  /** Scan mode, and the Field app (F8a): a server action bound to the QR token (the crane comes from the token, not the browser). */
  submit?: (input: InspectionSubmission) => Promise<{ error?: string; id?: string; result?: string; message?: string }>

  /** Where to go after saving ({id} is the inspection); defaults to the inspection record. */
  doneHref?: string
}) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [inspectorId, setInspectorId] = useState(own?.id || '')
  const [inspectorName, setInspectorName] = useState('')
  const [inspectorCompany, setInspectorCompany] = useState('')
  const [certificateNumber, setCertificateNumber] = useState('')
  const [inspectedOn, setInspectedOn] = useState(today)
  const [answers, setAnswers] = useState<Record<string, Answer>>(() => Object.fromEntries(items.map(item => [item.id, { answer: '', note: '' }])))
  const [notes, setNotes] = useState('')
  const [error, setError] = useState<string | null>(null)

  const list = items.map(item => ({ item_id: item.id, answer: answers[item.id]?.answer || null, note: answers[item.id]?.note || '' }))
  const outcome = inspectionOutcome(items, list, criticalOutOfService)
  const setAnswer = (itemId: string, patch: Partial<Answer>) => setAnswers(current => ({ ...current, [itemId]: { ...current[itemId], ...patch } }))
  const blocked = kind === 'frequent' && !inspectorId

  return (
    <form
      className='flex flex-col gap-4'
      data-inspection-form={kind}
      onSubmit={event => {
        event.preventDefault()
        const found = kind === 'periodic' && !inspectorName.trim() ? 'Name the inspector.' : answersProblem(items, list)

        setError(found)
        if (found) return void toast('error', found)
        startTransition(async () => {
          const values: InspectionSubmission = { kind, inspectorPersonnelId: inspectorId || null, inspectorName, inspectorCompany, certificateNumber, inspectedOn, answers: list, notes }
          const result = submit ? await submit(values) : await recordCraneInspection(craneId, values)

          if (result.error) {
            setError(result.error)

            return void toast('error', result.error)
          }

          toast(result.result === 'pass' ? 'success' : 'error', result.message || 'Inspection recorded.')
          router.push(doneHref ? doneHref.replace('{id}', result.id || '') : '/cranes/inspections/' + result.id)
        })
      }}
    >
      <Card>
        <CardHeader>
          <CardTitle>Inspector</CardTitle>
        </CardHeader>
        <CardContent className='flex flex-col gap-3'>
          {kind === 'frequent' ? (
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
                {own ? own.name : 'Your login is not linked to a personnel record, so you cannot do a shift inspection.'}
              </p>
            )
          ) : (
            <div className='grid gap-4 md:grid-cols-2'>
              <label className='flex flex-col gap-1 text-sm font-medium'>
                Inspector name
                <input name='inspectorName' required maxLength={200} value={inspectorName} onChange={event => setInspectorName(event.target.value)} className={field} />
              </label>
              <label className='flex flex-col gap-1 text-sm font-medium'>
                Company
                <input name='inspectorCompany' maxLength={200} value={inspectorCompany} onChange={event => setInspectorCompany(event.target.value)} className={field} />
              </label>
              <label className='flex flex-col gap-1 text-sm font-medium'>
                Certificate or report number
                <input name='certificateNumber' maxLength={100} value={certificateNumber} onChange={event => setCertificateNumber(event.target.value)} className={field} />
              </label>
              <label className='flex flex-col gap-1 text-sm font-medium'>
                Date of the inspection
                <input name='inspectedOn' type='date' required min={earliest} max={today} value={inspectedOn} onChange={event => setInspectedOn(event.target.value)} className={field} />
                <span className='text-textSecondary text-xs font-normal'>Up to 90 days ago, from the inspector&apos;s report.</span>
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
              onClick={() => setAnswers(current => ({ ...current, ...Object.fromEntries(items.map(item => [item.id, { ...current[item.id], answer: 'ok' as const }])) }))}
            >
              All OK
            </Button>
          </CardHeader>
          <CardContent>
            {items.length ? (
              <ul className='flex flex-col divide-y'>
                {items.map(item => {
                  const value = answers[item.id]

                  return (
                    <li key={item.id} className='flex flex-col gap-2 py-3' data-inspection-item={item.label}>
                      <div className='flex flex-wrap items-center justify-between gap-2'>
                        <span className='text-sm'>
                          {item.label}
                          {item.critical ? <span className='text-error ml-1 text-xs font-semibold'>critical</span> : null}
                        </span>
                        <span className='flex gap-3 text-sm'>
                          {CHOICES.filter(choice => choice.value !== 'na' || item.allow_na).map(choice => (
                            <label key={choice.value} className='flex items-center gap-1'>
                              <input
                                type='radio'
                                name={'answer-' + item.id}
                                value={choice.value}
                                checked={value?.answer === choice.value}
                                onChange={() => setAnswer(item.id, { answer: choice.value })}
                              />
                              {choice.label}
                            </label>
                          ))}
                        </span>
                      </div>
                      {value?.answer === 'defect' ? (
                        <input
                          name={'note-' + item.id}
                          aria-label={'Describe the defect: ' + item.label}
                          placeholder='Describe the defect'
                          maxLength={1000}
                          value={value.note}
                          onChange={event => setAnswer(item.id, { note: event.target.value })}
                          className={field}
                        />
                      ) : null}
                    </li>
                  )
                })}
              </ul>
            ) : (
              <p className='text-textSecondary text-sm'>No checklist items apply to this crane.</p>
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
                  ? `${outcome.criticalDefects} critical defect${outcome.criticalDefects === 1 ? '' : 's'}: the crane will be taken out of service.`
                  : `${outcome.defects} defect${outcome.defects === 1 ? '' : 's'} will be reported.${outcome.criticalDefects ? '' : ' The crane stays in service.'}`}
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

export default InspectionForm
