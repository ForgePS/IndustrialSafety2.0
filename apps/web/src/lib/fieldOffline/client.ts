'use client'

import { appPath } from '@/lib/appPath'
import { ACTIVE_KEY, cacheKey, getActivePerson, offlineDb, queueStore, setActivePerson, type CachedDomain } from '@/lib/fieldOffline/db'
import { turnPushOff } from '@/lib/fieldOffline/push'
import { createQueue, type FlushStatus, type NewItem, type Owner, type Submitted } from '@/lib/fieldOffline/queue'
import {
  cacheFresh,
  FIELD_OFFLINE_DATA_PATH,
  FIELD_OFFLINE_ME_PATH,
  FIELD_OFFLINE_PHOTO_PATH,
  FIELD_SYNC_PATH,
  OFFLINE_DOMAIN_KEYS,
  OFFLINE_REFRESH_MS,
  outcomeOf,
  scopeKey,
  type OfflineDomain,
  type OfflineScope,
  type QueueItem,
  type SendOutcome,
  type SentAnswer
} from '@/lib/fieldOffline/rules'
import type { OfflineBundle, OfflineDomainData, OfflineInspections } from '@/lib/fieldOffline/types'

/** Field slice F7a: the queue and the saved copies as the Field screens use them, in the browser. */

const SEND_MS = 60_000
const PHOTO_MS = 120_000

/** How long a person waits on Submit before it is left to finish on its own. */
export const PATIENCE_MS = 20_000

// ---------------------------------------------------------------------------------------------------------------------
// Connection
// ---------------------------------------------------------------------------------------------------------------------

let connected = true
const listeners = new Set<() => void>()

/** What the last request showed. A phone can say it is online and still reach nothing. */
export const isConnected = () => connected

export const subscribeConnection = (listener: () => void) => {
  listeners.add(listener)

  return () => void listeners.delete(listener)
}

export const setConnected = (next: boolean) => {
  if (next === connected) return
  connected = next
  for (const listener of listeners) listener()
}

const request = async (path: string, init: RequestInit, timeout: number) => {
  const response = await fetch(appPath(path), { cache: 'no-store', ...init, signal: AbortSignal.timeout(timeout) })

  return { status: response.status, body: await response.json().catch(() => null) }
}

/** Who the server says is signed in here: them, 'signed_out', or null when it can't be reached. */
export const whoAmI = async (): Promise<OfflineScope | 'signed_out' | null> => {
  if (!navigator.onLine) {
    setConnected(false)

    return null
  }

  const answer = await request(FIELD_OFFLINE_ME_PATH, {}, 10_000).catch(() => null)
  const reached = Boolean(answer && (answer.status === 200 || answer.status === 401 || answer.status === 403) && answer.body)

  setConnected(reached)
  if (!answer || !reached) return null

  return answer.status === 200 ? answer.body : 'signed_out'
}

// ---------------------------------------------------------------------------------------------------------------------
// Sending
// ---------------------------------------------------------------------------------------------------------------------

const photoBody = (item: Pick<QueueItem, 'id' | 'organizationId' | 'userId' | 'payload'>, file: Blob, name: string) => {
  const body = new FormData()

  for (const [key, value] of Object.entries({ id: item.id, organizationId: item.organizationId, userId: item.userId, target: item.payload.target, targetId: item.payload.targetId, description: item.payload.description || '' })) body.set(key, value)
  body.set('file', file, name || 'photo.jpg')

  return body
}

const post = async (item: QueueItem, photo?: { file: Blob; name: string }): Promise<SendOutcome> => {
  const answer = photo
    ? await request(FIELD_OFFLINE_PHOTO_PATH, { method: 'POST', body: photoBody(item, photo.file, photo.name) }, PHOTO_MS)
    : await request(
        FIELD_SYNC_PATH,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ v: item.v, id: item.id, organizationId: item.organizationId, userId: item.userId, kind: item.kind, payload: item.payload, createdAt: item.createdAt, sentAt: Date.now() })
        },
        SEND_MS
      )

  return outcomeOf(answer.status, answer.body)
}

/** Keeps the saved copy in step with what was just sent, until the next refresh. */
const updateSaved = async (item: QueueItem) => {
  if (item.kind !== 'inspection.complete' && item.kind !== 'inspection.answers') return
  const { inspectionId, answers } = item.payload as { inspectionId: string; answers: Record<string, SentAnswer> }

  await offlineDb()
    .cache.where('key')
    .equals(cacheKey(item.scope, 'inspections'))
    .modify((row: CachedDomain) => {
      const data = row.data as OfflineInspections

      if (item.kind === 'inspection.complete') data.inspections = data.inspections.filter(entry => entry.id !== inspectionId)
      else for (const entry of data.inspections) if (entry.id === inspectionId) for (const row of entry.items) if (answers[row.id]) Object.assign(row, { response_value: answers[row.id].value, notes: answers[row.id].notes })
    })
}

