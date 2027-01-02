'use client'

import { useEffect, useMemo, useRef, useState, useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { TbCheck, TbCloudUpload } from 'react-icons/tb'

import SignaturePad from '@/components/common/SignaturePad'
import { useQueue } from '@/components/field/offline/hooks'
import OfflineFormPhoto from '@/components/field/offline/OfflineFormPhoto'
import QueuedNotice from '@/components/field/offline/QueuedNotice'
import ItemPhotos, { type ShownPhoto } from '@/components/inspections/ItemPhotos'
import { removeItemPhoto } from '@/components/inspections/itemPhotoRequests'
import { discard, newId, photoItem, reopenCompletion, submitAnswers, submitWork, unsentItems } from '@/lib/fieldOffline/client'
import { overlayAnswers, scopeKey, type AnswerConflict, type AnswerValue, type QueueItem, type SentAnswer } from '@/lib/fieldOffline/rules'
import { fieldInspectionPath } from '@/lib/forgeFieldRules'
import { inspectionPhotoPath, taggedPhotoDescription, taggedPhotoItemId } from '@/lib/forgeInspectionPhotoRules'
import type { ScanAnswer } from '@/lib/forgeScanInspectionRules'
import { SCAN_CHOICE_OPTIONS, answerNeedsNotes, notesForAnswer, validateScanAnswers } from '@/lib/forgeScanInspectionRules'

type RunnerItem = {
  id: string
  section_label: string | null
  prompt: string
  guidance: string | null
  response_type: string
  is_required: boolean
  finding_on: string[]
  code_note?: string | null
  response_value: string | null
  notes: string | null
}

const choiceClass = (selected: boolean, value: string) => {
  if (!selected) return 'border-divider bg-backgroundPaper text-textPrimary'
  if (value === 'fail' || value === 'no') return 'border-red-600 bg-red-600 text-white'
  if (value === 'na') return 'border-slate-600 bg-slate-600 text-white'

  return 'border-green-700 bg-green-700 text-white'
}

type PhotosByItem = Record<string, ShownPhoto[]>

/** With one more photo on its item, unless it is there already. */
const withPhoto = (all: PhotosByItem, itemId: string | null, photo: ShownPhoto): PhotosByItem =>
  itemId && !all[itemId]?.some(row => row.id === photo.id) ? { ...all, [itemId]: [...(all[itemId] || []), photo] } : all

const without = <T,>(record: Record<string, T>, key: string) => Object.fromEntries(Object.entries(record).filter(([id]) => id !== key)) as Record<string, T>

/**
 * Field slice F3: the inspection runner. One card per question in a scrolling list, grouped by section. Each answer
 * saves as it is given; an answer that raises a finding needs a note and can be flagged critical; photos attach to
 * the question; the inspector signs, then Complete re-checks everything on the server.
 *
 * All of it goes through the offline queue (F7a), in order. Each answer is sent with the one it replaces (`base`), so
 * the server can tell when someone else answered the same question meanwhile; the person then chooses.
 */
const FieldInspectionRunner = ({
  organizationId,
  userId,
  title,
  inspectionId,
  items,
  photos,
  canUploadPhotos,
  canComplete,
  needsSignature,
  onDone
}: {
  organizationId: string
  userId: string
  title: string
  inspectionId: string
  items: RunnerItem[]
  photos: Array<{ id: string; itemId: string | null; fileName: string; mine?: boolean }>
  canUploadPhotos: boolean
  canComplete: boolean
  needsSignature: boolean

  /** Shown when it has been completed: the page itself by default. The offline page passes its own. */
  onDone?: () => void
}) => {
  const router = useRouter()
  const [answers, setAnswers] = useState<Record<string, ScanAnswer>>(() => Object.fromEntries(items.map(item => [item.id, { value: item.response_value, notes: item.notes }])))
  const [critical, setCritical] = useState<Record<string, boolean>>({})
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [conflicts, setConflicts] = useState<Record<string, AnswerValue>>({})
  const [touched, setTouched] = useState<Record<string, boolean>>({})
  const [completionId, setCompletionId] = useState<string | null>(null)

  const [itemPhotos, setItemPhotos] = useState<PhotosByItem>(() => photos.reduce<PhotosByItem>((all, { itemId, ...photo }) => withPhoto(all, itemId, photo), {}))
  const [signature, setSignature] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [pending, start] = useTransition()
  const noteTimers = useRef<Record<string, ReturnType<typeof setTimeout>>>({})
  const person = { organizationId, userId }
  const scope = scopeKey(person)
  const group = `inspection:${inspectionId}`
  const about = { group, label: title, href: fieldInspectionPath(inspectionId) }
  const queue = useQueue(person, group)

  // What the server has, or will have once everything queued so far has arrived.
  const base = useRef<Record<string, AnswerValue>>(Object.fromEntries(items.map(item => [item.id, { value: item.response_value, notes: item.notes }])))
  const latest = useRef(answers)
  const restored = useRef(false)
  const touchedNow = useRef(new Set<string>())

  latest.current = answers

  const showConflicts = (found: AnswerConflict[] = []) => {
    for (const conflict of found) base.current[conflict.itemId] = conflict.current
    setConflicts(current => ({ ...current, ...Object.fromEntries(found.map(conflict => [conflict.itemId, conflict.current])) }))
  }

  // On opening: what was answered here and hasn't been sent, or was refused, goes back on top of the page's answers.
  useEffect(() => {
    if (!queue || restored.current) return
    restored.current = true
    if (!queue.length) return

    const mine = overlayAnswers(base.current, queue, inspectionId)

    base.current = { ...mine }
    setAnswers(current => Object.fromEntries(Object.entries(current).map(([id, answer]) => [id, touchedNow.current.has(id) ? answer : { ...answer, ...mine[id] }])))
    setItemPhotos(current =>
      queue.filter(item => item.kind === 'photo').reduce((all, item) => withPhoto(all, taggedPhotoItemId(item.payload?.description), { id: item.id, fileName: item.label, mine: true }), current)
    )

    for (const item of queue) if (item.state === 'rejected') refused(item)

    // Once, when the phone's queue has been read.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queue])

  const refused = (item: Pick<QueueItem, 'error' | 'detail' | 'kind'>) => {
    showConflicts(item.detail?.conflicts)
    if (item.detail?.itemErrors) setErrors(current => ({ ...current, ...item.detail.itemErrors }))
    if (!item.detail?.conflicts?.length && !Object.keys(item.detail?.itemErrors || {}).length) setMessage(item.error)
  }

  const completion = queue?.find(item => item.kind === 'inspection.complete')

  // Remembered, so the notice stays to say it was sent once it leaves the queue.
  useEffect(() => {
    if (!pending && completion && completion.state !== 'rejected') setCompletionId(completion.id)
  }, [pending, completion])

  const unsent = useMemo(() => {
    const ids = new Set<string>()

    for (const item of queue || []) if (item.kind === 'inspection.answers') for (const id of Object.keys(item.payload.answers || {})) ids.add(id)

    return ids
  }, [queue])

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

  const save = async (itemId: string, answer: AnswerValue) => {
    const sent: SentAnswer = { value: answer.value || '', notes: answer.notes || '', base: base.current[itemId] || { value: null, notes: null } }

    delete noteTimers.current[itemId]
    base.current[itemId] = { value: sent.value, notes: sent.notes }

    const outcome = await submitAnswers(person, about, inspectionId, { [itemId]: sent })

    if (outcome.status === 'rejected') refused({ kind: 'inspection.answers', error: outcome.error, detail: outcome.detail })
    if (outcome.status === 'failed') setErrors(current => ({ ...current, [itemId]: outcome.error }))
  }

  const setAnswer = (item: RunnerItem, patch: Partial<ScanAnswer>, delay = 0) => {
    const next = { ...latest.current[item.id], ...patch }

    touchedNow.current.add(item.id)
    setTouched(current => ({ ...current, [item.id]: true }))
    setAnswers(current => ({ ...current, [item.id]: next }))
    setErrors(current => without(current, item.id))
    setConflicts(current => without(current, item.id))

    clearTimeout(noteTimers.current[item.id])
    noteTimers.current[item.id] = setTimeout(() => void save(item.id, next), delay)
  }

  // Typing that hasn't been kept yet is kept when the app goes to the background: a phone may close it there.
  useEffect(() => {
    const keep = () => {
      if (document.visibilityState !== 'hidden') return

      for (const [itemId, timer] of Object.entries(noteTimers.current)) {
        clearTimeout(timer)
        void save(itemId, latest.current[itemId])
      }
    }

    document.addEventListener('visibilitychange', keep)

    return () => document.removeEventListener('visibilitychange', keep)

    // `save` reads everything it needs from refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const addPhoto = async (item: RunnerItem, file: File) => {
    const id = newId()

    try {
      const outcome = await submitWork(person, [await photoItem(file, { id, group, href: about.href, target: 'inspection', targetId: inspectionId, description: taggedPhotoDescription(item.id, item.prompt) })])

      if (outcome.status === 'done' || outcome.status === 'queued') {
        setItemPhotos(current => withPhoto(current, item.id, { id, fileName: file.name, mine: true }))

        return null
      }

      if (outcome.status === 'rejected') await discard(scope, row => row.id === outcome.id).catch(() => {})

      return outcome.error
    } catch {
      return 'This photo could not be read. Take it again.'
    }
  }

  /** One still on the phone is taken out of the queue; one that has been sent is removed on the server. */
  const removePhoto = async (item: RunnerItem, id: string) => {
    const waiting = queue?.find(row => row.id === id)

    if (waiting?.state === 'sending') return 'This photo is being sent. Try again in a moment.'

    const problem = waiting ? await discard(scope, row => row.id === id).then(() => null, () => 'Unable to remove the photo. Try again.') : await removeItemPhoto(inspectionPhotoPath(id))

    if (!problem) setItemPhotos(current => ({ ...current, [item.id]: (current[item.id] || []).filter(photo => photo.id !== id) }))

    return problem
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

      // The completion carries every answer, so nothing still being typed needs its own send.
      for (const timer of Object.values(noteTimers.current)) clearTimeout(timer)
      noteTimers.current = {}

      if ((await unsentItems(person).catch(() => [])).some(item => item.group === group && item.state === 'rejected')) {
        setMessage('Some answers or photos were not accepted. Fix those first; they are marked above or listed under Unsent.')

        return
      }

      const outcome = await submitWork(person, [
        {
          ...about,
          kind: 'inspection.complete',
          payload: {
            inspectionId,
            answers: Object.fromEntries(items.map(item => [item.id, { value: answers[item.id]?.value ?? null, notes: answers[item.id]?.notes ?? null, base: base.current[item.id] }])),
            critical: Object.entries(critical)
              .filter(([, on]) => on)
              .map(([id]) => id),
            signature
          }
        }
      ])

      if (outcome.status === 'failed') setMessage(outcome.error)
      else if (outcome.status === 'rejected') await fixCompletion(outcome.id, outcome)
      else if (outcome.status === 'queued') {
        setCompletionId(outcome.id)
        window.scrollTo({ top: 0 })
      } else finished()
    })

  const finished = () => (onDone ? onDone() : router.refresh())

  /** A refused completion: its answers go back to being answers, and the reasons go on the questions. */
  const fixCompletion = async (id: string, refusal?: { error: string; detail: any }) => {
    const item = await reopenCompletion(scope, id).catch(() => null)
    const reason = refusal || item

    setCompletionId(null)
    if (item) setCritical(Object.fromEntries((item.payload.critical as string[]).map(entry => [entry, true])))
    if (!reason) return
    refused({ kind: 'inspection.complete', error: reason.error || null, detail: reason.detail })
    setMessage(reason.error || null)
  }

  const resolve = (item: RunnerItem, mine: boolean) => {
    const answer = mine ? latest.current[item.id] : conflicts[item.id]

    setAnswer(item, { value: answer.value, notes: answer.notes })
  }

  // Not while Complete is still being answered: the signature pad would lose its signature.
  const waitingId = pending || completion?.state === 'rejected' ? null : completionId || completion?.id

  if (waitingId) {
    return (
      <div className='flex flex-col gap-3' data-testid='field-inspection-queued'>
        <QueuedNotice
          person={person}
          id={waitingId}
          what={title}
          sent={
            <button type='button' className='bg-primary min-h-12 w-full rounded-lg px-4 font-bold text-white' onClick={() => (onDone ? onDone() : window.location.reload())}>
              See the result
            </button>
          }
        />
      </div>
    )
  }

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

      {completion?.state === 'rejected' ? (
        <div role='alert' className='flex flex-col gap-3 rounded-lg bg-red-50 p-4 text-sm text-red-800' data-testid='field-inspection-refused'>
          <p className='font-bold'>This inspection was not accepted: {completion.error}</p>
          <button type='button' className='min-h-12 rounded-lg bg-red-700 px-4 font-bold text-white' onClick={() => void fixCompletion(completion.id)}>
            Open it again
          </button>
        </div>
      ) : null}

      {sections.map((section, index) => (
        <section key={index} className='flex flex-col gap-3'>
          {section.label ? <h2 className='text-textPrimary text-lg font-bold'>{section.label}</h2> : null}
          {section.items.map(item => {
            const answer = answers[item.id] || { value: null, notes: null }
            const choices = SCAN_CHOICE_OPTIONS[item.response_type as 'pass_fail_na' | 'yes_no_na']
            const finding = answerNeedsNotes(item, answer.value)
            const conflict = conflicts[item.id]
            const waiting = unsent.has(item.id)

            return (
              <div
                key={item.id}
                data-item={item.id}
                className={'bg-backgroundPaper flex flex-col gap-3 rounded-lg border p-4 ' + (errors[item.id] || conflict ? 'border-red-600' : finding ? 'border-amber-500' : 'border-divider')}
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
                        onClick={() => setAnswer(item, { value: option.value, notes: notesForAnswer(item, option.value, answer.notes) })}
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
                      rows={item.code_note ? 6 : undefined}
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

                <ItemPhotos
                  prompt={item.prompt}
                  photos={itemPhotos[item.id] || []}
                  path={id => (queue?.some(row => row.id === id) ? null : inspectionPhotoPath(id))}
                  show={({ id, alt, className }) => <OfflineFormPhoto id={id} alt={alt} serverPath={inspectionPhotoPath(id)} className={className} />}
                  add={canUploadPhotos ? file => addPhoto(item, file) : undefined}
                  remove={canUploadPhotos ? id => removePhoto(item, id) : undefined}
                />

                <div className='flex items-center justify-end gap-3'>
                  <span className='text-textSecondary flex items-center gap-1 text-xs' aria-live='polite'>
                    {errors[item.id] || conflict ? null : waiting ? (
                      <>
                        <TbCloudUpload aria-hidden /> Kept on this phone
                      </>
                    ) : touched[item.id] ? (
                      <>
                        <TbCheck aria-hidden /> Saved
                      </>
                    ) : null}
                  </span>
                </div>

                {conflict ? (
                  <div role='alert' className='flex flex-col gap-2 rounded-lg bg-amber-50 p-3 text-sm text-amber-950' data-testid='field-inspection-conflict'>
                    <p className='font-semibold'>
                      Someone else answered this: {[conflict.value ? String(conflict.value).toUpperCase() : 'no answer', conflict.notes].filter(Boolean).join(', ')}. Yours is shown above.
                    </p>
                    <div className='flex flex-wrap gap-2'>
                      <button type='button' className='bg-primary min-h-11 flex-1 rounded-lg px-3 font-bold text-white' onClick={() => resolve(item, true)}>
                        Use mine
                      </button>
                      <button type='button' className='min-h-11 flex-1 rounded-lg border border-amber-700 px-3 font-semibold' onClick={() => resolve(item, false)}>
                        Keep theirs
                      </button>
                    </div>
                  </div>
                ) : null}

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
