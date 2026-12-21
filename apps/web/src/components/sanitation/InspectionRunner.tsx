'use client'

import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from 'react'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { toast } from '@repo/ui/utils/toast'

import { completeInspection, discardInspection, saveAnswers } from '@/app/(back)/sanitation/actions'
import type { Answers } from '@/app/(back)/sanitation/actions'
import SignaturePad from '@/components/common/SignaturePad'
import { appPath } from '@/lib/appPath'
import type { Section } from '@/lib/forgeSanitationRules'
import { COMPLIANCE_LABELS, completionProblem, scoreInspection, SEVERITY_LABELS } from '@/lib/forgeSanitationRules'

import { uploadPhoto } from './FieldForms'
import { field, photoHref, SeverityBadge } from './SanitationBits'

/**
 * Port slice 30a: fill in a sanitation inspection. Each change is saved 1.5 s after the last one (only the questions
 * changed; a failed save is retried every 15 s and when the device is back online). Photos upload one at a time to
 * the inspection's folder. The score and status show as answers come in, by the same rule the database applies when
 * the inspector signs and completes.
 */

type Props = {
  inspection: { id: string; inspection_number: string; sections: Section[]; responses: Answers; is_preop: boolean; area_id: string | null }
  inspectorName: string
}

const ANSWERS = [
  { value: 'pass', label: 'Pass' },
  { value: 'fail', label: 'Fail' },
  { value: 'na', label: 'N/A' }
] as const