const send = async (item: QueueItem): Promise<SendOutcome> => {
  let outcome: SendOutcome

  if (!navigator.onLine) outcome = { status: 'unreachable' }
  else if (item.kind === 'photo') {
    const stored = await offlineDb().photos.get(item.id)

    if (!stored) return { status: 'rejected', error: 'This photo is no longer on this phone.' }
    outcome = await post(item, { file: new Blob([stored.bytes], { type: stored.type }), name: stored.name }).catch(() => ({ status: 'unreachable' as const }))
  } else outcome = await post(item).catch(() => ({ status: 'unreachable' as const }))

  setConnected(outcome.status !== 'unreachable')
  if (outcome.status === 'done') await updateSaved(item).catch(() => {})

  return outcome
}

const lock = <T>(name: string, run: () => Promise<T>): Promise<T> => {
  if (navigator.locks) return navigator.locks.request(name, run) as Promise<T>

  // No Web Locks (Safari before 15.4): one at a time in this tab. The item ids keep a second tab from doubling.
  const before = chains.get(name) || Promise.resolve()
  const next = before.then(run, run)

  chains.set(name, next)

  return next
}

const chains = new Map<string, Promise<any>>()

/** crypto.randomUUID exists only on secure pages; a test server on plain http still has to work. */
export const newId = (): string =>
  crypto.randomUUID?.() ?? '10000000-1000-4000-8000-100000000000'.replace(/[018]/g, digit => (Number(digit) ^ (crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (Number(digit) / 4)))).toString(16))

const queue = createQueue({ store: queueStore, send, lock, newId, now: () => Date.now() })

export const { flush, retry, discard, reopenCompletion } = queue

const ownerOf = async ({ organizationId, userId }: OfflineScope): Promise<Owner> => {
  const active = await getActivePerson()

  return { scope: scopeKey({ organizationId, userId }), organizationId, userId, organizationName: active?.organizationId === organizationId ? active.organizationName : '' }
}

/** What a screen shows when an item isn't done. */
export const NOT_KEPT = 'There is no connection, and this phone can’t keep it to send later. Keep this page open and try again when you’re connected.'
export const QUEUE_FULL = 'This phone is already holding as much unsent work as it can. Connect to send it, then try again.'

export type Outcome = Exclude<Submitted, { status: 'full' }> | { status: 'failed'; error: string }

/**
 * Sends work through the queue: on the phone first, then to the server. Where the phone can't keep anything (storage
 * blocked or full) it goes straight to the server instead, and the person is told if it can't.
 */
export const submitWork = async (person: OfflineScope, items: NewItem[]): Promise<Outcome> => {
  try {
    const outcome = await queue.submit(await ownerOf(person), items, PATIENCE_MS)

    if (outcome.status !== 'full') return outcome

    return { status: 'failed', error: QUEUE_FULL }
  } catch (error) {
    console.error('[field] the phone could not keep this', error)

    let first: Outcome | null = null

    for (const { photo, id, ...item } of items) {
      const whole = { ...item, id: id || newId(), v: 1, organizationId: person.organizationId, userId: person.userId, createdAt: Date.now() } as QueueItem
      const outcome = await post(whole, photo && { file: new Blob([photo.bytes], { type: photo.type }), name: photo.name }).catch(() => ({ status: 'unreachable' as const }))

      first ??= outcome.status === 'done' ? outcome : outcome.status === 'rejected' ? { ...outcome, detail: outcome.detail, id: whole.id } : { status: 'failed', error: NOT_KEPT }
      if (first.status !== 'done') return first
    }

    return first!
  }
}

export const submitAnswers = async (person: OfflineScope, about: Pick<NewItem, 'group' | 'label' | 'href'>, inspectionId: string, answers: Record<string, SentAnswer>): Promise<Outcome> => {
  try {
    const outcome = await queue.submitAnswers(await ownerOf(person), about, inspectionId, answers, PATIENCE_MS)

    if (outcome.status !== 'full') return outcome

    return { status: 'failed', error: QUEUE_FULL }
  } catch {
    return submitWork(person, [{ ...about, kind: 'inspection.answers', payload: { inspectionId, answers } }])
  }
}

/** A photo as a queue item. Its bytes are read now: the file handle is gone once the page closes. */
export const photoItem = async (file: File, about: Pick<NewItem, 'group' | 'href'> & { id?: string; target: string; targetId: string; description?: string }): Promise<NewItem> => ({
  id: about.id,
  kind: 'photo',
  group: about.group,
  label: 'Photo',
  href: about.href,
  payload: { target: about.target, targetId: about.targetId, description: about.description || '', size: file.size },
  photo: { bytes: await file.arrayBuffer(), type: file.type, name: file.name }
})

