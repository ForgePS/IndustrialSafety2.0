'use client'

import { useEffect, useRef, useState, useTransition } from 'react'

import Link from 'next/link'
import { useRouter } from 'next/navigation'

import { saveFormSubmission } from '@/app/(back)/forms/submissionActions'
import OfflineFormPhoto from '@/components/field/offline/OfflineFormPhoto'
import QueuedNotice from '@/components/field/offline/QueuedNotice'
import FormRenderer, { type FormPhotoStore } from '@/components/forms/FormRenderer'
import { discard, flush, newId, photoItem, submitWork, unsentItems } from '@/lib/fieldOffline/client'
import { scopeKey } from '@/lib/fieldOffline/rules'
import { appPath } from '@/lib/appPath'
import { buildFieldFormSave, fieldSubmissionPath, hasAnswers, localDraftKey, readLocalDraft } from '@/lib/forgeFieldFormsRules'
import type { FormSchema } from '@/lib/forgeFormRules'

type Option = { id: string; label: string }

const PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp']
const MAX_PHOTO_BYTES = 10 * 1024 * 1024
const DRAFT_OFFLINE = 'Saving a draft to finish on another device needs a connection. Your answers are kept on this phone, and Submit works without one.'

const timeOf = (iso: string) => new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })

const storage = () => {
  try {
    return typeof window === 'undefined' ? null : window.localStorage
  } catch {
    return null
  }
}

/**
 * Field slice F5: fill a form on a phone. The full site's renderer (every S9 field type), with the answers kept on the
 * phone as they're typed, and Save draft / Submit through the full site's save action.
 *
 * - **Kept on the phone:** every change is written to local storage, per company, person and form. Reopening the form
 *   brings the answers back until they're saved; a saved draft newer than the phone's copy wins.
 * - **One save request:** each save is `buildFieldFormSave`'s plain object with the submission id chosen here. Submit
 *   goes through the offline queue (F7a), so it is on the phone before it is sent and arrives once; photos go the same
 *   way as they are added. Save draft is for finishing on another device, so it needs a connection.
 */
