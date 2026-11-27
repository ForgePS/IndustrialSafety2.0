'use client'

import { useState, useTransition } from 'react'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@repo/ui/components/ui/dialog'
import { Label } from '@repo/ui/components/ui/label'
import { Textarea } from '@repo/ui/components/ui/textarea'
import { toast } from '@repo/ui/utils/toast'

import { transitionLiftPlan } from '@/app/(back)/cranes/lifts/actions'
import type { LiftAction } from '@/lib/forgeCraneRules'

type StepAction = Exclude<LiftAction, 'edit'>

type Step = { label: string; title: string; description: string; confirm: string; variant: 'default' | 'outline' | 'destructive'; text: { label: string; required: boolean } | null }

const STEPS: Record<StepAction, Step> = {
  submit: {
    label: 'Submit for approval',
    title: 'Submit for approval',
    description: 'The plan is checked again and the approvers for this location are told. It can’t be changed unless it is sent back.',
    confirm: 'Submit',
    variant: 'default',
    text: null
  },
  approve: {
    label: 'Approve',
    title: 'Approve the lift plan',
    description: 'You confirm the crane, rigging, crew and steps are right for this lift. A critical lift can’t be approved by its planner.',
    confirm: 'Approve',
    variant: 'default',
    text: { label: 'Note (optional)', required: false }
  },
  return: {
    label: 'Send back',
    title: 'Send the plan back to draft',
    description: 'The planner is told why and can change the plan.',
    confirm: 'Send back',
    variant: 'outline',
    text: { label: 'What needs to change?', required: true }
  },
  complete: {
    label: 'Complete the lift',
    title: 'Record the lift as done',
    description: 'Only on the day of the lift, after a passing shift inspection of the crane today.',
    confirm: 'Complete',
    variant: 'default',
    text: { label: 'Notes (optional)', required: false }
  },
  cancel: {
    label: 'Cancel the lift',
    title: 'Cancel the lift plan',
    description: 'The plan is closed and can’t be used.',
    confirm: 'Cancel the lift',
    variant: 'destructive',
    text: { label: 'Why is it canceled?', required: true }
  }
}

/** Port slice 20: the lift plan's next steps, each with a confirm dialog. The database's refusal and its full problem list are shown as-is. */
const LiftPlanActions = ({ planId, actions }: { planId: string; actions: LiftAction[] }) => {
  const router = useRouter()
  const [open, setOpen] = useState<StepAction | null>(null)
  const [text, setText] = useState('')
  const [error, setError] = useState<{ message: string; detail?: string[] } | null>(null)
  const [pending, startTransition] = useTransition()
  const step = open ? STEPS[open] : null

  const confirm = () => {
    if (!open || !step) return
    const note = text.trim()

    if (step.text?.required && !note) return void toast('error', `Fill in: ${step.text.label}`)

    const action = open

    startTransition(async () => {
      const result = await transitionLiftPlan(planId, action, note)

      setOpen(null)

      if (result.error) {
        setError({ message: result.error, detail: result.detail })

        return void toast('error', result.error)
      }

      setError(null)
      toast('success', result.message || 'Done.')
      router.refresh()
    })
  }

  return (
    <div className='flex flex-col gap-3'>
      <div className='flex flex-wrap gap-2' data-lift-actions>
        {actions.includes('edit') ? (
          <Button asChild variant='outline'>
            <Link href={`/cranes/lifts/${planId}/edit`} data-lift-action='edit'>
              Edit
            </Link>
          </Button>
        ) : null}
        {(actions.filter(action => action !== 'edit') as StepAction[]).map(action => (
          <Button
            key={action}
            type='button'
            variant={STEPS[action].variant}
            disabled={pending}
            data-lift-action={action}
            onClick={() => {
              setText('')
              setOpen(action)
            }}
          >
            {STEPS[action].label}
          </Button>
        ))}
      </div>

      {error ? (
        <div className='border-error text-error rounded-md border p-3 text-sm' data-lift-error>
          <p className='font-semibold'>{error.message}</p>
          {error.detail && error.detail.length > 1 ? (
            <ul className='mt-1 list-disc pl-5' data-lift-error-detail>
              {error.detail.map(line => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}

      <Dialog open={Boolean(open)} onOpenChange={value => !value && !pending && setOpen(null)}>
        <DialogContent className='max-w-md' data-lift-dialog={open || ''}>
          <DialogHeader>
            <DialogTitle>{step?.title}</DialogTitle>
            <DialogDescription>{step?.description}</DialogDescription>
          </DialogHeader>
          {step?.text ? (
            <div className='flex flex-col gap-1.5'>
              <Label htmlFor={'lift-step-text-' + planId}>{step.text.label}</Label>
              <Textarea id={'lift-step-text-' + planId} name='note' value={text} maxLength={3900} onChange={event => setText(event.target.value)} />
            </div>
          ) : null}
          <DialogFooter>
            <Button type='button' variant='outline' disabled={pending} onClick={() => setOpen(null)}>
              Back
            </Button>
            <Button type='button' variant={step?.variant === 'destructive' ? 'destructive' : 'default'} disabled={pending} data-lift-confirm onClick={confirm}>
              {pending ? 'Working...' : step?.confirm}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

export default LiftPlanActions
