'use client'

import { useEffect, useRef, useState, useTransition } from 'react'

import { useRouter } from 'next/navigation'

import { saveFormSubmission } from '@/app/(back)/forms/submissionActions'
import FormRenderer from '@/components/forms/FormRenderer'
import { buildFieldFormSave, fieldSubmissionPath, hasAnswers, localDraftKey, readLocalDraft } from '@/lib/forgeFieldFormsRules'
import type { FormSchema } from '@/lib/forgeFormRules'

type Option = { id: string; label: string }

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
 * - **One save request:** each save is `buildFieldFormSave`'s plain object with the submission id chosen here, so F7
 *   can queue it.
 */
const FieldFormFiller = ({
  organizationId,
  userId,
  templateId,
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
  const [pending, startTransition] = useTransition()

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

  const startOver = () => {
    storage()?.removeItem(key)
    window.location.reload()
  }

  const save = (mode: 'draft' | 'submit') =>
    startTransition(async () => {
      setFormError(null)

      const result = await saveFormSubmission(
        buildFieldFormSave({ isNew, templateId, submissionId, assignmentId, rowVersion, answers, locationId, divisionId, mode })
      )

      if (!result.ok) {
        const map: Record<string, string> = {}

        for (const item of result.fieldErrors || []) if (!map[item.fieldId]) map[item.fieldId] = item.message

        setErrors(map)
        setFormError(result.error)

        const first = Object.keys(map)[0]

        if (first) document.getElementById(`form-field-${first}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' })

        return
      }

      setErrors({})
      dirty.current = false
      storage()?.removeItem(key)
      storage()?.removeItem(localDraftKey({ organizationId, userId, submissionId: result.id }))

      const target = fieldSubmissionPath(result.id) + (result.status === 'draft' ? '?saved=1' : '?sent=1')

      if (isNew || result.status !== 'draft') router.replace(target)
      else router.refresh()
    })

  const select = 'border-input bg-background h-12 w-full rounded-md border px-3 text-base'

  return (
    <div className='flex flex-col gap-4' data-field-form-filler={ready ? 'ready' : 'loading'}>
      {restoredAt ? (
        <div role='status' className='flex flex-wrap items-center gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900' data-testid='field-form-restored'>
          <span className='flex-1'>Restored the answers you hadn&apos;t saved ({timeOf(restoredAt)}).</span>
          <button type='button' onClick={startOver} className='min-h-11 font-semibold underline'>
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
          <FormRenderer schema={schema} answers={answers} onChange={changeAnswers} errors={errors} photoSubmissionId={submissionId} defaultSignerName={defaultSignerName} />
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
        <button type='button' disabled={pending} onClick={() => save('submit')} className='bg-primary min-h-12 flex-1 rounded-lg px-4 text-lg font-bold text-white disabled:opacity-60'>
          {pending ? 'Sending…' : 'Submit'}
        </button>
        <button
          type='button'
          disabled={pending}
          onClick={() => save('draft')}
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
