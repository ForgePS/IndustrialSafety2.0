import { answersItemToExtend, applyOutcome, extendAnswers, MAX_QUEUE_ITEMS, MAX_QUEUE_PHOTO_BYTES, nextToSend, type QueueItem, type SendOutcome, type SentAnswer } from '@/lib/fieldOffline/rules'

/**
 * Field slice F7a: the queue itself, over a store and a way to send (both passed in, so the tests run it without a
 * browser). An item is written to the phone before it is first sent and leaves only when the server says it is done,
 * so closing the app or losing the answer can't lose it; the item's id stops it being done twice.
 */

export type QueuePhoto = { id: string; scope: string; bytes: ArrayBuffer; type: string; name: string }
export type QueueChange = { put?: QueueItem[]; add?: QueueItem[]; remove?: string[]; photos?: QueuePhoto[] }

export type QueueStore = {
  list: (scope: string) => Promise<QueueItem[]>

  /** Reads and changes one person's queue in one transaction. */
  change: <T>(scope: string, decide: (items: QueueItem[]) => { change: QueueChange; result: T }) => Promise<T>
}

export type Send = (item: QueueItem) => Promise<SendOutcome>
export type FlushStatus = 'idle' | 'unreachable' | 'busy' | 'signed_out' | 'other_person'

export type Owner = Pick<QueueItem, 'scope' | 'organizationId' | 'userId' | 'organizationName'>

/** `id` is given when the record's answers already name it (a photo on a form). */
export type NewItem = Pick<QueueItem, 'kind' | 'group' | 'label' | 'href' | 'payload'> & { id?: string; photo?: Omit<QueuePhoto, 'id' | 'scope'> }

export type Submitted =
  | { status: 'done'; result: any }
  | { status: 'rejected'; error: string; detail: any; id: string }

  /** Kept on the phone, to be sent later. */
  | { status: 'queued'; id: string; reason: Exclude<FlushStatus, 'idle'> | 'blocked' }
  | { status: 'full' }

const withoutPhotos = (answers: Record<string, unknown>, photos: Set<string>) =>
  Object.fromEntries(Object.entries(answers || {}).map(([key, value]) => [key, Array.isArray(value) ? value.filter(entry => !photos.has(String(entry))) : value]))

