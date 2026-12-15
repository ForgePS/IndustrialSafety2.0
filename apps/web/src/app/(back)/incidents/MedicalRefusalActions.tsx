'use client'

import { useState, useTransition } from 'react'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { TbMail, TbPrinter } from 'react-icons/tb'
import { Button } from '@repo/ui/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@repo/ui/components/ui/dialog'
import { Input } from '@repo/ui/components/ui/input'
import { Label } from '@repo/ui/components/ui/label'
import { Textarea } from '@repo/ui/components/ui/textarea'

import { emailMedicalRefusal } from './[id]/medical-refusal/actions'
import { MEDICAL_REFUSAL_EMAIL_MAX_RECIPIENTS, MEDICAL_REFUSAL_EMAIL_NOTE_MAX } from '@/lib/forgeMedicalRefusalEmailRules'

/** Print and Email for a completed medical refusal acknowledgment, on its incident page. */
const MedicalRefusalActions = ({ incidentId }: { incidentId: string }) => {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [to, setTo] = useState('')
  const [note, setNote] = useState('')
  const [result, setResult] = useState<{ error?: string; message?: string } | null>(null)
  const [pending, startTransition] = useTransition()

  const send = () =>
    startTransition(async () => {
      const outcome = await emailMedicalRefusal({ incidentId, to, note })

      setResult(outcome)

      if (!outcome.error) {
        setTo('')
        setNote('')
      }

      router.refresh()
    })

  return (
    <div className='flex flex-wrap items-center gap-2' data-testid='medical-refusal-actions'>
      <Button asChild variant='outline'>
        <Link href={`/incidents/${incidentId}/medical-refusal/print`}>
          <TbPrinter />
          Print refusal form
        </Link>
      </Button>
      <Button
        type='button'
        variant='outline'
        onClick={() => {
          setResult(null)
          setOpen(true)
        }}
      >
        <TbMail />
        Email refusal form
      </Button>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className='max-w-lg'>
          <DialogHeader>
            <DialogTitle>Email the medical refusal form</DialogTitle>
            <DialogDescription>
              The signed acknowledgment is sent as a PDF attachment. It is a confidential medical record: send it only to
              people who need it. The send is recorded in this incident&apos;s activity.
            </DialogDescription>
          </DialogHeader>

          <form
            className='flex flex-col gap-4'
            onSubmit={event => {
              event.preventDefault()
              send()
            }}
          >
            <div className='flex flex-col gap-2'>
              <Label htmlFor='medical-refusal-email-to'>Email address</Label>
              <Input
                id='medical-refusal-email-to'
                type='text'
                inputMode='email'
                autoComplete='email'
                placeholder='name@example.com'
                value={to}
                onChange={event => setTo(event.target.value)}
                disabled={pending}
                required
              />
              <p className='text-textSecondary text-xs'>
                Up to {MEDICAL_REFUSAL_EMAIL_MAX_RECIPIENTS} addresses, separated by commas.
              </p>
            </div>
            <div className='flex flex-col gap-2'>
              <Label htmlFor='medical-refusal-email-note'>Note (optional)</Label>
              <Textarea
                id='medical-refusal-email-note'
                rows={3}
                maxLength={MEDICAL_REFUSAL_EMAIL_NOTE_MAX}
                value={note}
                onChange={event => setNote(event.target.value)}
                disabled={pending}
              />
            </div>

            {result ? (
              <p role='status' data-testid='medical-refusal-email-result' className={result.error ? 'text-destructive text-sm' : 'text-success text-sm'}>
                {result.error || result.message}
              </p>
            ) : null}

            <DialogFooter>
              <Button type='button' variant='tonal' onClick={() => setOpen(false)} disabled={pending}>
                Close
              </Button>
              <Button type='submit' disabled={pending || !to.trim()}>
                {pending ? 'Sending...' : 'Send email'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  )
}

export default MedicalRefusalActions
