'use client'

import { useState, useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { toast } from '@repo/ui/utils/toast'

import { recordPersonnelStep } from '@/app/(back)/cranes/lifts/actions'

const field = 'bg-background w-full rounded-md border px-3 py-2 text-sm'

type Step = 'meeting' | 'trial_lift'

const LABELS: Record<Step, { title: string; note: string; button: string }> = {
  meeting: {
    title: 'Pre-lift meeting',
    note: 'Who took part (operator, signal person, the people on the platform, the lift director) and what was covered',
    button: 'Record the meeting'
  },
  trial_lift: {
    title: 'Trial lift',
    note: 'Notes (optional): the unoccupied platform loaded at least to the planned weight, from the ground to each work position',
    button: 'Record the trial lift'
  }
}

/** Port slice 20 follow-up: record a personnel lift's pre-lift meeting and trial lift on the day (approved plans only). */
const PersonnelLiftSteps = ({ planId, today }: { planId: string; today: string }) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [values, setValues] = useState<Record<Step, { on: string; note: string }>>({ meeting: { on: today, note: '' }, trial_lift: { on: today, note: '' } })
  const [error, setError] = useState<string | null>(null)

  const record = (step: Step) =>
    startTransition(async () => {
      setError(null)
      const result = await recordPersonnelStep(planId, step, values[step].on, values[step].note)

      if (result.error) {
        setError(result.error)

        return
      }

      toast('success', result.message || 'Recorded.')
      setValues(current => ({ ...current, [step]: { on: today, note: '' } }))
      router.refresh()
    })

  return (
    <div className='flex flex-col gap-4' data-personnel-steps>
      <div className='grid gap-4 md:grid-cols-2'>
        {(['meeting', 'trial_lift'] as Step[]).map(step => (
          <div key={step} className='flex flex-col gap-2' data-personnel-step={step}>
            <p className='font-semibold'>{LABELS[step].title}</p>
            <label className='flex flex-col gap-1 text-sm'>
              Date
              <input
                type='date'
                name={`${step}_on`}
                max={today}
                value={values[step].on}
                onChange={event => setValues(current => ({ ...current, [step]: { ...current[step], on: event.target.value } }))}
                className={field}
              />
            </label>
            <label className='flex flex-col gap-1 text-sm'>
              {LABELS[step].note}
              <textarea
                name={`${step}_note`}
                rows={3}
                maxLength={2000}
                value={values[step].note}
                onChange={event => setValues(current => ({ ...current, [step]: { ...current[step], note: event.target.value } }))}
                className={field}
              />
            </label>
            <div>
              <Button type='button' size='sm' disabled={pending} onClick={() => record(step)} data-personnel-record={step}>
                {LABELS[step].button}
              </Button>
            </div>
          </div>
        ))}
      </div>
      {error ? (
        <p className='text-error text-sm' data-personnel-error>
          {error}
        </p>
      ) : null}
    </div>
  )
}

export default PersonnelLiftSteps
