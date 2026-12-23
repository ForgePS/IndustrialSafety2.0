'use client'

import { useEffect, useMemo, useState, useTransition } from 'react'

import Link from 'next/link'
import { TbCamera, TbCircleCheck, TbX } from 'react-icons/tb'

import { submitFieldReport } from '@/app/field/report/actions'
import OnlineOnly from '@/components/field/offline/OnlineOnly'
import QueuedNotice from '@/components/field/offline/QueuedNotice'
import { discard, newId, photoItem, queuedPhotos, sendPhotoNow, submitWork, unsentItems } from '@/lib/fieldOffline/client'
import { fieldReportHref, reportQueueable, scopeKey } from '@/lib/fieldOffline/rules'
import { fieldReportDefaults, fieldReportDraftKey, fieldReportFixKey, fieldReportSteps, localDateTime, missingRequired, type FieldReportKind } from '@/lib/forgeFieldRules'

type Field = {
  key: string
  label: string
  helpText: string | null
  placeholder: string | null
  fieldType: string
  sectionKey: string
  sectionLabel: string
  required: boolean
  readOnly: boolean
  sortOrder?: number
  lookupOptions: Array<{ key: string; label: string }>
}

type Option = { id: string; label: string }

const MAX_PHOTOS = 5

const readFix = (draftKey: string) => {
  try {
    return window.localStorage.getItem(fieldReportFixKey(draftKey))
  } catch {
    return null
  }
}

const inputClass = 'border-divider bg-background min-h-12 w-full rounded-lg border px-3 text-base font-normal'

/**
 * Field slice F3: a report as a guided form. The module's configured form, one section per step, with the location
 * (and division) from the Field app, "now" for dates, and the report type's presets. A draft is kept on the device
 * until the report is filed. Photos are taken on the last step and attached once the report exists. Hazards and
 * observations, with their photos, go through the offline queue (F7a); the other reports need a connection.
 */
