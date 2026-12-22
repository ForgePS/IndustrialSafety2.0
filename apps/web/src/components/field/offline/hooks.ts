'use client'

import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'

import { liveQuery } from 'dexie'

import { isConnected, subscribeConnection } from '@/lib/fieldOffline/client'
import { offlineDb } from '@/lib/fieldOffline/db'
import { scopeKey, type OfflineScope, type QueueItem } from '@/lib/fieldOffline/rules'

/** Field slice F7a: live views of the phone's store, in step across open tabs. */

export const useConnected = () => useSyncExternalStore(subscribeConnection, isConnected, () => true)

/** The person's unsent work in every company they use here, oldest first. Undefined until read. */
export const useUnsent = (userId: string): QueueItem[] | undefined => {
  const [items, setItems] = useState<QueueItem[]>()

  useEffect(() => {
    const subscription = liveQuery(() =>
      offlineDb()
        .queue.orderBy('seq')
        .filter(item => item.userId === userId)
        .toArray()
    ).subscribe({ next: setItems, error: () => setItems([]) })

    return () => subscription.unsubscribe()
  }, [userId])

  return items
}

/** One company's unsent work, optionally for one record. */
export const useQueue = ({ organizationId, userId }: OfflineScope, group?: string) => {
  const items = useUnsent(userId)
  const scope = scopeKey({ organizationId, userId })

  return useMemo(() => items?.filter(item => item.scope === scope && (!group || item.group === group)), [items, scope, group])
}

/** Changes whenever the saved copies do: when they were last saved, and which there are. */
export const useSavedVersion = () => {
  const [version, setVersion] = useState('')

  useEffect(() => {
    const subscription = liveQuery(async () => (await offlineDb().cache.toArray()).map(row => `${row.key}:${row.savedAt}`).join()).subscribe({ next: setVersion, error: () => {} })

    return () => subscription.unsubscribe()
  }, [])

  return version
}
