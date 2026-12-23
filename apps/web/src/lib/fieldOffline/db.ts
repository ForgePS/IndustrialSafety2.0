import Dexie, { type Table } from 'dexie'

import type { QueueChange, QueueStore } from '@/lib/fieldOffline/queue'
import type { ActivePerson, OfflineDomain, QueueItem } from '@/lib/fieldOffline/rules'

/**
 * Field slice F7a: the phone's own database. Everything but `meta` is filed under one person in one company (`scope`).
 * The service worker opens it too, by name and without a version (lib/fieldOffline/serviceWorker.ts), so keep these
 * store names when changing the schema. Never remove a version: a phone may hold unsent work from any earlier one.
 */

export const OFFLINE_DB = 'forge-field-offline'
export const ACTIVE_KEY = 'active'

export type CachedDomain = { key: string; scope: string; domain: OfflineDomain; savedAt: number; data: any }

/** A photo's bytes, under its queue item's id. Bytes rather than a Blob: older iPhones lose stored Blobs. */
export type StoredPhoto = { id: string; scope: string; bytes: ArrayBuffer; type: string; name: string }

class FieldOfflineDb extends Dexie {
  meta!: Table<{ key: string; value: any }, string>
  cache!: Table<CachedDomain, string>
  queue!: Table<QueueItem, number>
  photos!: Table<StoredPhoto, string>

  constructor() {
    super(OFFLINE_DB)
    this.version(1).stores({ meta: '&key', cache: '&key, scope', queue: '++seq, &id, scope', photos: '&id, scope' })
  }
}

let opened: FieldOfflineDb | null = null

export const offlineDb = () => (opened ??= new FieldOfflineDb())

export const cacheKey = (scope: string, domain: OfflineDomain) => `${scope}|${domain}`

export const getActivePerson = async (): Promise<ActivePerson | null> => (await offlineDb().meta.get(ACTIVE_KEY))?.value ?? null
export const setActivePerson = (person: ActivePerson) => offlineDb().meta.put({ key: ACTIVE_KEY, value: person })

/** Photos are written in the same transaction as their items, so neither is ever kept without the other. */
export const queueStore = {
  list: scope => offlineDb().queue.where('scope').equals(scope).sortBy('seq'),

  change: async (scope, decide) => {
    const db = offlineDb()

    return db.transaction('rw', db.queue, db.photos, async () => {
      const { change, result } = decide(await db.queue.where('scope').equals(scope).sortBy('seq'))
      const { put = [], add = [], remove = [], photos = [] } = change as QueueChange

      if (remove.length) {
        await db.queue.where('id').anyOf(remove).delete()
        await db.photos.bulkDelete(remove)
      }

      if (put.length) await db.queue.bulkPut(put)
      if (add.length) await db.queue.bulkAdd(add)
      if (photos.length) await db.photos.bulkPut(photos)

      return result
    })
  }
} satisfies QueueStore
