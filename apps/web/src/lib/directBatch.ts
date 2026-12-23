/**
 * Port slice 32d: prints jobs over Bluetooth, from 1.0's direct-batch.ts (pure: the printer and server are passed in).
 *
 * Brady i-series printers accept labels even while they have a fault and drop them without saying so, and the i4311
 * stops printing after about 20 separate jobs in a session. So labels go in jobs of up to ten, the printer's own status
 * is read around each one, and the run pauses instead of marking the rest printed. Paused jobs stay open, so Resume
 * prints them.
 */

export type PrinterState = {

  /** A fault that stops printing. `key` tells one that was already showing from a new one. */
  fault: { key: string; text: string } | null
  labelsLeft: number | null
  ribbonLeft: number | null
  directThermal: boolean | null
}

export type DirectDeps = {
  state: () => Promise<PrinterState>
  label: (jobId: string) => Promise<Uint8Array>
  send: (labels: Uint8Array[], copies: number) => Promise<void>
  report: (jobIds: string[], status: 'PRINTING' | 'COMPLETED' | 'FAILED', message?: string) => Promise<{ error?: string }>
  wait: (ms: number) => Promise<void>
}

export type DirectOutcome =
  | { kind: 'done'; sent: number; failed: number; message?: string }
  | { kind: 'paused'; nextIndex: number; sent: number; failed: number; message: string }

export const LABELS_PER_JOB = 10

/** Time for the printer to start and report a fault before the next job. */
const SETTLE_MS = 1500

const messageOf = (error: unknown, fallback: string) => (error instanceof Error && error.message ? error.message : fallback)

export const runDirect = async (
  run: { jobIds: string[]; copies: number; from?: number; sent?: number; failed?: number; stopOnFail?: boolean },
  deps: DirectDeps,
  onProgress: (text: string) => void = () => undefined
): Promise<DirectOutcome> => {
  const total = run.jobIds.length
  let sent = run.sent || 0
  let failed = run.failed || 0
  let last = await deps.state()
  const already = last.fault?.key || null

  const pause = (index: number, reason: string): DirectOutcome => ({
    kind: 'paused',
    nextIndex: index,
    sent,
    failed,
    message: `${total > 1 ? `Paused at label ${index + 1} of ${total}. ` : ''}${reason} Fix the printer, then choose Resume.`
  })

  const stopped = async () => {
    const before = last

    last = await deps.state()
    if (last.fault && last.fault.key !== already) return last.fault.text
    if (last.labelsLeft === 0 && (before.labelsLeft ?? 0) > 0) return 'The printer is out of labels.'
    if (last.ribbonLeft === 0 && (before.ribbonLeft ?? 0) > 0 && last.directThermal !== true) return 'The printer is out of ribbon.'

    return null
  }

  for (let start = run.from || 0; start < total; start += LABELS_PER_JOB) {
    const ids = run.jobIds.slice(start, start + LABELS_PER_JOB)

    onProgress(total > 1 ? `Printing labels ${start + 1}–${start + ids.length} of ${total}…` : 'Printing…')
    const before = await stopped()

    if (before) return pause(start, before)
    const loaded = await Promise.allSettled(ids.map(id => deps.label(id)))
    const ready: { id: string; bytes: Uint8Array }[] = []

    for (const [index, result] of loaded.entries()) {
      if (result.status === 'fulfilled') ready.push({ id: ids[index], bytes: result.value })
    }

    const lost = ids.filter(id => !ready.some(item => item.id === id))

    if (lost.length) {
      const why = 'The label couldn’t be loaded.'

      await deps.report(lost, 'FAILED', why)
      failed += lost.length
      if (run.stopOnFail) return { kind: 'done', sent, failed, message: `Stopped: ${why}` }
    }

    if (!ready.length) continue
    const readyIds = ready.map(item => item.id)

    await deps.report(readyIds, 'PRINTING')

    try {
      await deps.send(
        ready.map(item => item.bytes),
        run.copies
      )
    } catch (error) {
      return pause(start, messageOf(error, 'The labels didn’t send.'))
    }

    await deps.wait(SETTLE_MS)
    const after = await stopped()

    if (after) return pause(start, after)
    const reported = await deps.report(readyIds, 'COMPLETED')

    // They printed; only the record of it is missing. Printing on would hide that, so it is said.
    if (reported.error) return { kind: 'done', sent: sent + ready.length, failed, message: `The labels printed, but Forge couldn’t record it: ${reported.error}` }
    sent += ready.length
  }

  return { kind: 'done', sent, failed }
}
