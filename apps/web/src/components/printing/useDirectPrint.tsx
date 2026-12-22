'use client'

import { useCallback, useState } from 'react'

import { Button } from '@repo/ui/components/ui/button'
import { toast } from '@repo/ui/utils/toast'

import { reportDirectJobs } from '@/app/(back)/printing/routing-actions'
import { appPath } from '@/lib/appPath'
import { connectBrady, printerState, sendLabels } from '@/lib/bradyBluetooth'
import type { DirectOutcome } from '@/lib/directBatch'
import { runDirect } from '@/lib/directBatch'
import type { DirectRun } from '@/lib/forgePrintRoutingRules'

/**
 * Port slice 32d: printing jobs over Bluetooth from a form. Call `connect` first thing in the click (the browser only
 * opens its chooser then), make the jobs, then `print` them. A printer fault pauses the run; the panel has Resume.
 */

type Paused = Extract<DirectOutcome, { kind: 'paused' }> & { run: DirectRun; stopOnFail: boolean }

const loadLabel = async (jobId: string) => {
  const response = await fetch(appPath('/printing/jobs/' + jobId + '/label'), { cache: 'no-store' })

  if (!response.ok) throw new Error('The label couldn’t be loaded.')

  return new Uint8Array(await response.arrayBuffer())
}

const deps = {
  state: printerState,
  label: loadLabel,
  send: sendLabels,
  report: (ids: string[], status: 'PRINTING' | 'COMPLETED' | 'FAILED', message?: string) => reportDirectJobs(ids, status, message).catch(() => ({ error: 'The connection dropped.' })),
  wait: (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))
}

export const useDirectPrint = (onDone?: () => void) => {
  const [progress, setProgress] = useState<string | null>(null)
  const [paused, setPaused] = useState<Paused | null>(null)

  const connect = useCallback(async (savedId: string | null) => {
    setProgress('Connecting to the printer…')

    try {
      await connectBrady(savedId)

      return true
    } catch (error) {
      toast('error', error instanceof Error ? error.message : 'Unable to connect to the printer.')

      return false
    } finally {
      setProgress(null)
    }
  }, [])

  const print = async (run: DirectRun, options: { stopOnFail?: boolean; from?: Paused } = {}) => {
    setPaused(null)
    setProgress('Printing…')

    try {
      const outcome = await runDirect(
        { jobIds: run.jobIds, copies: run.copies, stopOnFail: options.stopOnFail, from: options.from?.nextIndex, sent: options.from?.sent, failed: options.from?.failed },
        deps,
        setProgress
      )

      if (outcome.kind === 'paused') return setPaused({ ...outcome, run, stopOnFail: Boolean(options.stopOnFail) })
      if (outcome.message) toast('warning', outcome.message)
      else if (outcome.failed) toast('warning', `${outcome.sent} printed, ${outcome.failed} failed.`)
      else toast('success', `${outcome.sent === 1 ? 'Label' : outcome.sent + ' labels'} sent to ${run.printerName}.`)
      onDone?.()
    } catch (error) {
      toast('error', error instanceof Error ? error.message : 'Unable to print over Bluetooth. The labels are still waiting under Print jobs.')
    } finally {
      setProgress(null)
    }
  }

  const panel =
    progress || paused ? (
      <div className='flex flex-col gap-2 rounded-md border p-3 text-sm' role='status' data-direct-print={paused ? 'paused' : 'running'}>
        <p>{progress || paused?.message}</p>
        {paused && !progress ? (
          <div className='flex flex-wrap gap-2'>
            <Button
              type='button'
              size='sm'
              data-direct-resume
              onClick={async () => {
                if (await connect(paused.run.savedId)) await print(paused.run, { stopOnFail: paused.stopOnFail, from: paused })
              }}
            >
              Resume
            </Button>
            <Button
              type='button'
              size='sm'
              variant='outline'
              onClick={() => {
                setPaused(null)
                onDone?.()
              }}
            >
              Leave the rest waiting
            </Button>
          </div>
        ) : null}
      </div>
    ) : null

  return { connect, print, busy: progress !== null, paused: paused !== null, panel }
}
