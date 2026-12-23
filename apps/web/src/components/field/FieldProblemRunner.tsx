'use client'

import { useEffect, useState, useTransition } from 'react'

import Link from 'next/link'
import { TbCamera, TbCircleCheck, TbX } from 'react-icons/tb'

import { useConnected } from '@/components/field/offline/hooks'
import { DefectOffline, KeepOpen, NotOutYet } from '@/components/field/offline/SafetyNotice'
import { FixNote, useQueuedForm } from '@/components/field/offline/useQueuedForm'
import { newId, photoItem, queuedPhotos, unsentItems } from '@/lib/fieldOffline/client'
import { FIELD_UNSENT_PATH, scopeKey, type OfflineScope } from '@/lib/fieldOffline/rules'
import type { IssueReportResult } from '@/lib/forgeScanIssueReport'
import {
  defaultIssueTitle,
  ISSUE_CATEGORIES,
  ISSUE_DESCRIPTION_MAX,
  ISSUE_PHOTO_MAX,
  ISSUE_PHOTO_MAX_BYTES,
  ISSUE_PHOTO_TYPES,
  ISSUE_PRIORITY_LABELS,
  ISSUE_REPORT_PRIORITIES,
  ISSUE_TITLE_MAX
} from '@/lib/forgeScanIssues'

const input = 'border-divider bg-background min-h-12 w-full rounded-lg border px-3 text-base font-normal'
const label = 'flex flex-col gap-1 text-sm font-semibold'

/** Phone cameras often go past the 5 MB these reports take: a larger photo is made smaller instead of refused. */
const fitPhoto = async (file: File): Promise<File | null> => {
  if (file.size <= ISSUE_PHOTO_MAX_BYTES) return file

  try {
    const image = await createImageBitmap(file)
    const scale = Math.min(1, 2400 / Math.max(image.width, image.height))
    const canvas = document.createElement('canvas')

    canvas.width = Math.round(image.width * scale)
    canvas.height = Math.round(image.height * scale)
    canvas.getContext('2d')?.drawImage(image, 0, 0, canvas.width, canvas.height)
    image.close()
    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.85))

    return blob && blob.size <= ISSUE_PHOTO_MAX_BYTES ? new File([blob], file.name.replace(/\.\w+$/, '') + '.jpg', { type: 'image/jpeg' }) : null
  } catch {
    return null
  }
}

type Values = { description: string; title: string; priority: string; category: string; immediateHazard: boolean; outOfService: boolean }

const EMPTY: Values = { description: '', title: '', priority: 'medium', category: '', immediateHazard: false, outOfService: false }

/**
 * Field slice F7b: a problem with a piece of equipment (slice 10's scan issue report), with its photos, through the
 * phone's queue. `assetId` for equipment picked from the list, `code` for a scanned QR code; without a connection the
 * phone can't always say what a code is on, so `name` may be missing.
 */
