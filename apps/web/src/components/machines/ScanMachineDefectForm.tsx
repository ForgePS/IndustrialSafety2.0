'use client'

import { useState, useTransition } from 'react'

import Link from 'next/link'
import { Button } from '@repo/ui/components/ui/button'

type Result = { error?: string; message?: string; outOfService?: boolean }

const field = 'bg-background w-full rounded-md border px-3 py-3 text-base'

/**
 * Port slice 21 follow-up: report a machine defect from the machine's QR. A safeguard defect is always critical; a
 * critical defect takes the machine out of service (when the settings say so) until it is repaired.
 */
const ScanMachineDefectForm = ({
  safeguards,
  criticalOutOfService,
  submit,
  doneHref,
  doneLabel = 'Back to the scan menu',
  noun = 'machine'
}: {
  safeguards: { id: string; description: string }[]
  criticalOutOfService: boolean
  submit: (input: { label: string; description: string; critical: boolean; safeguardId: string | null }) => Promise<Result>
  doneHref: string

  /** Field slice F8a: the Field app goes back to the machine, not a scan menu. */
  doneLabel?: string

  /** F8a: crane defects use the same form (without safeguards). */
  noun?: 'machine' | 'crane'
}) => {
  const [pending, startTransition] = useTransition()
  const [safeguardId, setSafeguardId] = useState('')
  const [label, setLabel] = useState('')
  const [description, setDescription] = useState('')
  const [critical, setCritical] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState<Result | null>(null)
  const isCritical = critical || Boolean(safeguardId)

  if (done) {
    return (
      <div className='flex flex-col gap-4' data-scan-machine-defect-done>
        <p className={'rounded-lg border p-4 text-base font-semibold ' + (done.outOfService ? 'border-red-300 bg-red-50 text-red-800' : '')} role='status'>
          {done.message}
        </p>
        <Link href={doneHref} className='text-primary text-base font-semibold hover:underline'>
          {doneLabel}
        </Link>
      </div>
    )
  }

  const onSubmit = (event: React.FormEvent) => {
    event.preventDefault()
    setError(null)
    if (!safeguardId && !label.trim()) return setError('Say what is wrong (a short title).')
    if (!description.trim()) return setError('Describe the defect.')

    startTransition(async () => {
      const result = await submit({ label, description, critical: isCritical, safeguardId: safeguardId || null })

      if (result.error) setError(result.error)
      else setDone(result)
    })
  }

  return (
    <form className='flex flex-col gap-4' onSubmit={onSubmit} data-scan-machine-defect-form>
      {safeguards.length ? (
        <label className='flex flex-col gap-1 text-base font-medium'>
          Safeguard (if a safeguard is the problem)
          <select name='defectSafeguard' value={safeguardId} onChange={event => setSafeguardId(event.target.value)} className={field}>
            <option value=''>Not a safeguard</option>
            {safeguards.map(guard => (
              <option key={guard.id} value={guard.id}>
                {guard.description}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      {!safeguardId ? (
        <label className='flex flex-col gap-1 text-base font-medium'>
          What is wrong
          <input name='defectLabel' value={label} maxLength={300} onChange={event => setLabel(event.target.value)} placeholder='For example "Belt guard cracked"' className={field} />
        </label>
      ) : null}
      <label className='flex flex-col gap-1 text-base font-medium'>
        Describe the defect
        <textarea name='defectDescription' rows={4} value={description} maxLength={4000} onChange={event => setDescription(event.target.value)} className={field} />
      </label>
      <label className='flex items-center gap-3 text-base font-medium'>
        <input type='checkbox' name='defectCritical' className='size-5' checked={isCritical} disabled={Boolean(safeguardId)} onChange={event => setCritical(event.target.checked)} />
        Critical: a safety hazard{safeguardId ? ' (a safeguard defect always is)' : ''}
      </label>
      {isCritical && criticalOutOfService ? (
        <p className='text-sm text-red-700' data-scan-machine-defect-warning>
          Reporting this takes the {noun} out of service until the defect is repaired.
        </p>
      ) : null}
      {error ? (
        <p className='text-destructive text-sm font-semibold' role='alert' data-scan-machine-defect-error>
          {error}
        </p>
      ) : null}
      <Button type='submit' size='lg' disabled={pending} data-scan-machine-defect-submit>
        {pending ? 'Sending...' : 'Report defect'}
      </Button>
    </form>
  )
}

export default ScanMachineDefectForm