export const createQueue = ({
  store,
  send,
  lock,
  newId,
  now
}: {
  store: QueueStore
  send: Send

  /** Runs one sender at a time per person, across the app's open tabs. */
  lock: <T>(name: string, run: () => Promise<T>) => Promise<T>
  newId: () => string
  now: () => number
}) => {
  const results = new Map<string, any>()

  const build = (owner: Owner, { id, kind, group, label, href, payload }: NewItem): QueueItem => ({
    ...owner,
    kind,
    group,
    label,
    href,
    payload,
    id: id || newId(),
    v: 1,
    createdAt: now(),
    state: 'waiting',
    attempts: 0,
    error: null,
    detail: null
  })

  /** Sends everything that can go, in order. Stops at the first item without an answer. */
  const flush = (scope: string): Promise<FlushStatus> =>
    lock(`forge-field-queue:${scope}`, async () => {
      for (;;) {
        const item = await store.change(scope, items => {
          const next = nextToSend(items)

          if (!next) return { change: {}, result: null }
          const sending: QueueItem = { ...next, state: 'sending', attempts: next.attempts + 1 }

          return { change: { put: [sending] }, result: sending }
        })

        if (!item) return 'idle'

        const outcome = await send(item).catch((): SendOutcome => ({ status: 'unreachable' }))
        const next = applyOutcome(item, outcome)

        if (outcome.status === 'done') results.set(item.id, outcome.result)

        await store.change(scope, items => {
          // Discarded while it was being sent: leave it gone.
          if (!items.some(row => row.id === item.id)) return { change: {}, result: null }

          return { change: next.remove ? { remove: [item.id] } : { put: [next.item] }, result: null }
        })

        if (!next.remove && next.stop) return outcome.status as FlushStatus
      }
    })

  /** How one item stands after `flushed`, or after `patience` when the network is slow (it is still being sent then). */
  const outcomeFor = async (scope: string, id: string, patience?: number): Promise<Submitted> => {
    const flushed = flush(scope)
    const status = await (patience ? Promise.race([flushed, new Promise<FlushStatus>(resolve => setTimeout(() => resolve('unreachable'), patience))]) : flushed)
    const item = (await store.list(scope)).find(row => row.id === id)

    if (!item) {
      const result = results.get(id) ?? null

      results.delete(id)

      return { status: 'done', result }
    }

    if (item.state === 'rejected') return { status: 'rejected', error: item.error || 'The server refused this.', detail: item.detail, id }

    return { status: 'queued', id, reason: status === 'idle' ? 'blocked' : status }
  }

  const photoBytes = (items: QueueItem[]) => items.reduce((total, item) => total + (item.kind === 'photo' ? Number(item.payload?.size) || 0 : 0), 0)
  const fits = (items: QueueItem[]) => items.length <= MAX_QUEUE_ITEMS && photoBytes(items) <= MAX_QUEUE_PHOTO_BYTES

  /** Writes items to the phone, all or none, without sending them. */
  const add = async (owner: Owner, items: NewItem[]): Promise<QueueItem[] | null> => {
    const added = items.map(item => build(owner, item))
    const photos = items.flatMap((item, index) => (item.photo ? [{ id: added[index].id, scope: owner.scope, ...item.photo }] : []))

    return store.change(owner.scope, existing => (fits([...existing, ...added]) ? { change: { add: added, photos }, result: added } : { change: {}, result: null }))
  }

  /** Writes items to the phone, then tries to send. Answers for the first; the rest (its photos) follow in the queue. */
  const submit = async (owner: Owner, items: NewItem[], patience?: number): Promise<Submitted> => {
    const added = await add(owner, items)

    return added ? outcomeFor(owner.scope, added[0].id, patience) : { status: 'full' }
  }

  /** Inspection answers: gathered into one waiting item, so a day of taps isn't a day of requests. */
  const submitAnswers = async (owner: Owner, item: Omit<NewItem, 'kind' | 'payload' | 'id' | 'photo'>, inspectionId: string, answers: Record<string, SentAnswer>, patience?: number): Promise<Submitted> => {
    const id = newId()

    const kept = await store.change(owner.scope, items => {
      const earlier = answersItemToExtend(items, inspectionId)

      if (earlier) {
        // A changed item gets a new id: the old one may already have a receipt.
        const merged: QueueItem = { ...earlier, id, state: 'waiting', attempts: 0, error: null, detail: null, payload: { inspectionId, answers: extendAnswers(earlier, answers) } }

        return { change: { put: [merged] }, result: true }
      }

      const added = build(owner, { ...item, id, kind: 'inspection.answers', payload: { inspectionId, answers } })

      return fits([...items, added]) ? { change: { add: [added] }, result: true } : { change: {}, result: false }
    })

    return kept ? outcomeFor(owner.scope, id, patience) : { status: 'full' }
  }

  /**
   * Opens a refused completion again: what it had answered goes back to being answers, so nothing typed is lost.
   * Conflicts stay for the person to settle.
   */
  const reopenCompletion = (scope: string, id: string) =>
    store.change<QueueItem | null>(scope, items => {
      const item = items.find(row => row.id === id && row.kind === 'inspection.complete')

      if (!item) return { change: {}, result: null }

      const changed = Object.fromEntries(
        Object.entries(item.payload.answers as Record<string, SentAnswer>).filter(([, answer]) => (answer.value || '') !== (answer.base.value || '') || (answer.notes || '').trim() !== (answer.base.notes || '').trim())
      )

      if (!Object.keys(changed).length) return { change: { remove: [id] }, result: item }

      const conflicts = item.detail?.conflicts?.length ? { state: 'rejected' as const } : { state: 'waiting' as const, error: null, detail: null }

      return { change: { put: [{ ...item, id: newId(), kind: 'inspection.answers', attempts: 0, ...conflicts, payload: { inspectionId: item.payload.inspectionId, answers: changed } }] }, result: item }
    })

  /** Sends a refused item again, optionally changed. */
  const retry = async (scope: string, id: string, change?: (payload: any) => any): Promise<Submitted> => {
    // A changed item gets a new id, as above.
    const nextId = newId()

    const found = await store.change(scope, items => {
      const item = items.find(row => row.id === id && row.state !== 'sending')

      if (!item) return { change: {}, result: false }

      return { change: { put: [{ ...item, id: change ? nextId : item.id, payload: change ? change(item.payload) : item.payload, state: 'waiting', error: null, detail: null }] }, result: true }
    })

    if (!found) return { status: 'done', result: null }

    return outcomeFor(scope, change ? nextId : id)
  }

  /** Throws items away: only ever because the person asked, or because a replacement holds the same work. */
  const discard = (scope: string, which: (item: QueueItem) => boolean) =>
    store.change(scope, items => {
      const gone = items.filter(which)
      const photos = new Set(gone.filter(item => item.kind === 'photo').map(item => item.id))

      // A waiting form stops naming a photo that will never arrive.
      const put = items
        .filter(item => photos.size && item.kind === 'form.submit' && item.attempts === 0 && !gone.includes(item))
        .map(item => ({ ...item, payload: { ...item.payload, answers: withoutPhotos(item.payload.answers, photos) } }))

      return { change: { remove: gone.map(item => item.id), put }, result: gone }
    })

  return { flush, add, submit, submitAnswers, reopenCompletion, retry, discard }
}

export type FieldQueue = ReturnType<typeof createQueue>