/** The unsent photos of one record, as files again. */
export const queuedPhotos = async (scope: string, group: string) => {
  const items = (await queueStore.list(scope)).filter(item => item.kind === 'photo' && item.group === group)
  const stored = await offlineDb().photos.bulkGet(items.map(item => item.id))

  return stored.flatMap(photo => (photo ? [new File([photo.bytes], photo.name, { type: photo.type })] : []))
}

/** Sends a photo now, without keeping it: for reports that aren't queued. */
export const sendPhotoNow = async (person: OfflineScope, file: File, about: { target: string; targetId: string }) => {
  const outcome = await post({ ...person, id: newId(), kind: 'photo', payload: about } as unknown as QueueItem, { file, name: file.name }).catch(() => null)

  return outcome?.status === 'done'
}

// ---------------------------------------------------------------------------------------------------------------------
// The saved copies
// ---------------------------------------------------------------------------------------------------------------------

/** Someone is using the Field app here, confirmed by the server: the offline pages open for them from now on. */
export const startPerson = async (person: OfflineScope & { organizationName: string; personName: string }) => {
  const scope = scopeKey(person)

  // Whoever used this phone before: what they could read goes. What they haven't sent stays, for them.
  await offlineDb().cache.where('scope').notEqual(scope).delete()
  await setActivePerson({ organizationId: person.organizationId, userId: person.userId, organizationName: person.organizationName, personName: person.personName, seenAt: Date.now() })
  void navigator.storage?.persist?.().catch(() => {})
}

let refreshing: Promise<boolean> | null = null

/** Fetches the saved copies again. False when they couldn't be. */
export const refreshSaved = (person: OfflineScope): Promise<boolean> =>
  (refreshing ??= (async () => {
    const answer = await request(FIELD_OFFLINE_DATA_PATH, {}, SEND_MS).catch(() => null)
    const bundle = answer?.status === 200 ? (answer.body as OfflineBundle | null) : null

    if (!bundle || bundle.organizationId !== person.organizationId || bundle.userId !== person.userId) return false

    const scope = scopeKey(person)
    const savedAt = Date.now()
    const db = offlineDb()

    await db.transaction('rw', db.cache, db.meta, async () => {
      // Signed out, or someone else started, while this was on its way.
      const active = (await db.meta.get(ACTIVE_KEY))?.value

      if (!active || scopeKey(active) !== scope) return

      for (const domain of OFFLINE_DOMAIN_KEYS) {
        const data = bundle.domains[domain]

        if (data === null) await db.cache.delete(cacheKey(scope, domain))
        else if (data) await db.cache.put({ key: cacheKey(scope, domain), scope, domain, savedAt, data })
      }

      await db.meta.put({ key: ACTIVE_KEY, value: { ...active, seenAt: savedAt } })
      await db.meta.put({ key: 'refreshed', value: { scope, at: savedAt, locationId: bundle.locationId, locations: bundle.locations } })
    })

    return true
  })().finally(() => {
    refreshing = null
  }))

export type Refreshed = { scope: string; at: number; locationId: string | null; locations: Array<{ id: string; name: string }> }

export const lastRefresh = async (person: OfflineScope): Promise<Refreshed | null> => {
  const value = (await offlineDb().meta.get('refreshed'))?.value as Refreshed | undefined

  return value?.scope === scopeKey(person) ? value : null
}

export const refreshIfOld = async (person: OfflineScope & { locationId: string | null }) => {
  const last = await lastRefresh(person)

  if (!last || Date.now() - last.at > OFFLINE_REFRESH_MS || last.locationId !== person.locationId) await refreshSaved(person)
}

/** One saved part, or null when there is none, it is too old to trust, or the person may not see it. */
export const readSaved = async <D extends OfflineDomain>(person: OfflineScope, domain: D): Promise<{ savedAt: number; data: NonNullable<OfflineDomainData[D]> } | null> => {
  const row = await offlineDb().cache.get(cacheKey(scopeKey(person), domain))

  if (!row) return null

  if (!cacheFresh(domain, row.savedAt, Date.now())) {
    await offlineDb().cache.delete(row.key)

    return null
  }

  return { savedAt: row.savedAt, data: row.data }
}

/**
 * Signing out: notifications stop, the offline pages stop opening and the saved copies go. Unsent work stays on the phone, unseen by
 * anyone else, and is sent when the same person signs in here again.
 */
export const forgetPerson = async () => {
  // First, while the server still knows who this is. It never holds up signing out for long.
  await turnPushOff().catch(() => {})

  const db = offlineDb()

  await db.transaction('rw', db.meta, db.cache, async () => {
    await db.meta.bulkDelete([ACTIVE_KEY, 'refreshed'])
    await db.cache.clear()
  })
}

export const unsentItems = (person: OfflineScope) => queueStore.list(scopeKey(person))

export type { FlushStatus }
