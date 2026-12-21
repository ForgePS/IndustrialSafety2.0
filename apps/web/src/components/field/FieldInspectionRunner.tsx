'use client'

import { useMemo, useRef, useState, useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { TbCamera, TbCheck, TbCloudUpload } from 'react-icons/tb'

import SignaturePad from '@/components/common/SignaturePad'
import { completeFieldInspection, saveFieldInspectionAnswer } from '@/app/field/inspections/actions'
import type { ScanAnswer } from '@/lib/forgeScanInspectionRules'
import { SCAN_CHOICE_OPTIONS, answerNeedsNotes, validateScanAnswers } from '@/lib/forgeScanInspectionRules'

type RunnerItem = {
  id: string
  section_label: string | null
  prompt: string
  guidance: string | null
  response_type: string
  is_required: boolean
  finding_on: string[]
  response_value: string | null
  notes: string | null
}

const choiceClass = (selected: boolean, value: string) => {
  if (!selected) return 'border-divider bg-backgroundPaper text-textPrimary'
  if (value === 'fail' || value === 'no') return 'border-red-600 bg-red-600 text-white'
  if (value === 'na') return 'border-slate-600 bg-slate-600 text-white'

  return 'border-green-700 bg-green-700 text-white'
}

/** "Checklist photo [<item id>]: <prompt>", read back by the server (forgeFieldInspections). */
const photoDescription = (item: RunnerItem) => `Checklist photo [${item.id}]: ${item.prompt}`.slice(0, 500)

/**
 * Field slice F3: the inspection runner. One card per question in a scrolling list, grouped by section. Each answer
 * saves as it is given; an answer that raises a finding needs a note and can be flagged critical; photos attach to
 * the question; the inspector signs, then Complete re-checks everything on the server.
 */
const FieldInspectionRunner = ({
  inspectionId,
  items,
  photos,
  canUploadPhotos,
  canComplete,
  needsSignature,
  basePath
}: {
  basePath: string
  inspectionId: string
  items: RunnerItem[]
  photos: Array<{ id: string; itemId: string | null; fileName: string }>
  canUploadPhotos: boolean
  canComplete: boolean
  needsSignature: boolean
}) => {
  const router = useRouter()
  const [answers, setAnswers] = useState<Record<string, ScanAnswer>>(() => Object.fromEntries(items.map(item => [item.id, { value: item.response_value, notes: item.notes }])))
  const [critical, setCritical] = useState<Record<string, boolean>>({})
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [saving, setSaving] = useState<Record<string, 'saving' | 'saved' | 'error'>>({})

  const [uploads, setUploads] = useState<Record<string, number>>(() => {
    const counts: Record<string, number> = {}

    for (const photo of photos) if (photo.itemId) counts[photo.itemId] = (counts[photo.itemId] || 0) + 1

    return counts
  })

  const [uploading, setUploading] = useState<string | null>(null)
  const [signature, setSignature] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [pending, start] = useTransition()
  const noteTimers = useRef<Record<string, ReturnType<typeof setTimeout>>>({})

  const answered = items.filter(item => String(answers[item.id]?.value || '').trim()).length

  const sections = useMemo(() => {
    const list: Array<{ label: string; items: RunnerItem[] }> = []

    for (const item of items) {
      const label = item.section_label || ''
      const last = list[list.length - 1]

      if (last && last.label === label) last.items.push(item)
      else list.push({ label, items: [item] })
    }

    return list
  }, [items])

  const save = async (itemId: string, answer: ScanAnswer) => {
    setSaving(current => ({ ...current, [itemId]: 'saving' }))
    const result = await saveFieldInspectionAnswer({ inspectionId, itemId, value: answer.value || '', notes: answer.notes || '' })

    setSaving(current => ({ ...current, [itemId]: 'error' in result ? 'error' : 'saved' }))
    if ('error' in result) setErrors(current => ({ ...current, [itemId]: result.error }))
  }

  const setAnswer = (item: RunnerItem, patch: Partial<ScanAnswer>, delay = 0) => {
    const next = { ...answers[item.id], ...patch }

    setAnswers(current => ({ ...current, [item.id]: next }))
    setErrors(current => {
      const rest = { ...current }

      delete rest[item.id]

      return rest
    })

    clearTimeout(noteTimers.current[item.id])
    noteTimers.current[item.id] = setTimeout(() => void save(item.id, next), delay)
  }

  const uploadPhoto = async (item: RunnerItem, file: File | undefined) => {
    if (!file) return
    setUploading(item.id)

    const body = new FormData()

    body.set('file', file)
    body.set('resourceType', 'inspection')
    body.set('resourceId', inspectionId)
    body.set('evidenceType', 'photo')
    body.set('description', photoDescription(item))

    try {
      const response = await fetch(`${basePath}/api/evidence/upload`, { method: 'POST', body })
      const json = await response.json().catch(() => ({}))

      if (!response.ok) setErrors(current => ({ ...current, [item.id]: json.error || 'Unable to upload the photo.' }))
      else setUploads(current => ({ ...current, [item.id]: (current[item.id] || 0) + 1 }))
    } finally {
      setUploading(null)
    }
  }

  const complete = () =>
    start(async () => {
      setMessage(null)
      const local = validateScanAnswers(items, answers)

      if (Object.keys(local).length) {
        setErrors(local)
        setMessage(`${Object.keys(local).length} item(s) need attention before you can finish.`)
        document.querySelector(`[data-item="${Object.keys(local)[0]}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'center' })

        return
      }

      if (needsSignature && !signature) {
        setMessage('Sign before completing.')

        return
      }

      const result = await completeFieldInspection({
        inspectionId,
        answers,
        critical: Object.entries(critical)
          .filter(([, on]) => on)
          .map(([id]) => id),
        signature
      })

      if ('error' in result) {
        setErrors(result.itemErrors || {})
        setMessage(result.error)

        return
      }

      router.refresh()
    })

  return (
    <div className='flex flex-col gap-5' data-testid='field-inspection-runner'>
      <div className='bg-backgroundPaper border-divider sticky top-[calc(3.75rem+env(safe-area-inset-top))] z-30 rounded-lg border p-3 shadow-sm'>
        <div className='flex items-center justify-between text-sm font-semibold'>
          <span data-testid='field-inspection-progress'>
            {answered} of {items.length} answered
          </span>
          <span className='text-textSecondary text-xs'>Answers save as you go</span>
        </div>
        <div className='mt-2 h-2 overflow-hidden rounded-full bg-slate-200' aria-hidden>
          <div className='bg-primary h-full' style={{ width: `${items.length ? Math.round((answered / items.length) * 100) : 0}%` }} />
        </div>
      </div>

      {sections.map((section, index) => (
        <section key={index} className='flex flex-col gap-3'>
          {section.label ? <h2 className='text-textPrimary text-lg font-bold'>{section.label}</h2> : null}
          {section.items.map(item => {
            const answer = answers[item.id] || { value: null, notes: null }
            const choices = SCAN_CHOICE_OPTIONS[item.response_type as 'pass_fail_na' | 'yes_no_na']
            const finding = answerNeedsNotes(item, answer.value)
            const state = saving[item.id]

            return (
              <div
                key={item.id}
                data-item={item.id}
                className={'bg-backgroundPaper flex flex-col gap-3 rounded-lg border p-4 ' + (errors[item.id] ? 'border-red-600' : finding ? 'border-amber-500' : 'border-divider')}
              >
                <div>
                  <p className='text-textPrimary font-semibold'>
                    {item.prompt}
                    {item.is_required ? <span className='text-red-600'> *</span> : null}
                  </p>
                  {item.guidance ? <p className='text-textSecondary mt-1 text-sm'>{item.guidance}</p> : null}
                </div>

                {choices ? (
                  <div className='grid grid-cols-3 gap-2' role='radiogroup' aria-label={item.prompt}>
                    {choices.map(option => (
                      <button
                        key={option.value}
                        type='button'
                        role='radio'
                        aria-checked={answer.value === option.value}
                        className={'min-h-12 rounded-lg border-2 font-bold ' + choiceClass(answer.value === option.value, option.value)}
                        onClick={() => setAnswer(item, { value: option.value })}
                      >
                        {option.label}
                      </button>
                    ))}
                  </div>
                ) : (
                  <input
                    className='border-divider bg-background min-h-12 rounded-lg border px-3 text-base'
                    inputMode={item.response_type === 'number' ? 'decimal' : undefined}
                    aria-label={item.prompt}
                    value={answer.value || ''}
                    onChange={event => setAnswer(item, { value: event.target.value }, 700)}
                  />
                )}

                {finding || answer.notes ? (
                  <label className='flex flex-col gap-1 text-sm font-semibold'>
                    {finding ? 'What is wrong? (required)' : 'Notes'}
                    <textarea
                      className='border-divider bg-background min-h-20 rounded-lg border px-3 py-2 text-base font-normal'
                      value={answer.notes || ''}
                      maxLength={2000}
                      onChange={event => setAnswer(item, { notes: event.target.value }, 700)}
                      data-testid='field-inspection-note'
                    />
                  </label>
                ) : (
                  <button type='button' className='text-primary self-start text-sm font-semibold' onClick={() => setAnswers(current => ({ ...current, [item.id]: { ...answer, notes: ' ' } }))}>
                    Add a note
                  </button>
                )}

                {finding ? (
                  <label className='flex min-h-11 items-center gap-3 text-sm font-semibold text-red-700'>
                    <input type='checkbox' className='size-5' checked={Boolean(critical[item.id])} onChange={event => setCritical(current => ({ ...current, [item.id]: event.target.checked }))} />
                    Critical: stop work until it is fixed
                  </label>
                ) : null}

                <div className='flex items-center justify-between gap-3'>
                  {canUploadPhotos ? (
                    <label className='border-divider text-textPrimary inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border px-3 text-sm font-semibold'>
                      <TbCamera className='text-lg' aria-hidden />
                      {uploading === item.id ? 'Uploading…' : uploads[item.id] ? `Photos (${uploads[item.id]})` : 'Add photo'}
                      <input
                        type='file'
                        accept='image/*'
                        capture='environment'
                        className='sr-only'
                        disabled={uploading !== null}
                        onChange={event => {
                          void uploadPhoto(item, event.target.files?.[0])
                          event.target.value = ''
                        }}
                      />
                    </label>
                  ) : (
                    <span />
                  )}
                  <span className='text-textSecondary flex items-center gap-1 text-xs' aria-live='polite'>
                    {state === 'saving' ? (
                      <>
                        <TbCloudUpload aria-hidden /> Saving
                      </>
                    ) : state === 'saved' ? (
                      <>
                        <TbCheck aria-hidden /> Saved
                      </>
                    ) : null}
                  </span>
                </div>

                {errors[item.id] ? (
                  <p role='alert' className='text-sm font-semibold text-red-600'>
                    {errors[item.id]}
                  </p>
                ) : null}
              </div>
            )
          })}
        </section>
      ))}

      {canComplete ? (
        <div className='flex flex-col gap-3'>
          {needsSignature ? (
            <div className='bg-backgroundPaper border-divider rounded-lg border p-4' data-testid='field-inspection-signature'>
              <SignaturePad label='Inspector signature' onChange={setSignature} disabled={pending} />
            </div>
          ) : null}
          {message ? (
            <p role='alert' className='rounded-lg bg-red-50 p-3 text-sm font-semibold text-red-700'>
              {message}
            </p>
          ) : null}
          <button type='button' className='bg-primary min-h-14 rounded-lg px-4 text-lg font-bold text-white disabled:opacity-60' disabled={pending} onClick={complete} data-testid='field-inspection-complete'>
            {pending ? 'Completing…' : 'Complete inspection'}
          </button>
        </div>
      ) : (
        <p className='text-textSecondary text-sm'>Your answers are saved. Someone with permission to submit inspections completes it.</p>
      )}
    </div>
  )
}

export default FieldInspectionRunner
