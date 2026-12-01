'use client'

import { useEffect, useRef, useState, useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { toast } from '@repo/ui/utils/toast'

import { beginImportRollback, moveImport, retryImportRows, reviewImportScan, rollbackImportStep, runImportStep, setImportBackgroundRun, startImportInBackground, takeOverImportRun } from '@/app/(back)/imports/actions'

const field = 'bg-background w-full rounded-md border px-3 py-2 text-sm'

/** Port slice 23: send for approval, approve, send back or cancel an import. */
export const ImportApproval = ({
  jobId,
  canSubmit,
  canDecide,
  decideProblem,
  canCancel
}: {
  jobId: string
  canSubmit: boolean
  canDecide: boolean
  decideProblem: string | null
  canCancel: boolean
}) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [note, setNote] = useState('')

  const act = (action: string) =>
    startTransition(async () => {
      const result = await moveImport(jobId, action, note)

      if (result.error) return void toast('error', result.error)
      toast('success', result.message || 'Done.')
      setNote('')
      router.refresh()
    })

  return (
    <div className='flex flex-col gap-3' data-import-approval>
      {canDecide || canSubmit || canCancel ? (
        <label className='flex flex-col gap-1 text-sm font-medium'>
          Note {canDecide ? '(needed to send it back)' : '(optional)'}
          <textarea name='approval_note' rows={2} maxLength={2000} className={field} value={note} onChange={event => setNote(event.target.value)} disabled={pending} />
        </label>
      ) : null}
      {decideProblem ? (
        <p className='text-textSecondary text-sm' data-approval-problem>
          {decideProblem}
        </p>
      ) : null}
      <div className='flex flex-wrap gap-2'>
        {canSubmit ? (
          <Button type='button' disabled={pending} onClick={() => act('submit')} data-import-action='submit'>
            Send for approval
          </Button>
        ) : null}
        {canDecide ? (
          <>
            <Button type='button' disabled={pending} onClick={() => act('approve')} data-import-action='approve'>
              Approve
            </Button>
            <Button type='button' variant='outline' disabled={pending} onClick={() => act('reject')} data-import-action='reject'>
              Send back
            </Button>
          </>
        ) : null}
        {canCancel ? (
          <Button type='button' variant='outline' disabled={pending} onClick={() => act('cancel')} data-import-action='cancel'>
            Cancel import
          </Button>
        ) : null}
      </div>
    </div>
  )
}

type Step = (jobId: string) => Promise<{ error?: string; done?: boolean; left?: number; status?: string }>

/** Call a batch step until it reports done, showing what is left. */
const useBatches = (jobId: string, step: Step, total: number) => {
  const router = useRouter()
  const [running, setRunning] = useState(false)
  const [left, setLeft] = useState<number | null>(null)
  const stop = useRef(false)

  const start = async (before?: () => Promise<{ error?: string } | void>) => {
    setRunning(true)
    stop.current = false

    if (before) {
      const result = await before()

      if (result && result.error) {
        toast('error', result.error)
        setRunning(false)

        return
      }
    }

    for (let guard = 0; guard < 10000 && !stop.current; guard++) {
      const result: Awaited<ReturnType<Step>> = await step(jobId).catch(error => ({ error: error instanceof Error ? error.message : 'The connection dropped.' }))

      if (result.error) {
        toast('error', result.error)
        break
      }

      setLeft(result.left ?? 0)

      if (result.done) {
        toast('success', 'Finished.')
        break
      }
    }

    setRunning(false)
    router.refresh()
  }

  const done = left === null ? 0 : Math.max(0, total - left)

  return { running, left, done, start, stop: () => (stop.current = true) }
}

const Progress = ({ done, total, label }: { done: number; total: number; label: string }) => (
  <div className='flex flex-col gap-1' data-import-progress>
    <div className='bg-muted h-2 w-full overflow-hidden rounded'>
      <div className='bg-primary h-2' style={{ width: `${total ? Math.round((done / total) * 100) : 0}%` }} />
    </div>
    <span className='text-textSecondary text-xs'>
      {label} {done} of {total}
    </span>
  </div>
)

/** Port slice 23: run an import (or resume a stopped run), a batch per call, with progress. */
export const ImportRunButton = ({ jobId, total, label, resume }: { jobId: string; total: number; label: string; resume: boolean }) => {
  const batches = useBatches(jobId, runImportStep, total)

  return (
    <div className='flex flex-col gap-2' data-import-runner>
      <div className='flex flex-wrap gap-2'>
        <Button type='button' disabled={batches.running} onClick={() => batches.start()} data-import-run>
          {batches.running ? 'Importing...' : label}
        </Button>
        {batches.running ? (
          <Button type='button' variant='outline' onClick={batches.stop}>
            Pause
          </Button>
        ) : null}
      </div>
      {batches.running || batches.left !== null ? <Progress done={batches.done} total={total} label='Rows applied:' /> : null}
      {resume && !batches.running ? <p className='text-textSecondary text-xs'>The run stopped part way. Rows already applied are not applied again.</p> : null}
    </div>
  )
}

/** Retry the failed rows (each up to 5 tries), then run them. */
export const ImportRetryButton = ({ jobId, failed }: { jobId: string; failed: number }) => {
  const batches = useBatches(jobId, runImportStep, failed)

  return (
    <div className='flex flex-col gap-2'>
      <Button type='button' variant='outline' disabled={batches.running} onClick={() => batches.start(() => retryImportRows(jobId))} data-import-retry>
        {batches.running ? 'Retrying...' : `Retry ${failed} failed ${failed === 1 ? 'row' : 'rows'}`}
      </Button>
      {batches.running ? <Progress done={batches.done} total={failed} label='Rows retried:' /> : null}
    </div>
  )
}

