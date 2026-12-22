'use client'

import { useState, useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { TbHandStop } from 'react-icons/tb'
import { Button } from '@repo/ui/components/ui/button'
import { Textarea } from '@repo/ui/components/ui/textarea'

import OnlineOnly from '@/components/field/offline/OnlineOnly'
import { stopJsaWork, stopPermitWork } from '@/app/field/safety-actions'

const ACTIONS = { jsa: stopJsaWork, permit: stopPermitWork }

/** Field slice F4: stop-work. One big button, then the reason, then confirm. */
const FieldStopWork = (props: { kind: keyof typeof ACTIONS; id: string }) => (
  <OnlineOnly reason='stop_work'>
    <StopWork {...props} />
  </OnlineOnly>
)

const StopWork = ({ kind, id }: { kind: keyof typeof ACTIONS; id: string }) => {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [reason, setReason] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [pending, startTransition] = useTransition()

  const submit = () =>
    startTransition(async () => {
      setError(null)
      const result = await ACTIONS[kind](id, reason)

      if (result.error) {
        setError(result.error)

        return
      }

      setOpen(false)
      setReason('')
      router.refresh()
    })

  if (!open) {
    return (
      <Button type='button' variant='destructive' size='lg' className='min-h-14 w-full text-base font-bold' onClick={() => setOpen(true)} data-testid='field-stop-work'>
        <TbHandStop aria-hidden className='text-xl' />
        Stop work
      </Button>
    )
  }

  return (
    <div className='flex flex-col gap-3 rounded-lg border-2 border-red-600 p-4' data-testid='field-stop-work-form'>
      <label className='text-textPrimary text-sm font-semibold' htmlFor={`stop-${id}`}>
        Why is the work being stopped?
      </label>
      <Textarea id={`stop-${id}`} rows={3} value={reason} disabled={pending} onChange={event => setReason(event.target.value)} placeholder='e.g. Gas detector alarm, guard missing, conditions changed' />
      {error ? (
        <p role='alert' className='text-sm font-semibold text-red-700'>
          {error}
        </p>
      ) : null}
      <div className='flex gap-2'>
        <Button type='button' variant='destructive' className='min-h-12 flex-1' onClick={submit} disabled={pending || !reason.trim()}>
          {pending ? 'Stopping…' : 'Stop the work now'}
        </Button>
        <Button type='button' variant='outline' className='min-h-12' onClick={() => setOpen(false)} disabled={pending}>
          Cancel
        </Button>
      </div>
    </div>
  )
}

export default FieldStopWork
