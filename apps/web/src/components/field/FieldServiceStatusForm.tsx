'use client'

import { useState, useTransition } from 'react'

import { useRouter } from 'next/navigation'

import { setFieldEquipmentService } from '@/app/field/equipment/actions'
import OnlineOnly from '@/components/field/offline/OnlineOnly'

/** Field slice F2: out of service (with a reason) or return to service, on the equipment page. */
const FieldServiceStatusForm = (props: { assetId: string; to: 'out_of_service' | 'active' }) => (
  <OnlineOnly reason='service_status'>
    <ServiceStatusForm {...props} />
  </OnlineOnly>
)

const ServiceStatusForm = ({ assetId, to }: { assetId: string; to: 'out_of_service' | 'active' }) => {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [reason, setReason] = useState('')
  const [notes, setNotes] = useState('')
  const [error, setError] = useState('')
  const [pending, start] = useTransition()
  const outOfService = to === 'out_of_service'

  if (!open) {
    return (
      <button
        type='button'
        className={
          'min-h-12 w-full rounded-lg px-4 font-bold ' + (outOfService ? 'border-2 border-red-600 text-red-700 hover:bg-red-50' : 'bg-green-700 text-white hover:bg-green-800')
        }
        onClick={() => setOpen(true)}
        data-testid='field-service-open'
      >
        {outOfService ? 'Mark out of service' : 'Return to service'}
      </button>
    )
  }

  return (
    <form
      className='bg-backgroundPaper border-divider flex flex-col gap-3 rounded-lg border p-4'
      data-testid='field-service-form'
      onSubmit={event => {
        event.preventDefault()
        start(async () => {
          setError('')
          const result = await setFieldEquipmentService({ assetId, to, reason, notes })

          if (!result.ok) setError(result.error)
          else {
            setOpen(false)
            setReason('')
            setNotes('')
            router.refresh()
          }
        })
      }}
    >
      <p className='text-textPrimary font-bold'>{outOfService ? 'Tag this equipment out so nobody uses it until it is fixed.' : 'The problem is fixed and the equipment is safe to use.'}</p>
      {outOfService ? (
        <label className='flex flex-col gap-1 text-sm font-semibold'>
          Reason
          <input
            className='border-divider bg-background min-h-12 rounded-lg border px-3 text-base font-normal'
            value={reason}
            maxLength={500}
            required
            onChange={event => setReason(event.target.value)}
            data-testid='field-service-reason'
          />
        </label>
      ) : null}
      <label className='flex flex-col gap-1 text-sm font-semibold'>
        Notes (optional)
        <textarea className='border-divider bg-background min-h-20 rounded-lg border px-3 py-2 text-base font-normal' value={notes} maxLength={2000} onChange={event => setNotes(event.target.value)} />
      </label>
      {error ? (
        <p role='alert' className='text-sm text-red-600'>
          {error}
        </p>
      ) : null}
      <div className='flex gap-3'>
        <button type='button' className='border-divider min-h-12 flex-1 rounded-lg border font-semibold' onClick={() => setOpen(false)} disabled={pending}>
          Cancel
        </button>
        <button
          type='submit'
          className={'min-h-12 flex-1 rounded-lg font-bold text-white ' + (outOfService ? 'bg-red-600 hover:bg-red-700' : 'bg-green-700 hover:bg-green-800')}
          disabled={pending}
          data-testid='field-service-submit'
        >
          {pending ? 'Saving…' : outOfService ? 'Mark out of service' : 'Return to service'}
        </button>
      </div>
    </form>
  )
}

export default FieldServiceStatusForm