/** Port slice 23: roll an import back (with a reason), newest rows first, with progress. */
export const ImportRollback = ({ jobId, total, inProgress }: { jobId: string; total: number; inProgress: boolean }) => {
  const [reason, setReason] = useState('')
  const batches = useBatches(jobId, rollbackImportStep, total)

  return (
    <div className='flex flex-col gap-3' data-import-rollback>
      {!inProgress ? (
        <label className='flex flex-col gap-1 text-sm font-medium'>
          Why is it rolled back?
          <textarea name='rollback_reason' rows={2} maxLength={2000} className={field} value={reason} onChange={event => setReason(event.target.value)} disabled={batches.running} />
        </label>
      ) : null}
      <div>
        <Button
          type='button'
          variant={inProgress ? 'default' : 'destructive'}
          disabled={batches.running || (!inProgress && !reason.trim())}
          data-import-rollback-start
          onClick={() => batches.start(inProgress ? undefined : () => beginImportRollback(jobId, reason))}
        >
          {batches.running ? 'Rolling back...' : inProgress ? 'Continue the rollback' : 'Roll back this import'}
        </Button>
      </div>
      {batches.running || batches.left !== null ? <Progress done={batches.done} total={total} label='Rows reversed or kept:' /> : null}
    </div>
  )
}

/** Port slice 23c: release a file whose malware scan couldn't finish, with a note (imports.manage, not the uploader). */
export const ImportScanReview = ({ jobId }: { jobId: string }) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [note, setNote] = useState('')

  return (
    <div className='flex flex-col gap-2' data-import-scan-review>
      <label className='flex flex-col gap-1 text-sm font-medium'>
        Why is the file safe to import?
        <textarea name='scan_override_note' rows={2} maxLength={2000} className={field} value={note} onChange={event => setNote(event.target.value)} disabled={pending} />
      </label>
      <div>
        <Button
          type='button'
          disabled={pending || !note.trim()}
          data-import-scan-release
          onClick={() =>
            startTransition(async () => {
              const result = await reviewImportScan(jobId, note)

              if (result.error) return void toast('error', result.error)
              toast('success', result.message || 'Done.')
              router.refresh()
            })
          }
        >
          Release the file for import
        </Button>
      </div>
    </div>
  )
}

/** Port slice 23c: start a ready import in the background (the scheduled worker runs it). */
export const ImportStartInBackground = ({ jobId }: { jobId: string }) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()

  return (
    <Button
      type='button'
      variant='outline'
      disabled={pending}
      data-import-run-background
      onClick={() =>
        startTransition(async () => {
          const result = await startImportInBackground(jobId)

          if (result.error) return void toast('error', result.error)
          toast('success', result.message || 'Done.')
          router.refresh()
        })
      }
    >
      Run in the background
    </Button>
  )
}

/** Port slice 23c: hand a running import or rollback to the scheduled worker, or take it back. */
export const ImportBackgroundToggle = ({ jobId, on: saved, heartbeat }: { jobId: string; on: boolean; heartbeat: string | null }) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [on, setOn] = useState(saved)

  // The page's value wins once it has refreshed.
  useEffect(() => setOn(saved), [saved])

  return (
    <div className='flex flex-col gap-1' data-import-background={pending ? 'saving' : on ? 'on' : 'off'}>
      <label className='flex items-center gap-2 text-sm font-medium'>
        <input
          type='checkbox'
          checked={on}
          disabled={pending}
          data-import-background-toggle
          onChange={event => {
            const next = event.target.checked

            setOn(next)
            startTransition(async () => {
              const result = await setImportBackgroundRun(jobId, next)

              if (result.error) {
                setOn(!next)

                return void toast('error', result.error)
              }

              toast('success', result.message || 'Done.')
              router.refresh()
            })
          }}
        />
        Run in the background
      </label>
      <span className='text-textSecondary text-xs'>
        {on
          ? `The scheduled worker carries on every few minutes, as the person who started it; you can leave this page.${heartbeat ? ` Last pass: ${new Date(heartbeat).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}.` : ' Waiting for its first pass.'}`
          : 'Leave it to the scheduled worker instead of keeping this page open.'}
      </span>
    </div>
  )
}

/** Port slice 23e: take over a running import or rollback whose person can no longer continue it. */
export const ImportTakeOver = ({ jobId }: { jobId: string }) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [note, setNote] = useState('')

  return (
    <div className='flex flex-col gap-2' data-import-take-over>
      <label className='flex flex-col gap-1 text-sm font-medium'>
        Why you are taking it over
        <textarea
          className='bg-background w-full rounded-md border px-3 py-2 text-sm'
          rows={2}
          maxLength={1000}
          value={note}
          disabled={pending}
          onChange={event => setNote(event.target.value)}
          data-import-take-over-note
        />
      </label>
      <div>
        <Button
          type='button'
          disabled={pending || note.trim().length < 3}
          data-import-take-over-submit
          onClick={() =>
            startTransition(async () => {
              const result = await takeOverImportRun(jobId, note)

              if (result.error) return void toast('error', result.error)
              toast('success', result.message || 'Taken over.')
              setNote('')
              router.refresh()
            })
          }
        >
          {pending ? 'Taking over...' : 'Take over'}
        </Button>
      </div>
    </div>
  )
}