const FieldReportRunner = ({
  kind,
  organizationId,
  userId,
  fields,
  locations,
  divisions,
  personnel,
  locationId
}: {
  kind: FieldReportKind
  organizationId: string
  userId: string
  fields: Field[]
  locations: Option[]
  divisions: Option[]
  personnel: Option[]
  locationId: string | null
}) => {
  const steps = useMemo(() => fieldReportSteps(fields, kind), [fields, kind])
  const draftKey = fieldReportDraftKey(organizationId, userId, kind.slug)

  const [values, setValues] = useState<Record<string, string | boolean>>(() =>
    fieldReportDefaults(fields, kind, { locationId: locations.some(option => option.id === locationId) ? locationId : locations.length === 1 ? locations[0].id : null, nowLocal: localDateTime(new Date()) })
  )

  const [restored, setRestored] = useState(false)
  const [touched, setTouched] = useState(false)
  const [step, setStep] = useState(0)
  const [missing, setMissing] = useState<string[]>([])
  const [photos, setPhotos] = useState<File[]>([])
  const [error, setError] = useState('')
  const [done, setDone] = useState<{ id: string; resourceType: string; message: string; photoErrors: number; photosWaiting: number } | null>(null)
  const [queuedId, setQueuedId] = useState<string | null>(null)
  const [recordId, setRecordId] = useState(newId)
  const [pending, start] = useTransition()
  const person = { organizationId, userId }
  const last = step === steps.length

  useEffect(() => {
    try {
      const saved = JSON.parse(window.localStorage.getItem(draftKey) || 'null')

      if (saved && typeof saved === 'object') {
        setValues(current => fieldReportDefaults(fields, kind, { locationId: String(current.location_id || '') || null, nowLocal: String(current.occurred_at || localDateTime(new Date())) }, saved))
        setRestored(true)
      }
    } catch {
      // A broken draft is ignored.
    }
  }, [draftKey, fields, kind])

  // Fixing a report the server refused: its photos come along, and the refused one goes once this is sent.
  const [fixes, setFixes] = useState<string | null>(null)

  useEffect(() => {
    const group = readFix(draftKey)

    if (!group) return
    setFixes(group)
    void queuedPhotos(scopeKey({ organizationId, userId }), group)
      .then(files => setPhotos(current => (current.length ? current : files)))
      .catch(() => {})
  }, [draftKey, organizationId, userId])

  useEffect(() => {
    // Only what the person entered is kept: opening a form doesn't leave a draft behind.
    if (done || !touched) return

    const timer = setTimeout(() => {
      try {
        window.localStorage.setItem(draftKey, JSON.stringify(values))
      } catch {
        // Storage full or blocked: the report still works, without a draft.
      }
    }, 400)

    return () => clearTimeout(timer)
  }, [draftKey, values, done, touched])

  const set = (key: string, value: string | boolean) => {
    setTouched(true)
    setValues(current => ({ ...current, [key]: value }))
    setMissing(current => current.filter(entry => entry !== key))
  }

  const next = () => {
    const gaps = missingRequired(steps[step].fields, values)

    setMissing(gaps)
    if (gaps.length) return
    setStep(current => current + 1)
    window.scrollTo({ top: 0 })
  }

  const startOver = () => {
    window.localStorage.removeItem(draftKey)
    window.localStorage.removeItem(fieldReportFixKey(draftKey))
    setFixes(null)
    setValues(fieldReportDefaults(fields, kind, { locationId, nowLocal: localDateTime(new Date()) }))
    setRestored(false)
    setStep(0)
    setRecordId(newId())
  }

  const send = () =>
    start(async () => {
      setError('')

      for (let index = 0; index < steps.length; index++) {
        const gaps = missingRequired(steps[index].fields, values)

        if (gaps.length) {
          setStep(index)
          setMissing(gaps)

          return
        }
      }

      // Date-times go as full timestamps, so the device's time zone is kept.
      const payload: Record<string, string | boolean | null> = { ...values }

      for (const field of fields) {
        if (field.fieldType === 'datetime' && values[field.key]) {
          const date = new Date(String(values[field.key]))

          if (!Number.isNaN(date.getTime())) payload[field.key] = date.toISOString()
        }
      }

      if (reportQueueable(kind.slug)) {
        const group = `report:${recordId}`
        const href = fieldReportHref(kind.slug)

        const outcome = await submitWork(person, [
          { kind: 'observation.report', group, label: kind.label, href, payload: { slug: kind.slug, values: payload, recordId } },
          ...(await Promise.all(photos.map(photo => photoItem(photo, { group, href, target: 'observation', targetId: recordId }))))
        ])

        if (outcome.status === 'failed') return setError(outcome.error)

        if (outcome.status === 'rejected') {
          // Still on screen, with its photos: the queue has nothing to hold.
          await discard(scopeKey(person), item => item.group === group).catch(() => {})

          return setError(outcome.error)
        }

        if (fixes) await discard(scopeKey(person), item => item.group === fixes).catch(() => {})
        window.localStorage.removeItem(draftKey)
        window.localStorage.removeItem(fieldReportFixKey(draftKey))
        window.scrollTo({ top: 0 })

        if (outcome.status === 'queued') setQueuedId(outcome.id)
        else {
          const left = (await unsentItems(person).catch(() => [])).filter(item => item.group === group)

          setDone({ id: recordId, resourceType: 'observation', message: outcome.result?.message || 'Report filed.', photoErrors: left.filter(item => item.state === 'rejected').length, photosWaiting: left.filter(item => item.state !== 'rejected').length })
        }

        return
      }

      const result = await submitFieldReport({ slug: kind.slug, values: payload }).catch(() => ({ error: 'No answer from the server, so this report may not have been filed. It is kept on this phone. Check your connection and My Work before sending it again.' }))

      if ('error' in result) {
        setError(result.error)

        return
      }

      let photoErrors = 0

      for (const photo of photos) if (!(await sendPhotoNow(person, photo, { target: result.resourceType, targetId: result.id }))) photoErrors++

      window.localStorage.removeItem(draftKey)
      setDone({ id: result.id, resourceType: result.resourceType, message: result.message, photoErrors, photosWaiting: 0 })
      window.scrollTo({ top: 0 })
    })

  if (queuedId) return <QueuedNotice person={person} id={queuedId} what='Your report' />

  if (done) {
    const anonymous = values.reporting_mode === 'anonymous'

    return (
      <div className='flex flex-col items-center gap-4 py-6 text-center' data-testid='field-report-done' data-record={done.id}>
        <TbCircleCheck className='text-6xl text-green-700' aria-hidden />
        <h2 className='text-textPrimary text-2xl font-extrabold'>Thank you</h2>
        <p className='text-textSecondary'>{done.message} Safety has it now.</p>
        {photos.length ? (
          <p className={done.photoErrors ? 'text-sm font-semibold text-red-700' : 'text-textSecondary text-sm'}>
            {done.photoErrors
              ? `${done.photoErrors} of ${photos.length} photos could not be attached.`
              : done.photosWaiting
                ? `${done.photosWaiting} of ${photos.length} photos still to send. They are kept on this phone until then.`
                : `${photos.length} ${photos.length === 1 ? 'photo' : 'photos'} attached.`}
          </p>
        ) : null}
        {!anonymous ? (
          <Link href={`/${done.resourceType === 'incident' ? 'incidents' : 'observations'}/${done.id}`} className='text-primary min-h-11 py-2 font-semibold'>
            View the report on the full site
          </Link>
        ) : null}
        <Link href='/field' className='bg-primary flex min-h-12 w-full items-center justify-center rounded-lg px-4 font-bold text-white'>
          Back to Home
        </Link>
      </div>
    )
  }

  const renderField = (field: Field) => {
    const id = `report-${field.key}`
    const value = values[field.key]
    const invalid = missing.includes(field.key)
    const common = { id, 'aria-invalid': invalid || undefined, disabled: pending }
    const options = field.fieldType === 'location' ? locations : field.fieldType === 'division' ? divisions : field.fieldType === 'person' ? personnel : null

    let control: React.ReactNode

    if (field.fieldType === 'checkbox' || field.fieldType === 'switch') {
      return (
        <label key={field.key} className='bg-backgroundPaper border-divider flex min-h-14 items-center gap-3 rounded-lg border px-4 font-semibold'>
          <input type='checkbox' className='size-6' checked={Boolean(value)} onChange={event => set(field.key, event.target.checked)} disabled={pending} />
          {field.label}
        </label>
      )
    }

    if (field.fieldType === 'select' && field.lookupOptions.length <= 4) {
      control = (
        <div className='grid grid-cols-2 gap-2' role='radiogroup' aria-labelledby={`${id}-label`}>
          {field.lookupOptions.map(option => (
            <button
              key={option.key}
              type='button'
              role='radio'
              aria-checked={value === option.key}
              className={'min-h-12 rounded-lg border-2 px-2 font-semibold ' + (value === option.key ? 'border-primary bg-primary text-white' : 'border-divider bg-backgroundPaper')}
              onClick={() => set(field.key, option.key)}
              disabled={pending}
            >
              {option.label}
            </button>
          ))}
        </div>
      )
    } else if (field.fieldType === 'select' || options) {
      const list = options ? options.map(option => ({ key: option.id, label: option.label })) : field.lookupOptions

      control = (
        <select {...common} className={inputClass} value={String(value || '')} onChange={event => set(field.key, event.target.value)}>
          <option value=''>{field.required ? 'Choose…' : 'None'}</option>
          {list.map(option => (
            <option key={option.key} value={option.key}>
              {option.label}
            </option>
          ))}
        </select>
      )
    } else if (field.fieldType === 'textarea') {
      control = <textarea {...common} className={inputClass + ' min-h-28 py-2'} placeholder={field.placeholder || undefined} value={String(value || '')} onChange={event => set(field.key, event.target.value)} />
    } else {
      const type = field.fieldType === 'datetime' ? 'datetime-local' : field.fieldType === 'date' ? 'date' : field.fieldType === 'time' ? 'time' : field.fieldType === 'number' ? 'number' : 'text'

      control = (
        <input
          {...common}
          type={type}
          className={inputClass}
          placeholder={(field.key === 'title' && kind.titleHint) || field.placeholder || undefined}
          value={String(value || '')}
          onChange={event => set(field.key, event.target.value)}
        />
      )
    }

    return (
      <div key={field.key} className='flex flex-col gap-1'>
        <label id={`${id}-label`} htmlFor={id} className='text-sm font-semibold'>
          {field.key === 'title' && kind.titleHint ? kind.titleHint : field.label}
          {field.required ? <span className='text-red-600'> *</span> : null}
        </label>
        {control}
        {field.helpText ? <p className='text-textSecondary text-xs'>{field.helpText}</p> : null}
        {invalid ? (
          <p role='alert' className='text-sm font-semibold text-red-600'>
            Required
          </p>
        ) : null}
      </div>
    )
  }

  const sendButton = (
    <button type='button' className='bg-primary min-h-12 w-full rounded-lg font-bold text-white disabled:opacity-60' onClick={send} disabled={pending} data-testid='field-report-send'>
      {pending ? 'Sending…' : 'Send report'}
    </button>
  )

  return (
    <div className='flex flex-col gap-5' data-testid='field-report-runner' data-step={step}>
      <ol className='flex gap-1' aria-label='Steps'>
        {[...steps, { key: 'send', label: 'Photos and send' }].map((entry, index) => (
          <li key={entry.key} className={'h-1.5 flex-1 rounded-full ' + (index <= step ? 'bg-primary' : 'bg-slate-200')} aria-current={index === step ? 'step' : undefined}>
            <span className='sr-only'>{entry.label}</span>
          </li>
        ))}
      </ol>

      {restored ? (
        <div className='flex items-center justify-between gap-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-900'>
          <span>Your unfinished report was restored.</span>
          <button type='button' className='min-h-11 font-semibold underline' onClick={startOver}>
            Start over
          </button>
        </div>
      ) : null}

      {!last ? (
        <section className='flex flex-col gap-4'>
          <h2 className='text-textPrimary text-lg font-bold'>{steps[step].label}</h2>
          {steps[step].fields.map(renderField)}
        </section>
      ) : (
        <section className='flex flex-col gap-4'>
          <h2 className='text-textPrimary text-lg font-bold'>Photos and send</h2>
          <p className='text-textSecondary text-sm'>Add up to {MAX_PHOTOS} photos if they help. Then send the report.</p>
          {photos.length ? (
            <ul className='flex flex-col gap-2'>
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
          {photos.length < MAX_PHOTOS ? (
            <label className='border-divider text-textPrimary inline-flex min-h-12 cursor-pointer items-center justify-center gap-2 rounded-lg border-2 border-dashed px-3 font-semibold'>
              <TbCamera className='text-xl' aria-hidden />
              Add photo
              <input
                type='file'
                accept='image/jpeg,image/png,image/webp'
                capture='environment'
                className='sr-only'
                data-testid='field-report-photo'
                onChange={event => {
                  const file = event.target.files?.[0]

                  if (file) setPhotos(current => [...current, file].slice(0, MAX_PHOTOS))
                  event.target.value = ''
                }}
              />
            </label>
          ) : null}
        </section>
      )}

      {error ? (
        <p role='alert' className='rounded-lg bg-red-50 p-3 text-sm font-semibold text-red-700'>
          {error}
        </p>
      ) : null}

      <div className='flex gap-3'>
        {step > 0 ? (
          <button type='button' className='border-divider min-h-12 flex-1 rounded-lg border font-semibold' onClick={() => setStep(current => current - 1)} disabled={pending}>
            Back
          </button>
        ) : null}
        {!last ? (
          <button type='button' className='bg-primary min-h-12 flex-[2] rounded-lg font-bold text-white' onClick={next} data-testid='field-report-next'>
            Next
          </button>
        ) : (
          <div className='flex-[2]'>{reportQueueable(kind.slug) ? sendButton : <OnlineOnly reason='incident'>{sendButton}</OnlineOnly>}</div>
        )}
      </div>
    </div>
  )
}

export default FieldReportRunner
