'use client'

import { useState, useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { toast } from '@repo/ui/utils/toast'

import { cancelJob, reprintJob } from '@/app/(back)/printing/printer-actions'

import { field } from './PrintingBits'

/** Port slice 32b: cancel a waiting job; reprint any job (a printed one needs a reason). */
const JobActions = ({
  job,
  printers,
  canCancel,
  needsReason
}: {
  job: { id: string; printer_id: string | null; copies: number }
  printers: { id: string; name: string }[]
  canCancel: boolean
  needsReason: boolean
}) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [reprinting, setReprinting] = useState(false)
  const [reason, setReason] = useState('')
  const [printerId, setPrinterId] = useState(printers.some(printer => printer.id === job.printer_id) ? (job.printer_id as string) : printers[0]?.id || '')
  const [copies, setCopies] = useState(String(job.copies))

  const run = (work: () => Promise<{ error?: string; message?: string; id?: string }>, goTo?: (id: string) => string) =>
    startTransition(async () => {
      const result = await work()

      if (result.error) return void toast('error', result.error)
      if (result.message) toast('success', result.message)
      setReprinting(false)
      if (goTo && result.id) router.push(goTo(result.id))
      else router.refresh()
    })

  return (
    <div className='flex flex-col gap-3'>
      <div className='flex flex-wrap gap-2'>
        {canCancel ? (
          <Button
            type='button'
            size='sm'
            variant='destructive'
            disabled={pending}
            data-cancel-job
            onClick={() => {
              const why = window.prompt('Cancel this print job? Say why (optional).', '')

              if (why === null) return
              run(() => cancelJob(job.id, why))
            }}
          >
            Cancel job
          </Button>
        ) : null}
        {printers.length ? (
          <Button type='button' size='sm' variant='outline' disabled={pending} onClick={() => setReprinting(!reprinting)} data-reprint-open>
            Reprint
          </Button>
        ) : null}
      </div>
      {reprinting ? (
        <form
          className='grid max-w-2xl gap-2 sm:grid-cols-3'
          onSubmit={event => {
            event.preventDefault()
            run(() => reprintJob(job.id, { reason, printerId, copies }), id => '/printing/jobs/' + id)
          }}
        >
          <label className='flex flex-col gap-1 text-sm sm:col-span-3'>
            Reason{needsReason ? '' : ' (optional)'}
            <input className={field} value={reason} required={needsReason} maxLength={1000} placeholder='Label damaged' onChange={event => setReason(event.target.value)} data-reprint-reason />
          </label>
          <label className='flex flex-col gap-1 text-sm'>
            Printer
            <select className={field} value={printerId} onChange={event => setPrinterId(event.target.value)} data-reprint-printer>
              {printers.map(printer => (
                <option key={printer.id} value={printer.id}>
                  {printer.name}
                </option>
              ))}
            </select>
          </label>
          <label className='flex flex-col gap-1 text-sm'>
            Copies
            <input className={field} type='number' min={1} max={100} value={copies} onChange={event => setCopies(event.target.value)} />
          </label>
          <div className='flex items-end'>
            <Button type='submit' size='sm' disabled={pending} data-reprint>
              Queue reprint
            </Button>
          </div>
        </form>
      ) : null}
    </div>
  )
}

export default JobActions
