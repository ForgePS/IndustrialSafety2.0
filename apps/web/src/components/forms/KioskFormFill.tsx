'use client'

import { useState, useTransition } from 'react'

import { Button } from '@repo/ui/components/ui/button'

import FormRenderer from '@/components/forms/FormRenderer'
import { appPath } from '@/lib/appPath'
import type { KioskSubmitResult } from '@/lib/forgeFormKiosk'
import type { FormSchema } from '@/lib/forgeFormRules'

/** Fills and submits a kiosk form, or a form from its own QR sticker. Supervisor signatures show as "signed later" and are not drawn here. */
const KioskFormFill = ({
  doneHref,
  schema,
  employeeName,
  submit
}: {

  /** Where "Done" goes after the form is saved. */
  doneHref: string
  schema: FormSchema
  employeeName: string
  submit: (answers: Record<string, unknown>) => Promise<KioskSubmitResult>
}) => {
  const [answers, setAnswers] = useState<Record<string, unknown>>({})
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState<{ submissionNumber: string; pending: boolean } | null>(null)
  const [pending, startTransition] = useTransition()

  // An answer that changes clears that field's error, so a fixed field stops showing red.
  const change = (next: Record<string, unknown>) => {
    setErrors(current => {
      const changed = Object.keys(current).filter(id => next[id] !== answers[id])

      if (!changed.length) return current

      const kept = { ...current }

      for (const id of changed) delete kept[id]

      return kept
    })
    setAnswers(next)
  }

  const onSubmit = (event: React.FormEvent) => {
    event.preventDefault()
    if (pending) return

    setError(null)

    startTransition(async () => {
      const result = await submit(answers)

      if (!result.ok) {
        setError(result.error)
        setErrors(Object.fromEntries((result.fieldErrors || []).map(item => [item.fieldId, item.message])))

        const first = result.fieldErrors?.[0]

        if (first) document.getElementById(`form-field-${first.fieldId}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' })

        return
      }

      setErrors({})
      setDone({ submissionNumber: result.submissionNumber, pending: result.status === 'pending_signature' })
      window.scrollTo({ top: 0, behavior: 'smooth' })
    })
  }

  if (done) {
    return (
      <div className='flex flex-col gap-4' data-testid='kiosk-form-done'>
        <div className='rounded-lg border border-green-600/40 bg-green-600/10 p-4' role='status'>
          <div className='text-textPrimary font-semibold'>Thank you, {employeeName || 'your form is signed'}.</div>
          <div className='text-textSecondary mt-1 text-sm'>
            Your signed form ({done.submissionNumber}) was saved to your personnel file.
            {done.pending ? ' Your supervisor will add their signature.' : ''}
          </div>
        </div>
        <Button size='lg' asChild>
          {/* A full load: the router's saved copy of that page can still name the person who just signed. */}
          <a href={appPath(doneHref)}>Done</a>
        </Button>
      </div>
    )
  }

  return (
    <form onSubmit={onSubmit} className='bg-card flex flex-col gap-6 rounded-lg border p-5' data-testid='kiosk-form'>
      <FormRenderer schema={schema} answers={answers} onChange={change} errors={errors} defaultSignerName={employeeName} />
      {error ? (
        <div role='alert' className='border-destructive text-destructive rounded-md border p-3 text-sm'>
          {error}
        </div>
      ) : null}
      <Button type='submit' size='lg' disabled={pending} data-testid='kiosk-form-submit'>
        {pending ? 'Saving...' : 'Submit signed form'}
      </Button>
    </form>
  )
}

export default KioskFormFill
