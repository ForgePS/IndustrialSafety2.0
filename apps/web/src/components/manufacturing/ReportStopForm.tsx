'use client'

import { useState, useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { toast } from '@repo/ui/utils/toast'

import { reportStop } from '@/app/(back)/manufacturing/actions'
import type { StopValues } from '@/app/(back)/manufacturing/shared'
import { scanReportStop } from '@/app/scan/[token]/manufacturing/actions'
import { field, uploadStopPhoto } from '@/components/manufacturing/MfgActionButtons'
import { HOLDING_STOP_CATEGORIES, STOP_CATEGORY_LABELS, stopHoldsLine } from '@/lib/forgeManufacturingRules'
import type { StopCategory } from '@/lib/forgeManufacturingRules'

/** The browser's local time as a datetime-local value. */
const localNow = () => {
  const now = new Date()

  return new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
}

/**
 * Port slice 25: report a safety stop, from the line page or the line's QR code (scanToken). Injury, a bypassed guard
 * and fire or smoke always hold the line until a manager releases it; otherwise the person stopping chooses. Someone
 * reporting without a login gives their name (needsName).
 */
const ReportStopForm = ({
  lineId,
  machines,
  uploadUrl,
  doneHref,
  scanToken,
  needsName = false,
  submit
}: {
  lineId: string
  machines: { asset_id: string; label: string; station: string | null }[]
  uploadUrl: string | null
  doneHref: string
  scanToken?: string
  needsName?: boolean

  /** Field slice F8a: the Field app sends through its own connection check; same server action. */
  submit?: (input: StopValues) => Promise<{ error?: string; message?: string; id?: string; result?: string }>
}) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [uploading, setUploading] = useState(false)
  const [values, setValues] = useState({ category: '', description: '', station: '', asset_id: '', injury: false, holds_line: false, occurred_at: localNow(), stopped_by_name: '' })
  const [photos, setPhotos] = useState<string[]>([])
  const set = (key: keyof typeof values) => (event: { target: { value: string } }) => setValues(current => ({ ...current, [key]: event.target.value }))
  const category = values.category as StopCategory
  const forced = values.injury || category === 'injury' || HOLDING_STOP_CATEGORIES.includes(category)
  const holds = values.category ? stopHoldsLine(category, values.injury || category === 'injury', values.holds_line) : false

  return (
    <form
      className='flex max-w-3xl flex-col gap-4'
      data-report-stop-form
      onSubmit={event => {
        event.preventDefault()
        if (!values.category) return void toast('error', 'Choose why the line was stopped.')
        if (values.description.trim().length < 3) return void toast('error', 'Say what happened.')
        if (needsName && !values.stopped_by_name.trim()) return void toast('error', 'Give your name.')
        startTransition(async () => {
          const input = { ...values, occurred_at: values.occurred_at ? new Date(values.occurred_at).toISOString() : '', photo_paths: photos }
          const result = submit ? await submit(input) : scanToken ? await scanReportStop(scanToken, input) : await reportStop(lineId, input)

          if (result.error) return void toast('error', result.error)
          toast('success', result.message || 'Safety stop reported.')
          router.push(doneHref.replace('{id}', result.id || ''))
          router.refresh()
        })
      }}
    >
      {needsName ? (
        <label className='flex flex-col gap-1 text-sm font-medium'>
          Your name
          <input name='stopped_by_name' value={values.stopped_by_name} maxLength={200} onChange={set('stopped_by_name')} className={field} />
        </label>
      ) : null}
      <div className='grid gap-4 md:grid-cols-2'>
        <label className='flex flex-col gap-1 text-sm font-medium'>
          Why the line was stopped
          <select name='category' value={values.category} onChange={set('category')} className={field}>
            <option value=''>Choose</option>
            {Object.entries(STOP_CATEGORY_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label className='flex flex-col gap-1 text-sm font-medium'>
          When
          <input name='occurred_at' type='datetime-local' value={values.occurred_at} onChange={set('occurred_at')} className={field} />
        </label>
        <label className='flex flex-col gap-1 text-sm font-medium'>
          Machine
          <select
            name='asset_id'
            value={values.asset_id}
            onChange={event => {
              const machine = machines.find(item => item.asset_id === event.target.value)

              setValues(current => ({ ...current, asset_id: event.target.value, station: current.station || machine?.station || '' }))
            }}
            className={field}
          >
            <option value=''>Not one machine</option>
            {machines.map(machine => (
              <option key={machine.asset_id} value={machine.asset_id}>
                {machine.label}
              </option>
            ))}
          </select>
        </label>
        <label className='flex flex-col gap-1 text-sm font-medium'>
          Station
          <input name='station' value={values.station} maxLength={120} onChange={set('station')} className={field} />
        </label>
      </div>
      <label className='flex flex-col gap-1 text-sm font-medium'>
        What happened
        <textarea name='description' rows={3} value={values.description} maxLength={4000} onChange={set('description')} className={field} />
      </label>
      <label className='flex items-center gap-2 text-sm'>
        <input type='checkbox' name='injury' checked={values.injury || category === 'injury'} disabled={category === 'injury'} onChange={event => setValues(current => ({ ...current, injury: event.target.checked }))} />
        Someone was hurt
      </label>
      <label className='flex items-center gap-2 text-sm'>
        <input type='checkbox' name='holds_line' checked={forced || values.holds_line} disabled={forced} onChange={event => setValues(current => ({ ...current, holds_line: event.target.checked }))} />
        Keep the line on safety hold until a manager releases it
      </label>
      {holds ? (
        <p className='text-error text-sm' data-stop-holds>
          The line goes on safety hold. It can only restart once a manager releases it.
        </p>
      ) : null}
      {uploadUrl ? (
        <div className='flex flex-wrap items-center gap-3 text-sm'>
          <label className='font-medium'>
            Photos{' '}
            <input
              type='file'
              accept='image/jpeg,image/png,image/webp'
              name='stop_photo'
              disabled={uploading || photos.length >= 10}
              onChange={async event => {
                const file = event.target.files?.[0]

                event.target.value = ''
                if (!file) return
                setUploading(true)

                try {
                  const path = await uploadStopPhoto(uploadUrl, file)

                  setPhotos(current => [...current, path])
                } catch (error) {
                  toast('error', error instanceof Error ? error.message : 'Unable to upload the photo.')
                } finally {
                  setUploading(false)
                }
              }}
            />
          </label>
          <span className='text-textSecondary' data-stop-photos={photos.length}>
            {uploading ? 'Uploading...' : `${photos.length} photo${photos.length === 1 ? '' : 's'}`}
          </span>
        </div>
      ) : null}
      <div>
        <Button type='submit' variant='destructive' disabled={pending || uploading} data-report-stop-save>
          {pending ? 'Sending...' : 'Report safety stop'}
        </Button>
      </div>
    </form>
  )
}

export default ReportStopForm
