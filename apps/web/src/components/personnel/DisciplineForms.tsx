'use client'

import { useState, useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { toast } from '@repo/ui/utils/toast'

import {
  recordDisciplinaryAction,
  rescindDisciplinaryAction,
  updateDisciplinaryAction
} from '@/app/(back)/personnel/[id]/discipline/actions'
import {
  DISCIPLINE_ACTIVE_MONTHS,
  DISCIPLINE_CATEGORIES,
  DISCIPLINE_TYPES,
  disciplineCountsUntil,
  disciplinePoints,
  isIsoDate,
  readDisciplineInput
} from '@/lib/forgeDisciplineRules'

/** Port slice 29: record or edit a disciplinary action, and rescind one (1.0's personnel disciplinary actions panel). */

const field = 'bg-background w-full rounded-md border px-3 py-2 text-sm'
const label = 'flex flex-col gap-1 text-sm font-medium'

export type DisciplineFormValues = {
  action_type: string
  category: string
  action_date: string
  reason: string
  details: string
  issued_by_name: string
}

export const DisciplineForm = ({
  personnelId,
  actionId,
  initial
}: {
  personnelId: string
  actionId?: string
  initial: DisciplineFormValues
}) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [values, setValues] = useState(initial)
  const set = (key: keyof DisciplineFormValues, value: string) => setValues(current => ({ ...current, [key]: value }))
  const points = disciplinePoints(values.action_type)

  return (
    <form
      className='flex max-w-3xl flex-col gap-4'
      data-discipline-form
      onSubmit={event => {
        event.preventDefault()
        const checked = readDisciplineInput(values)

        if (!checked.ok) return void toast('error', checked.error)
        startTransition(async () => {
          const result = actionId
            ? await updateDisciplinaryAction(personnelId, actionId, values)
            : await recordDisciplinaryAction(personnelId, values)

          if (!result.ok) return void toast('error', result.error)
          toast('success', actionId ? 'Saved.' : 'Disciplinary action recorded.')
          router.push(`/personnel/${personnelId}/discipline/${result.id}`)
          router.refresh()
        })
      }}
    >
      <div className='grid gap-3 sm:grid-cols-3'>
        <label className={label}>
          Action
          <select
            value={values.action_type}
            onChange={event => set('action_type', event.target.value)}
            className={field}
            data-field='action_type'
          >
            <option value=''>Choose…</option>
            {DISCIPLINE_TYPES.map(type => (
              <option key={type.key} value={type.key}>
                {type.label} (−{type.points} pts)
              </option>
            ))}
          </select>
        </label>
        <label className={label}>
          Category
          <select
            value={values.category}
            onChange={event => set('category', event.target.value)}
            className={field}
            data-field='category'
          >
            {DISCIPLINE_CATEGORIES.map(category => (
              <option key={category.key} value={category.key}>
                {category.label}
              </option>
            ))}
          </select>
        </label>
        <label className={label}>
          Date
          <input
            type='date'
            value={values.action_date}
            onChange={event => set('action_date', event.target.value)}
            className={field}
            data-field='action_date'
          />
        </label>
      </div>
      {points && isIsoDate(values.action_date) ? (
        <p className='text-textSecondary text-sm' data-points-note>
          Takes <strong>{points} points</strong> off the safety score until {disciplineCountsUntil(values.action_date)}{' '}
          ({DISCIPLINE_ACTIVE_MONTHS} months).
        </p>
      ) : null}
      <label className={label}>
        Reason
        <input
          value={values.reason}
          onChange={event => set('reason', event.target.value)}
          className={field}
          placeholder='e.g. Operated a forklift without a seatbelt'
          maxLength={4000}
          data-field='reason'
        />
      </label>
      <label className={label}>
        Details
        <textarea
          value={values.details}
          onChange={event => set('details', event.target.value)}
          className={field}
          rows={4}
          maxLength={8000}
          data-field='details'
        />
      </label>
      <label className={label}>
        Issued by
        <input
          value={values.issued_by_name}
          onChange={event => set('issued_by_name', event.target.value)}
          className={field}
          placeholder='Name of the person who issued it'
          maxLength={200}
          data-field='issued_by_name'
        />
      </label>
      <div className='flex gap-2'>
        <Button type='submit' disabled={pending}>
          {pending ? 'Saving…' : actionId ? 'Save changes' : 'Record action'}
        </Button>
        <Button type='button' variant='outline' onClick={() => router.back()}>
          Cancel
        </Button>
      </div>
    </form>
  )
}

export const RescindForm = ({ personnelId, actionId }: { personnelId: string; actionId: string }) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [open, setOpen] = useState(false)
  const [reason, setReason] = useState('')

  if (!open)
    return (
      <Button type='button' variant='outline' onClick={() => setOpen(true)} data-rescind-open>
        Rescind
      </Button>
    )

  return (
    <form
      className='flex max-w-xl flex-col gap-2'
      data-rescind-form
      onSubmit={event => {
        event.preventDefault()
        if (!reason.trim()) return void toast('error', 'Enter the reason for rescinding.')
        startTransition(async () => {
          const result = await rescindDisciplinaryAction(personnelId, actionId, reason)

          if (!result.ok) return void toast('error', result.error)
          toast('success', 'Rescinded. It no longer counts against the safety score.')
          setOpen(false)
          router.refresh()
        })
      }}
    >
      <label className={label}>
        Why is it being rescinded?
        <input
          value={reason}
          onChange={event => setReason(event.target.value)}
          className={field}
          maxLength={4000}
          data-field='rescind_reason'
        />
      </label>
      <div className='flex gap-2'>
        <Button type='submit' variant='destructive' disabled={pending}>
          {pending ? 'Rescinding…' : 'Rescind action'}
        </Button>
        <Button type='button' variant='outline' onClick={() => setOpen(false)}>
          Keep it
        </Button>
      </div>
    </form>
  )
}