const FieldFormFiller = ({
  organizationId,
  userId,
  templateId,
  templateVersionId = null,
  title,
  submissionId: initialSubmissionId,
  isNew,
  schema,
  initialAnswers,
  rowVersion,
  serverUpdatedAt,
  locations,
  divisions,
  initialLocationId,
  initialDivisionId,
  defaultSignerName,
  assignmentId
}: {
  organizationId: string
  userId: string
  templateId: string | null

  /** The version on screen, for a new submission: a queued form is checked against it even if a newer one is published. */
  templateVersionId?: string | null
  title: string
  submissionId: string
  isNew: boolean
  schema: FormSchema
  initialAnswers: Record<string, unknown>
  rowVersion: number | null
  serverUpdatedAt: string | null
  locations: Option[]
  divisions: Option[]
  initialLocationId: string | null
  initialDivisionId: string | null
  defaultSignerName: string
  assignmentId: string | null
}) => {
  const router = useRouter()
  const [submissionId, setSubmissionId] = useState(initialSubmissionId)
  const [answers, setAnswers] = useState<Record<string, unknown>>(initialAnswers)
  const [locationId, setLocationId] = useState(initialLocationId || '')
  const [divisionId, setDivisionId] = useState(initialDivisionId || '')
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [formError, setFormError] = useState<string | null>(null)
  const [restoredAt, setRestoredAt] = useState<string | null>(null)
  const [keptAt, setKeptAt] = useState<string | null>(null)
  const [queuedId, setQueuedId] = useState<string | null>(null)
  const [pending, startTransition] = useTransition()
  const person = { organizationId, userId }
  const group = `form:${submissionId}`

  // True once the phone's copy has been checked (and the page is interactive).
  const [ready, setReady] = useState(false)

  // Only answers changed here (or brought back) are kept; an untouched saved draft is already on the server.
  const dirty = useRef(false)
  const key = localDraftKey({ organizationId, userId, templateId: isNew ? templateId : null, submissionId: isNew ? null : initialSubmissionId })

  // Bring back what was typed on this phone and not yet saved.
  useEffect(() => {
    const kept = readLocalDraft(storage()?.getItem(key), new Date(), isNew ? null : serverUpdatedAt)

    if (kept) {
      setAnswers(kept.answers)
      setLocationId(kept.locationId || initialLocationId || '')
      setDivisionId(kept.divisionId || initialDivisionId || '')
      if (isNew) setSubmissionId(kept.submissionId)
      setRestoredAt(kept.savedAt)
      dirty.current = true
    }

    setReady(true)

    // Once, on open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Keep every change on the phone, a moment after typing stops.
  useEffect(() => {
    if (!dirty.current) return

    const timer = setTimeout(() => {
      const store = storage()

      if (!store) return

      if (!hasAnswers(answers) && !locationId && !divisionId) {
        store.removeItem(key)

        return
      }

      const savedAt = new Date().toISOString()

      try {
        store.setItem(key, JSON.stringify({ v: 1, submissionId, answers, locationId: locationId || null, divisionId: divisionId || null, savedAt }))
        setKeptAt(savedAt)
      } catch {
        // Storage full or blocked (private browsing): the form still works, it just isn't kept.
        setKeptAt(null)
      }
    }, 600)

    return () => clearTimeout(timer)
  }, [answers, locationId, divisionId, submissionId, key])

  const change =
    <T,>(set: (value: T) => void) =>
    (value: T) => {
      dirty.current = true
      set(value)
    }

  // The renderer also reports changes that change nothing (the signature pad clears itself when it mounts or is
  // resized); those don't count as typing.
  const latest = useRef(answers)

  latest.current = answers

  const changeAnswers = (next: Record<string, unknown>) => {
    if (JSON.stringify(next) === JSON.stringify(latest.current)) return

    latest.current = next
    change(setAnswers)(next)
  }

  const startOver = async () => {
    storage()?.removeItem(key)

    // Photos of these answers that haven't been sent have nothing to belong to.
    await discard(scopeKey(person), item => item.group === group && item.kind === 'photo').catch(() => {})
    window.location.reload()
  }

  const here = () => window.location.pathname.slice(appPath('').length) + window.location.search

  const photoStore: FormPhotoStore = {
    add: async file => {
      if (!PHOTO_TYPES.includes(file.type)) return { error: 'Photos must be JPEG, PNG or WebP.' }
      if (file.size > MAX_PHOTO_BYTES) return { error: 'Each photo must be under 10 MB.' }

      const id = newId()
      const outcome = await submitWork(person, [await photoItem(file, { id, group, href: here(), target: 'form_submission', targetId: submissionId })])

      if (outcome.status === 'failed') return { error: outcome.error }
      if (outcome.status !== 'rejected') return { id }

      await discard(scopeKey(person), item => item.id === id).catch(() => {})

      return { error: outcome.error }
    },
    remove: id => void discard(scopeKey(person), item => item.id === id).catch(() => {}),
    show: photo => <OfflineFormPhoto {...photo} />
  }

  const refuse = (error: string, fieldErrors: Array<{ fieldId: string; message: string }> = []) => {
    const map: Record<string, string> = {}

    for (const item of fieldErrors) if (!map[item.fieldId]) map[item.fieldId] = item.message

    setErrors(map)
    setFormError(error)

    const first = Object.keys(map)[0]

    if (first) document.getElementById(`form-field-${first}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' })
  }

  const finished = (id?: string) => {
    setErrors({})
    dirty.current = false
    storage()?.removeItem(key)
    if (id) storage()?.removeItem(localDraftKey({ organizationId, userId, submissionId: id }))
  }

  const build = (mode: 'draft' | 'submit') => buildFieldFormSave({ isNew, templateId, templateVersionId, submissionId, assignmentId, rowVersion, answers, locationId, divisionId, mode })

  const submit = () =>
    startTransition(async () => {
      setFormError(null)

      // An earlier try that was refused: this replaces it.
      await discard(scopeKey(person), item => item.group === group && item.kind === 'form.submit' && item.state === 'rejected').catch(() => {})

      const outcome = await submitWork(person, [{ kind: 'form.submit', group, label: title, href: here(), payload: build('submit') }])

      if (outcome.status === 'failed') return refuse(outcome.error)

      if (outcome.status === 'rejected') {
        // Still on screen, and kept as a draft on this phone: the queue has nothing to hold.
        await discard(scopeKey(person), item => item.id === outcome.id).catch(() => {})

        return refuse(outcome.error, outcome.detail?.fieldErrors)
      }

      finished(submissionId)
      if (outcome.status === 'queued') setQueuedId(outcome.id)
      else router.replace(fieldSubmissionPath(submissionId) + '?sent=1')
      window.scrollTo({ top: 0 })
    })

  const saveDraft = () =>
    startTransition(async () => {
      setFormError(null)

      try {
        // The draft names its photos, so they go first.
        await flush(scopeKey(person)).catch(() => {})
        if ((await unsentItems(person).catch(() => [])).some(item => item.group === group)) return refuse(DRAFT_OFFLINE)

        const result = await saveFormSubmission(build('draft'))

        if (!result.ok) return refuse(result.error, result.fieldErrors)

        finished(result.id)
        if (isNew) router.replace(fieldSubmissionPath(result.id) + '?saved=1')
        else router.refresh()
      } catch {
        refuse(DRAFT_OFFLINE)
      }
    })

  if (queuedId) {
    return (
      <QueuedNotice
        person={person}
        id={queuedId}
        what={`“${title}”`}
        sent={
          <Link href={fieldSubmissionPath(submissionId)} className='text-primary min-h-11 py-2 font-semibold'>
            Open it
          </Link>
        }
      />
    )
  }

  const select = 'border-input bg-background h-12 w-full rounded-md border px-3 text-base'

  return (
    <div className='flex flex-col gap-4' data-field-form-filler={ready ? 'ready' : 'loading'}>
      {restoredAt ? (
        <div role='status' className='flex flex-wrap items-center gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900' data-testid='field-form-restored'>
          <span className='flex-1'>Restored the answers you hadn&apos;t saved ({timeOf(restoredAt)}).</span>
          <button type='button' onClick={() => void startOver()} className='min-h-11 font-semibold underline'>
            Start over
          </button>
        </div>
      ) : null}

      {locations.length || divisions.length ? (
        <div className='bg-backgroundPaper border-divider grid gap-3 rounded-lg border p-4 sm:grid-cols-2'>
          {locations.length ? (
            <label className='flex flex-col gap-1 text-sm font-semibold'>
              Location
              <select id='form-location' value={locationId} onChange={event => change(setLocationId)(event.target.value)} className={select}>
                <option value=''>From the employee, or none</option>
                {locations.map(item => (
                  <option key={item.id} value={item.id}>
                    {item.label}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          {divisions.length ? (
            <label className='flex flex-col gap-1 text-sm font-semibold'>
              Division
              <select id='form-division' value={divisionId} onChange={event => change(setDivisionId)(event.target.value)} className={select}>
                <option value=''>From the employee, or none</option>
                {divisions.map(item => (
                  <option key={item.id} value={item.id}>
                    {item.label}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
        </div>
      ) : null}

      <div className='bg-backgroundPaper border-divider rounded-lg border p-4 [&_input]:min-h-11 [&_input]:text-base [&_select]:min-h-11 [&_textarea]:text-base'>
        {/* Mounted once the phone's copy is applied, so the renderer starts from the restored answers. */}
        {ready ? (
          <FormRenderer schema={schema} answers={answers} onChange={changeAnswers} errors={errors} photoSubmissionId={submissionId} photoStore={photoStore} defaultSignerName={defaultSignerName} />
        ) : (
          <p className='text-textSecondary py-6 text-center text-sm'>Loading the form…</p>
        )}
      </div>

      {formError ? (
        <p className='rounded-lg bg-red-50 p-3 text-sm font-semibold text-red-700' role='alert' data-form-error>
          {formError}
        </p>
      ) : null}

      <div className='flex flex-col gap-2 sm:flex-row-reverse'>
        <button type='button' disabled={pending} onClick={submit} className='bg-primary min-h-12 flex-1 rounded-lg px-4 text-lg font-bold text-white disabled:opacity-60'>
          {pending ? 'Sending…' : 'Submit'}
        </button>
        <button
          type='button'
          disabled={pending}
          onClick={saveDraft}
          className='border-divider bg-backgroundPaper text-textPrimary min-h-12 flex-1 rounded-lg border px-4 font-semibold disabled:opacity-60'
        >
          Save draft
        </button>
      </div>
      <p className='text-textSecondary text-center text-xs' aria-live='polite' data-testid='field-form-kept'>
        {keptAt ? `Kept on this phone at ${timeOf(keptAt)}. Save a draft to finish it on another device.` : 'Your answers are kept on this phone as you type.'}
      </p>
    </div>
  )
}

export default FieldFormFiller
