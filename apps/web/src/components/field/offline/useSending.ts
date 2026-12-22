'use client'

import { useCallback, useEffect, useRef, useState } from 'react'

import { flush, isConnected, setConnected, whoAmI, type FlushStatus } from '@/lib/fieldOffline/client'
import { scopeKey, type OfflineScope } from '@/lib/fieldOffline/rules'

const EVERY_MS = 15_000

/**
 * Field slice F7a: sends what is waiting for this person: on opening, when the phone comes back online or the app comes
 * back to the front, and every 15 seconds while something waits. Also keeps track of the connection.
 */
export const useSending = ({ organizationId, userId }: OfflineScope, waiting: number) => {
  const [status, setStatus] = useState<FlushStatus>('idle')
  const [sending, setSending] = useState(false)
  const busy = useRef(false)
  const pending = useRef(waiting)

  pending.current = waiting

  const run = useCallback(async () => {
    if (busy.current) return
    busy.current = true

    try {
      if (pending.current) {
        setSending(true)
        setStatus(await flush(scopeKey({ organizationId, userId })))
      } else if (!isConnected() || !navigator.onLine) await whoAmI()
    } catch (error) {
      console.error('[field] the queue could not be read', error)
    } finally {
      busy.current = false
      setSending(false)
    }
  }, [organizationId, userId])

  useEffect(() => {
    const lost = () => setConnected(false)

    const back = () => {
      void whoAmI().then(run)
    }

    const visible = () => {
      if (document.visibilityState === 'visible') void run()
    }

    window.addEventListener('offline', lost)
    window.addEventListener('online', back)
    document.addEventListener('visibilitychange', visible)
    const timer = setInterval(run, EVERY_MS)

    void run()

    return () => {
      window.removeEventListener('offline', lost)
      window.removeEventListener('online', back)
      document.removeEventListener('visibilitychange', visible)
      clearInterval(timer)
    }
  }, [run])

  // Work written while the phone was idle: its own screen sends it; this catches what that left behind.
  useEffect(() => {
    if (waiting) void run()
  }, [waiting, run])

  return { status, sending, sendNow: run }
}
