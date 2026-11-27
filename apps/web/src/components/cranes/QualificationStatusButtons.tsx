'use client'

import { useState, useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@repo/ui/components/ui/dialog'
import { Label } from '@repo/ui/components/ui/label'
import { Textarea } from '@repo/ui/components/ui/textarea'
import { toast } from '@repo/ui/utils/toast'

import { setQualificationStatus } from '@/app/(back)/cranes/crew/actions'
import type { QualificationAction } from '@/lib/forgeCraneRules'

type Step = { label: string; title: string; description: string; confirm: string; variant: 'default' | 'outline' | 'destructive'; reasonLabel: string | null }

const STEPS: Record<QualificationAction, Step> = {
  suspend: {
    label: 'Suspend',
    title: 'Suspend the qualification',
    description: 'The person can’t be named in this role on a lift plan until the qualification is reinstated. They are told why.',
    confirm: 'Suspend',
    variant: 'destructive',
    reasonLabel: 'Why is it suspended?'
  },
  reinstate: {
    label: 'Reinstate',
    title: 'Reinstate the qualification',
    description: 'The person may act in this role again until the expiry date already on record.',
    confirm: 'Reinstate',
    variant: 'default',
    reasonLabel: null
  },
  revoke: {
    label: 'Revoke',
    title: 'Revoke the qualification',
    description: 'The person can’t act in this role. Only a new qualification puts them back. They are told why.',
    confirm: 'Revoke',
    variant: 'destructive',
    reasonLabel: 'Why is it revoked?'
  }
}

/** Port slice 20: suspend / reinstate / revoke a crew qualification, each with a confirm dialog and a reason. */
const QualificationStatusButtons = ({ qualificationId, actions }: { qualificationId: string; actions: QualificationAction[] }) => {
  const router = useRouter()
  const [open, setOpen] = useState<QualificationAction | null>(null)
  const [text, setText] = useState('')
  const [pending, startTransition] = useTransition()
  const step = open ? STEPS[open] : null

  const confirm = () => {
    if (!open || !step) return
    const reason = text.trim()

    if (step.reasonLabel && !reason) return void toast('error', `Fill in: ${step.reasonLabel}`)

    const action = open

    startTransition(async () => {
      const result = await setQualificationStatus(qualificationId, action, reason)

      if (result.error) return void toast('error', result.error)
      toast('success', result.message || 'Done.')
      setOpen(null)
      router.refresh()
    })
  }

  return (
    <div className='flex flex-wrap gap-2' data-qualification-actions>
      {actions.map(action => (
        <Button
          key={action}
          type='button'
          variant={STEPS[action].variant}
          disabled={pending}
          data-qualification-action={action}
          onClick={() => {
            setText('')
            setOpen(action)
          }}
        >
          {STEPS[action].label}
        </Button>
      ))}

      <Dialog open={Boolean(open)} onOpenChange={value => !value && !pending && setOpen(null)}>
        <DialogContent className='max-w-md' data-qualification-dialog={open || ''}>
          <DialogHeader>
            <DialogTitle>{step?.title}</DialogTitle>
            <DialogDescription>{step?.description}</DialogDescription>
          </DialogHeader>
          {step?.reasonLabel ? (
            <div className='flex flex-col gap-1.5'>
              <Label htmlFor={'qualification-reason-' + qualificationId}>{step.reasonLabel}</Label>
              <Textarea id={'qualification-reason-' + qualificationId} name='reason' value={text} maxLength={900} onChange={event => setText(event.target.value)} />
            </div>
          ) : null}
          <DialogFooter>
            <Button type='button' variant='outline' disabled={pending} onClick={() => setOpen(null)}>
              Back
            </Button>
            <Button type='button' variant={step?.variant === 'destructive' ? 'destructive' : 'default'} disabled={pending} data-qualification-confirm onClick={confirm}>
              {pending ? 'Working...' : step?.confirm}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

export default QualificationStatusButtons
