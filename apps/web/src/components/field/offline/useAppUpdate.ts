'use client'

import { useEffect, useRef, useState } from 'react'

import { appPath } from '@/lib/appPath'
import { FIELD_WORKER_PATH } from '@/lib/fieldOffline/rules'

const CHECK_MS = 60 * 60_000

/** The app's own files this page has loaded, for the worker to keep. */
const loadedFiles = () => {
  const prefix = window.location.origin + appPath('/_next/static/')

  return performance
    .getEntriesByType('resource')
    .filter(entry => entry.name.startsWith(prefix))
    .map(entry => new URL(entry.name).pathname)
}

/**
 * Field slice F7a: registers the service worker, for `/field` only, and says when a newer version of the app is ready.
 * It takes over when the person taps Update, never on its own: a reload in the middle of a form is worse than an old
 * version. Unsent work is not the worker's, so an update can't lose it.
 */
export const useAppUpdate = (register: boolean) => {
  const [waiting, setWaiting] = useState<ServiceWorker | null>(null)
  const asked = useRef(false)

  useEffect(() => {
    const workers = navigator.serviceWorker

    // Development serves its files differently on every request, so there is nothing to keep.
    if (!workers || process.env.NODE_ENV !== 'production') return

    let registration: ServiceWorkerRegistration | undefined

    // The first worker isn't an update: there was no older one to replace.
    const look = () => setWaiting((workers.controller && registration?.waiting) || null)

    const start = async () => {
      registration = register ? await workers.register(appPath(FIELD_WORKER_PATH), { scope: appPath('/field'), updateViaCache: 'none' }) : await workers.getRegistration(appPath('/field'))
      if (!registration) return

      look()
      registration.addEventListener('updatefound', () => registration?.installing?.addEventListener('statechange', look))
      ;(await workers.ready.catch(() => null))?.active?.postMessage({ type: 'KEEP', paths: loadedFiles() })
    }

    const changed = () => {
      if (asked.current) window.location.reload()
    }

    const check = () => void registration?.update().catch(() => {})

    void start().catch(error => console.error('[field] offline support could not start', error))
    workers.addEventListener('controllerchange', changed)
    const timer = setInterval(check, CHECK_MS)

    return () => {
      workers.removeEventListener('controllerchange', changed)
      clearInterval(timer)
    }
  }, [register])

  const update = () => {
    asked.current = true
    waiting?.postMessage({ type: 'SKIP_WAITING' })
  }

  return { ready: Boolean(waiting), update }
}
