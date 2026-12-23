'use client'

import { useEffect, useState, type ReactNode } from 'react'

import QueuedNotice from '@/components/field/offline/QueuedNotice'
import { discard, submitWork, unsentItems } from '@/lib/fieldOffline/client'
import type { NewItem } from '@/lib/fieldOffline/queue'
import { scopeKey, unsafeThing, type OfflineScope, type QueueItem, type QueueKind } from '@/lib/fieldOffline/rules'

/**
 * Field slice F7b: a form that is sent through the queue. "Open and fix" on the unsent list opens its screen with
 * `?fix=<item>`: the refused item is read from the queue to fill the form in again, and leaves the queue only once the
 * corrected one is on the phone in its place.
 */
export const useQueuedForm = (person: OfflineScope, kind: QueueKind, what: string) => {
  const { organizationId, userId } = person
  const [fix, setFix] = useState<QueueItem | null>(null)
  const [queued, setQueued] = useState<{ id: string; unsafe: string | null } | null>(null)

  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get('fix')

    if (!id) return

    void unsentItems({ organizationId, userId })
      .then(items => setFix(items.find(item => item.id === id && item.kind === kind && item.state === 'rejected') || null))
      .catch(() => {})
  }, [organizationId, userId, kind])

  /** The server's result; what went wrong; or null when it is kept on the phone (`waiting` shows that). */
  const send = async (items: NewItem[]): Promise<{ result: any } | { error: string; detail?: any } | null> => {
    const outcome = await submitWork({ organizationId, userId }, items)
    const scope = scopeKey({ organizationId, userId })

    if (outcome.status === 'failed') return { error: outcome.error }

    if (outcome.status === 'rejected') {
      // Still on the screen, so the queue has nothing to hold.
      await discard(scope, item => item.group === items[0].group).catch(() => {})

      return { error: outcome.error, detail: outcome.detail }
    }

    if (fix) await discard(scope, item => item.group === fix.group).catch(() => {})
    if (outcome.status === 'done') return { result: outcome.result }

    setQueued({ id: outcome.id, unsafe: unsafeThing(items[0]) })
    window.scrollTo({ top: 0 })

    return null
  }

  const waiting: ReactNode = queued ? <QueuedNotice person={{ organizationId, userId }} id={queued.id} what={what} unsafe={queued.unsafe} /> : null

  return { fix, send, waiting }
}

/** Shown over a form that was opened to be fixed. */
export const FixNote = ({ item, children }: { item: QueueItem | null; children?: ReactNode }) =>
  item ? (
    <div role='alert' className='rounded-lg border-2 border-red-600 p-3 text-sm font-semibold text-red-700' data-testid='field-fix-note'>
      <p>Not accepted: {item.error}</p>
      <p className='mt-1 font-normal'>Your answers are filled in below. Correct them and submit again.{children ? <> {children}</> : null}</p>
    </div>
  ) : null