const InspectionRunner = ({ inspection, inspectorName }: Props) => {
  const router = useRouter()
  const [responses, setResponses] = useState<Answers>(inspection.responses || {})
  const [saveState, setSaveState] = useState<'saved' | 'saving' | 'pending' | 'failed'>('saved')
  const [uploading, setUploading] = useState<string | null>(null)
  const [signatureKind, setSignatureKind] = useState<'drawn' | 'typed'>('typed')
  const [signatureName, setSignatureName] = useState(inspectorName)
  const [drawn, setDrawn] = useState<string | null>(null)
  const [notes, setNotes] = useState('')
  const [pending, startTransition] = useTransition()
  const dirty = useRef(new Set<string>())
  const latest = useRef(responses)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)

  latest.current = responses

  const flush = useCallback(async () => {
    if (!dirty.current.size) return true
    const keys = [...dirty.current]

    dirty.current.clear()
    const payload: Answers = Object.fromEntries(keys.map(key => [key, latest.current[key] || {}]))

    setSaveState('saving')
    const result = await saveAnswers(inspection.id, payload)

    if (result.error) {
      keys.forEach(key => dirty.current.add(key))
      setSaveState('failed')
      if (timer.current) clearTimeout(timer.current)
      timer.current = setTimeout(() => void flush(), 15000)

      return false
    }

    setSaveState(dirty.current.size ? 'pending' : 'saved')

    return true
  }, [inspection.id])

  const schedule = useCallback(() => {
    setSaveState('pending')
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => void flush(), 1500)
  }, [flush])

  useEffect(() => {
    const online = () => {
      if (dirty.current.size) setTimeout(() => void flush(), 1000)
    }

    window.addEventListener('online', online)

    return () => {
      window.removeEventListener('online', online)
      if (timer.current) clearTimeout(timer.current)
    }
  }, [flush])

  const update = (key: string, change: Partial<Answers[string]>) => {
    setResponses(current => ({ ...current, [key]: { ...(current[key] || {}), ...change } }))
    dirty.current.add(key)
    schedule()
  }

  const result = useMemo(() => scoreInspection(inspection.sections, responses as any, inspection.is_preop), [inspection.sections, inspection.is_preop, responses])
  const signed = signatureKind === 'typed' ? Boolean(signatureName.trim()) : Boolean(drawn && signatureName.trim())
  const problem = completionProblem(result, signed)
  const unanswered = new Set(result.unanswered)
  const noNotes = new Set(result.noNotes)

  const complete = () =>
    startTransition(async () => {
      if (timer.current) clearTimeout(timer.current)
      dirty.current.clear()

      const outcome = await completeInspection(inspection.id, {
        responses,
        signature: { kind: signatureKind, name: signatureName.trim(), value: signatureKind === 'drawn' ? drawn : null },
        notes
      })

      if (outcome.error) return void toast('error', outcome.error)
      toast('success', outcome.message || 'Completed.')
      if (outcome.warning) toast('error', outcome.warning)
      router.refresh()
    })

  return (
    <div className='flex flex-col gap-6' data-inspection-runner>
      <div className='bg-background sticky top-0 z-10 flex flex-wrap items-center justify-between gap-3 rounded-md border p-3 text-sm' data-live-score>
        <span>
          {result.answered} of {result.total} answered · Score <strong data-score>{result.score}%</strong> ·{' '}
          <strong data-status>{COMPLIANCE_LABELS[result.complianceStatus]}</strong>
          {result.failed.length ? ` · ${result.failed.length} failed` : ''}
        </span>
        <span className='text-textSecondary' data-save-state={saveState}>
          {saveState === 'saving' ? 'Saving…' : saveState === 'pending' ? 'Unsaved changes' : saveState === 'failed' ? 'Not saved: retrying' : 'All changes saved'}
        </span>
      </div>

      {inspection.sections.map(section => (
        <section key={section.id} className='flex flex-col gap-3'>
          <h2 className='text-lg font-semibold'>{section.title}</h2>
          {section.questions.map(question => {
            const response = responses[question.id] || {}
            const photos = response.photos || []

            return (
              <div
                key={question.id}
                className={'flex flex-col gap-3 rounded-md border p-4 ' + (response.answer === 'fail' ? 'border-destructive' : '')}
                data-question={question.id}
              >
                <div className='flex flex-wrap items-start justify-between gap-2'>
                  <div className='max-w-3xl'>
                    <p className='font-medium'>{question.label}</p>
                    {question.description ? <p className='text-textSecondary mt-1 text-sm'>{question.description}</p> : null}
                    <div className='text-textSecondary mt-1 flex flex-wrap items-center gap-2 text-xs'>
                      <SeverityBadge severity={question.autoFail ? 'critical' : question.riskLevel} />
                      {question.autoFail ? <span>Auto-fail</span> : null}
                      {question.regulationRef ? <span>{question.regulationRef}</span> : null}
                      {question.photoRequired ? <span>Photo expected</span> : null}
                    </div>
                  </div>
                  <div className='flex gap-1' role='group' aria-label={'Answer for ' + question.label}>
                    {ANSWERS.map(option => (
                      <Button
                        key={option.value}
                        type='button'
                        size='sm'
                        variant={response.answer === option.value ? (option.value === 'fail' ? 'destructive' : 'default') : 'outline'}
                        aria-pressed={response.answer === option.value}
                        data-answer={option.value}
                        onClick={() => update(question.id, { answer: response.answer === option.value ? '' : option.value })}
                      >
                        {option.label}
                      </Button>
                    ))}
                  </div>
                </div>
                {response.answer === 'fail' || response.notes ? (
                  <label className='flex flex-col gap-1 text-sm font-medium'>
                    Notes{response.answer === 'fail' ? ' (required for a failure)' : ''}
                    <textarea
                      value={response.notes || ''}
                      onChange={event => update(question.id, { notes: event.target.value })}
                      className={field + (noNotes.has(question.id) ? ' border-destructive' : '')}
                      rows={2}
                      maxLength={2000}
                      data-notes={question.id}
                    />
                  </label>
                ) : null}
                <div className='flex flex-wrap items-center gap-2'>
                  {photos.map((path, index) => (
                    <span key={path} className='relative'>
                      <a href={appPath(photoHref(path))} target='_blank' rel='noreferrer'>
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src={appPath(photoHref(path))} alt={`Photo ${index + 1}`} className='h-16 w-16 rounded-md border object-cover' />
                      </a>
                      <button
                        type='button'
                        className='bg-background absolute -top-2 -right-2 rounded-full border px-1 text-xs'
                        aria-label={`Remove photo ${index + 1}`}
                        onClick={() => update(question.id, { photos: photos.filter(item => item !== path) })}
                      >
                        ×
                      </button>
                    </span>
                  ))}
                  {photos.length < 10 ? (
                    <label className='text-primary cursor-pointer text-sm hover:underline'>
                      {uploading === question.id ? 'Uploading…' : 'Add photo'}
                      <input
                        type='file'
                        accept='image/jpeg,image/png,image/webp'
                        capture='environment'
                        className='sr-only'
                        disabled={Boolean(uploading)}
                        data-photo={question.id}
                        onChange={async event => {
                          const file = event.target.files?.[0]

                          event.target.value = ''
                          if (!file) return
                          setUploading(question.id)

                          try {
                            const path = await uploadPhoto(`/sanitation/inspections/${inspection.id}/photos`, file)

                            update(question.id, { photos: [...(latest.current[question.id]?.photos || []), path] })
                          } catch (error) {
                            toast('error', error instanceof Error ? error.message : 'Unable to upload the photo.')
                          } finally {
                            setUploading(null)
                          }
                        }}
                      />
                    </label>
                  ) : null}
                  {question.measurementRequired ? (
                    <Link
                      href={`/sanitation/dust/new?inspection=${inspection.id}${inspection.area_id ? '&area=' + inspection.area_id : ''}`}
                      className='text-primary text-sm hover:underline'
                      onClick={() => void flush()}
                    >
                      Record a dust measurement
                    </Link>
                  ) : null}
                  {unanswered.has(question.id) ? <span className='text-textSecondary text-xs'>Not answered</span> : null}
                </div>
              </div>
            )
          })}
        </section>
      ))}

      <section className='flex max-w-3xl flex-col gap-4 rounded-md border p-4' data-complete>
        <h2 className='text-lg font-semibold'>Sign and complete</h2>
        {result.failed.length ? (
          <div className='text-sm'>
            <p className='font-medium'>Completing records these findings:</p>
            <ul className='mt-1 list-disc pl-5'>
              {result.failed.map(item => (
                <li key={item.questionKey}>
                  {SEVERITY_LABELS[item.severity]}: {item.label}
                </li>
              ))}
            </ul>
            <p className='text-textSecondary mt-1'>Critical and major findings open a corrective action.</p>
          </div>
        ) : null}
        <label className='flex flex-col gap-1 text-sm font-medium'>
          Inspection notes
          <textarea value={notes} onChange={event => setNotes(event.target.value)} className={field} rows={2} maxLength={4000} data-inspection-notes />
        </label>
        <div className='flex gap-4 text-sm'>
          <label className='flex items-center gap-2'>
            <input type='radio' name='signature_kind' checked={signatureKind === 'typed'} onChange={() => setSignatureKind('typed')} />
            Type my name
          </label>
          <label className='flex items-center gap-2'>
            <input type='radio' name='signature_kind' checked={signatureKind === 'drawn'} onChange={() => setSignatureKind('drawn')} />
            Draw a signature
          </label>
        </div>
        <label className='flex flex-col gap-1 text-sm font-medium'>
          Inspector name
          <input value={signatureName} onChange={event => setSignatureName(event.target.value)} className={field} maxLength={200} data-signature-name />
        </label>
        {signatureKind === 'drawn' ? <SignaturePad onChange={setDrawn} label='Inspector signature' /> : null}
        {problem ? <p className='text-textSecondary text-sm'>{problem}</p> : null}
        <div className='flex flex-wrap gap-2'>
          <Button type='button' disabled={pending || Boolean(problem) || Boolean(uploading)} onClick={complete} data-complete-inspection>
            {pending ? 'Completing…' : 'Complete inspection'}
          </Button>
          <Button
            type='button'
            variant='outline'
            disabled={pending}
            data-discard
            onClick={() => {
              const reason = window.prompt('Why is this inspection being discarded?')

              if (!reason?.trim()) return
              startTransition(async () => {
                const outcome = await discardInspection(inspection.id, reason)

                if (outcome.error) return void toast('error', outcome.error)
                toast('success', outcome.message || 'Discarded.')
                router.push('/sanitation/inspections')
                router.refresh()
              })
            }}
          >
            Discard
          </Button>
        </div>
      </section>
    </div>
  )
}

export default InspectionRunner