const FieldProblemRunner = ({
  organizationId,
  userId,
  assetId = null,
  code = null,
  name,
  noun = 'equipment',
  canMarkOutOfService
}: OfflineScope & { assetId?: string | null; code?: string | null; name: string | null; noun?: 'equipment' | 'vehicle'; canMarkOutOfService: boolean }) => {
  const person = { organizationId, userId }
  const { fix, send, waiting } = useQueuedForm(person, 'equipment.problem', 'Your report')
  const connected = useConnected()
  const [reportId, setReportId] = useState(newId)
  const [values, setValues] = useState<Values>(EMPTY)
  const [photos, setPhotos] = useState<File[]>([])
  const [error, setError] = useState('')
  const [done, setDone] = useState<(Extract<IssueReportResult, { ok: true }> & { photosWaiting: number }) | null>(null)
  const [pending, start] = useTransition()
  const set = (patch: Partial<Values>) => setValues(current => ({ ...current, ...patch }))

  useEffect(() => {
    if (!fix) return
    setValues({ ...EMPTY, ...fix.payload.values })
    void queuedPhotos(scopeKey({ organizationId, userId }), fix.group)
      .then(files => setPhotos(current => (current.length ? current : files)))
      .catch(() => {})
  }, [fix, organizationId, userId])

  const addPhoto = async (file: File | undefined) => {
    if (!file) return
    setError('')
    if (!(ISSUE_PHOTO_TYPES as readonly string[]).includes(file.type)) return setError('Use a JPG, PNG or WebP photo.')
    const fitted = await fitPhoto(file)

    if (!fitted) return setError('This photo is over 5 MB and could not be made smaller. Take a smaller one.')
    setPhotos(current => [...current, fitted].slice(0, ISSUE_PHOTO_MAX))
  }

  const submit = () =>
    start(async () => {
      setError('')
      if (!values.description.trim()) return setError('Describe the problem.')

      const group = `equipment-problem:${reportId}`
      const href = `/field/report/equipment?${code ? `code=${encodeURIComponent(code)}` : `asset=${assetId}`}`
      const outOfService = values.immediateHazard || (canMarkOutOfService && values.outOfService)

      const outcome = await send([
        {
          kind: 'equipment.problem',
          group,
          label: `Problem: ${values.title.trim() || name || 'scanned equipment'}`.slice(0, 200),
          href,
          payload: {
            reportId,
            assetId,
            code,
            values: { ...values, outOfService },
            photoCount: photos.length,
            unsafe: outOfService ? noun : null,
            entered: [name, values.description.trim()].filter(Boolean)
          }
        },
        ...(await Promise.all(photos.map(photo => photoItem(photo, { group, href, target: 'equipment_problem', targetId: reportId }))))
      ])

      if (!outcome) return

      if ('error' in outcome) {
        setReportId(newId())

        return setError(outcome.error)
      }

      const left = (await unsentItems(person).catch(() => [])).filter(item => item.group === group)

      setDone({ ...outcome.result, photosWaiting: left.length })
      window.scrollTo({ top: 0 })
    })

  if (waiting) return waiting

  if (done) {
    return (
      <div className='flex flex-col items-center gap-4 py-6 text-center' data-testid='field-problem-done' data-report={done.reportId} data-out-of-service={done.outOfService}>
        <TbCircleCheck className='text-6xl text-green-700' aria-hidden />
        <h2 className='text-textPrimary text-2xl font-extrabold'>Thank you</h2>
        <p className='text-textSecondary'>
          {done.actionNumber ? `Corrective Action ${done.actionNumber} was opened. ` : ''}The safety team has been told.
        </p>
        {done.outOfService ? <p className='w-full rounded-lg bg-red-700 p-4 font-bold text-white'>This {noun} is now marked OUT OF SERVICE. Do not use it until it is fixed and returned to service.</p> : null}
        {!done.outOfService && values.immediateHazard ? <NotOutYet state='rejected' what={noun} /> : null}
        {done.outOfServiceError ? <p className='w-full rounded-lg border-2 border-amber-500 p-3 font-semibold'>{done.outOfServiceError}</p> : null}
        {done.photosWaiting ? (
          <Link href={FIELD_UNSENT_PATH} className='text-primary min-h-11 py-2 font-semibold'>
            {done.photosWaiting === 1 ? '1 photo is' : `${done.photosWaiting} photos are`} still on this phone
          </Link>
        ) : null}
        <Link href='/field' className='bg-primary flex min-h-12 w-full items-center justify-center rounded-lg px-4 font-bold text-white'>
          Back to Home
        </Link>
      </div>
    )
  }

  return (
    <form
      className='flex flex-col gap-4'
      data-testid='field-problem-form'
      noValidate
      onSubmit={event => {
        event.preventDefault()
        submit()
      }}
    >
      <FixNote item={fix} />
      <KeepOpen what='this report' />

      <label className={label}>
        What is wrong?
        <textarea name='description' className={input + ' min-h-28 py-2'} rows={4} maxLength={ISSUE_DESCRIPTION_MAX} placeholder='Describe the problem and where it is.' value={values.description} onChange={event => set({ description: event.target.value })} />
      </label>

      <label className={label}>
        Short title (optional)
        <input name='title' className={input} maxLength={ISSUE_TITLE_MAX} placeholder={defaultIssueTitle(name || '')} value={values.title} onChange={event => set({ title: event.target.value })} />
      </label>

      <div className='grid gap-4 sm:grid-cols-2'>
        <label className={label}>
          How urgent?
          <select name='priority' className={input} value={values.priority} onChange={event => set({ priority: event.target.value })}>
            {ISSUE_REPORT_PRIORITIES.map(key => (
              <option key={key} value={key}>
                {ISSUE_PRIORITY_LABELS[key]}
              </option>
            ))}
          </select>
        </label>
        <label className={label}>
          Type of problem (optional)
          <select name='category' className={input} value={values.category} onChange={event => set({ category: event.target.value })}>
            <option value=''>Choose…</option>
            {ISSUE_CATEGORIES.map(item => (
              <option key={item.key} value={item.key}>
                {item.label}
              </option>
            ))}
          </select>
        </label>
      </div>

      <label className='bg-backgroundPaper flex min-h-14 items-start gap-3 rounded-lg border-2 border-amber-500 p-3'>
        <input type='checkbox' name='immediateHazard' className='mt-0.5 size-6 shrink-0' checked={values.immediateHazard} onChange={event => set({ immediateHazard: event.target.checked })} />
        <span>
          <span className='font-semibold'>This is an immediate hazard</span>
          <span className='text-textSecondary block text-sm'>Someone could get hurt now. Keep people away, stop using it and tell your supervisor.</span>
        </span>
      </label>

      {canMarkOutOfService ? (
        <label className='bg-backgroundPaper flex min-h-14 items-start gap-3 rounded-lg border-2 border-red-600 p-3'>
          <input
            type='checkbox'
            name='outOfService'
            className='mt-0.5 size-6 shrink-0'
            checked={values.immediateHazard || values.outOfService}
            disabled={values.immediateHazard || (!connected && !values.outOfService)}
            onChange={event => set({ outOfService: event.target.checked })}
          />
          <span>
            <span className='font-semibold'>Mark this {noun} out of service</span>
            <span className='text-textSecondary block text-sm'>
              {values.immediateHazard ? 'Done for an immediate hazard, when the report arrives.' : connected ? 'So nobody uses it until it is fixed.' : 'This needs a connection. Tag it out by hand now.'}
            </span>
          </span>
        </label>
      ) : null}

      <div className='flex flex-col gap-2'>
        <p className='text-sm font-semibold'>Photos (optional, up to {ISSUE_PHOTO_MAX})</p>
        {photos.length ? (
          <ul className='flex flex-col gap-2' data-testid='field-problem-photos'>
            {photos.map((photo, index) => (
              <li key={index} className='bg-backgroundPaper border-divider flex min-h-12 items-center justify-between gap-3 rounded-lg border px-3'>
                <span className='truncate text-sm'>{photo.name || `Photo ${index + 1}`}</span>
                <button type='button' aria-label='Remove photo' className='flex size-11 items-center justify-center' onClick={() => setPhotos(current => current.filter((_, i) => i !== index))}>
                  <TbX aria-hidden />
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        {photos.length < ISSUE_PHOTO_MAX ? (
          <label className='border-divider text-textPrimary inline-flex min-h-12 cursor-pointer items-center justify-center gap-2 rounded-lg border-2 border-dashed px-3 font-semibold'>
            <TbCamera className='text-xl' aria-hidden />
            Add photo
            <input
              type='file'
              accept={ISSUE_PHOTO_TYPES.join(',')}
              capture='environment'
              className='sr-only'
              data-testid='field-problem-photo'
              onChange={event => {
                void addPhoto(event.target.files?.[0])
                event.target.value = ''
              }}
            />
          </label>
        ) : null}
      </div>

      {values.immediateHazard || values.outOfService ? <DefectOffline what={noun} /> : null}
      {error ? (
        <p role='alert' className='rounded-lg border-2 border-red-600 p-3 text-sm font-semibold text-red-700' data-testid='field-problem-error'>
          {error}
        </p>
      ) : null}
      <button type='submit' className='bg-primary min-h-12 rounded-lg font-bold text-white disabled:opacity-60' disabled={pending} data-testid='field-problem-send'>
        {pending ? 'Sending…' : 'Send report'}
      </button>
    </form>
  )
}

export default FieldProblemRunner
