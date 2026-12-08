'use client'

import { useState, useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { toast } from '@repo/ui/utils/toast'

import { inspectUnit } from '@/app/(back)/supplies/purchasingActions'
import {
  INSPECTION_TYPE_LABELS,
  INSPECTION_TYPES,
  inspectionProblems,
  nextInspection,
  UNIT_CONDITION_LABELS,
  UNIT_CONDITIONS
} from '@/lib/forgeSupplyRules'

import { field } from './ItemForm'
import { label } from './SupplyDialog'

/**
 * Port slice 28c: inspect a serialized unit: pass or fail, condition, a checklist, what failed and what was done, and
 * the next date (the item's interval when left blank). A failed unit on the shelf goes out of service.
 */

const DEFAULT_CHECKS = [
  'Labels and markings legible',
  'No cuts, burns or fraying',
  'Hardware and fittings work',
  'Clean and dry'
]

export const InspectionForm = ({
  unitId,
  assetNumber,
  status,
  today,
  intervalDays,
  people
}: {
  unitId: string
  assetNumber: string
  status: string
  today: string
  intervalDays: number | null
  people: { id: string; name: string }[]
}) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()

  const [values, setValues] = useState({
    inspection_type: 'periodic',
    inspected_on: today,
    inspector_personnel_id: '',
    result: '',
    condition: 'good',
    deficiencies: '',
    corrective_action: '',
    next_inspection_on: '',
    return_to_service: false
  })

  const [checks, setChecks] = useState(DEFAULT_CHECKS.map(text => ({ label: text, ok: true })))

  const set = (key: keyof typeof values, value: string | boolean) =>
    setValues(current => ({ ...current, [key]: value }))

  const next = nextInspection(values.inspected_on || today, intervalDays, values.next_inspection_on || null)

  return (
    <form
      className='flex max-w-3xl flex-col gap-4'
      data-inspection-form
      onSubmit={event => {
        event.preventDefault()
        const problems = inspectionProblems(values, today)

        if (problems.length) return void toast('error', problems[0])
        startTransition(async () => {
          const result = await inspectUnit(unitId, { ...values, checklist: checks })

          if (result.error) return void toast('error', result.error)
          toast('success', result.message || 'Recorded.')
          router.push('/supplies/inspections/' + result.id)
          router.refresh()
        })
      }}
    >
      <div className='grid gap-3 sm:grid-cols-3'>
        <label className={label}>
          Kind
          <select
            value={values.inspection_type}
            onChange={event => set('inspection_type', event.target.value)}
            className={field}
            data-field='inspection_type'
          >
            {INSPECTION_TYPES.map(type => (
              <option key={type} value={type}>
                {INSPECTION_TYPE_LABELS[type]}
              </option>
            ))}
          </select>
        </label>
        <label className={label}>
          Inspected on
          <input
            type='date'
            max={today}
            value={values.inspected_on}
            onChange={event => set('inspected_on', event.target.value)}
            className={field}
            data-field='inspected_on'
          />
        </label>
        <label className={label}>
          Inspector
          <select
            value={values.inspector_personnel_id}
            onChange={event => set('inspector_personnel_id', event.target.value)}
            className={field}
            data-field='inspector_personnel_id'
          >
            <option value=''>Me</option>
            {people.map(person => (
              <option key={person.id} value={person.id}>
                {person.name}
              </option>
            ))}
          </select>
        </label>
      </div>
      <fieldset className='flex flex-col gap-1 rounded-md border p-3 text-sm' data-checklist>
        <legend className='px-1 font-medium'>Checklist</legend>
        {checks.map((check, index) => (
          <label key={check.label} className='flex items-center gap-2'>
            <input
              type='checkbox'
              checked={check.ok}
              onChange={event =>
                setChecks(current =>
                  current.map((other, at) => (at === index ? { ...other, ok: event.target.checked } : other))
                )
              }
              data-check={check.label}
            />
            {check.label}
          </label>
        ))}
      </fieldset>
      <div className='grid gap-3 sm:grid-cols-2'>
        <fieldset className='flex gap-4 text-sm' data-field='result'>
          <legend className='mb-1 font-medium'>Result</legend>
          {(['pass', 'fail'] as const).map(result => (
            <label key={result} className='flex items-center gap-2'>
              <input
                type='radio'
                name='result'
                value={result}
                checked={values.result === result}
                onChange={() =>
                  setValues(current => ({
                    ...current,
                    result,
                    condition:
                      result === 'fail' && ['new', 'good', 'fair'].includes(current.condition)
                        ? 'damaged'
                        : current.condition
                  }))
                }
                data-result={result}
              />
              {result === 'pass' ? 'Pass' : 'Fail'}
            </label>
          ))}
        </fieldset>
        <label className={label}>
          Condition
          <select
            value={values.condition}
            onChange={event => set('condition', event.target.value)}
            className={field}
            data-field='condition'
          >
            {UNIT_CONDITIONS.map(condition => (
              <option key={condition} value={condition}>
                {UNIT_CONDITION_LABELS[condition]}
              </option>
            ))}
          </select>
        </label>
      </div>
      {values.result === 'fail' ? (
        <>
          <label className={label}>
            What failed
            <textarea
              value={values.deficiencies}
              onChange={event => set('deficiencies', event.target.value)}
              className={field}
              rows={3}
              maxLength={2000}
              data-field='deficiencies'
            />
          </label>
          <p className='text-sm' data-fail-note>
            {status === 'available'
              ? `${assetNumber} goes out of service.`
              : status === 'issued' || status === 'assigned'
                ? `${assetNumber} is with a person: it is marked unsafe. Record its return to take it out of use.`
                : null}
          </p>
        </>
      ) : null}
      <label className={label}>
        Corrective action
        <textarea
          value={values.corrective_action}
          onChange={event => set('corrective_action', event.target.value)}
          className={field}
          rows={2}
          maxLength={2000}
          data-field='corrective_action'
        />
      </label>
      <label className={label + ' max-w-xs'}>
        Next inspection
        <input
          type='date'
          value={values.next_inspection_on}
          onChange={event => set('next_inspection_on', event.target.value)}
          className={field}
          data-field='next_inspection_on'
        />
        <span className='text-textSecondary text-xs font-normal'>
          {values.next_inspection_on
            ? ''
            : next
              ? `${next} from the item's interval.`
              : 'The item has no inspection interval.'}
        </span>
      </label>
      {status === 'out_of_service' && values.result === 'pass' ? (
        <label className='flex items-center gap-2 text-sm'>
          <input
            type='checkbox'
            checked={values.return_to_service}
            onChange={event => set('return_to_service', event.target.checked)}
            data-field='return_to_service'
          />
          Put {assetNumber} back in service
        </label>
      ) : null}
      <Button type='submit' disabled={pending || !values.result} className='self-start' data-save-inspection>
        {pending ? 'Saving…' : 'Record inspection'}
      </Button>
    </form>
  )
}
