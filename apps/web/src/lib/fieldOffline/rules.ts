/**
 * Field slice F7a (docs/PORT_F7_FIELD_OFFLINE.md): the rules of working without a connection. Pure, so the browser,
 * the server and the tests share them.
 *
 * - What may be kept on the phone to read (OFFLINE_DOMAINS), for how long, and how much of it.
 * - What may be written offline (QUEUE_KINDS). Everything else needs a connection (ONLINE_ONLY).
 * - How the queue behaves: order, resending, rejections, and merging inspection answers.
 */

export const FIELD_SYNC_PATH = '/field/offline/sync'
export const FIELD_OFFLINE_PHOTO_PATH = '/field/offline/photos'
export const FIELD_OFFLINE_DATA_PATH = '/field/offline/data'
export const FIELD_OFFLINE_ME_PATH = '/field/offline/me'
export const FIELD_UNSENT_PATH = '/field/unsent'

/** The page the service worker shows for a Field address it can't reach. It holds no one's data. */
export const FIELD_SHELL_PATH = '/field-offline'
export const FIELD_WORKER_PATH = '/field-sw.js'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export const isId = (value: unknown): value is string => typeof value === 'string' && UUID.test(value)

const HOUR = 3_600_000
const DAY = 24 * HOUR

// ---------------------------------------------------------------------------------------------------------------------
// Whose data
// ---------------------------------------------------------------------------------------------------------------------

export type OfflineScope = { organizationId: string; userId: string }

/** Everything kept on a phone is filed under one person in one company. */
export const scopeKey = (scope: OfflineScope) => `${scope.organizationId}:${scope.userId}`

/** The person the offline pages open for: the last one the server confirmed here, and not signed out since. */
export type ActivePerson = OfflineScope & { organizationName: string; personName: string; seenAt: number }

/** After this long without reaching the server, the offline pages ask for a connection instead of opening. */
export const OFFLINE_SESSION_MS = 7 * DAY

export const activePersonValid = (person: ActivePerson | null | undefined, now: number): person is ActivePerson =>
  Boolean(person && isId(person.organizationId) && isId(person.userId) && now - person.seenAt <= OFFLINE_SESSION_MS)

// ---------------------------------------------------------------------------------------------------------------------
// The read cache
// ---------------------------------------------------------------------------------------------------------------------

export type OfflineDomain = 'forms' | 'inspections' | 'reports' | 'emergency' | 'sds' | 'loto'

/**
 * What is kept to read, how long it may be shown, and its limits. LOTO procedures expire sooner than the rest: an
 * out-of-date isolation step is more dangerous than none.
 */
export const OFFLINE_DOMAINS: Record<OfflineDomain, { label: string; maxAgeMs: number; maxItems: number; maxBytes: number }> = {
  forms: { label: 'Forms', maxAgeMs: 7 * DAY, maxItems: 150, maxBytes: 3_000_000 },
  inspections: { label: 'Inspections', maxAgeMs: 7 * DAY, maxItems: 40, maxBytes: 2_000_000 },
  reports: { label: 'Hazard and observation forms', maxAgeMs: 7 * DAY, maxItems: 1, maxBytes: 1_000_000 },
  emergency: { label: 'Emergency numbers and procedures', maxAgeMs: 7 * DAY, maxItems: 100, maxBytes: 1_000_000 },
  sds: { label: 'SDS', maxAgeMs: 7 * DAY, maxItems: 300, maxBytes: 1_500_000 },
  loto: { label: 'LOTO procedures', maxAgeMs: DAY, maxItems: 60, maxBytes: 2_000_000 }
}

export const OFFLINE_DOMAIN_KEYS = Object.keys(OFFLINE_DOMAINS) as OfflineDomain[]

/** The saved copy is refreshed when the app opens and it is older than this. */
export const OFFLINE_REFRESH_MS = 30 * 60_000

export const cacheFresh = (domain: OfflineDomain, savedAt: number, now: number) => now - savedAt <= OFFLINE_DOMAINS[domain].maxAgeMs && savedAt - now < HOUR

const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value) ?? '').length

/** The first items that fit a domain's limits, and how many were left out. */
export const boundItems = <T>(domain: OfflineDomain, items: T[]) => {
  const { maxItems, maxBytes } = OFFLINE_DOMAINS[domain]
  const kept: T[] = []
  let size = 0

  for (const item of items.slice(0, maxItems)) {
    size += bytes(item)
    if (size > maxBytes) break
    kept.push(item)
  }

  return { items: kept, omitted: items.length - kept.length }
}

// ---------------------------------------------------------------------------------------------------------------------
// What can be sent later, and what can't
// ---------------------------------------------------------------------------------------------------------------------

export const QUEUE_KINDS = ['form.submit', 'inspection.answers', 'inspection.complete', 'observation.report', 'photo'] as const
export type QueueKind = (typeof QUEUE_KINDS)[number]

export const isQueueKind = (value: unknown): value is QueueKind => (QUEUE_KINDS as readonly unknown[]).includes(value)

/** Report types that may wait on the phone. Incidents, near misses and security reports are online only, as in 1.0. */
export const QUEUEABLE_REPORTS = ['hazard', 'observation']
export const reportQueueable = (slug: string) => QUEUEABLE_REPORTS.includes(slug)
export const fieldReportHref = (slug: string) => `/field/report/${slug}`

/** Actions that must reach the server while the person waits, and why. The screens show this text. */
export const ONLINE_ONLY = {
  incident: 'Incident, near miss and security reports need a connection. What you type is kept on this phone until you send it. If someone is hurt, call for help now.',
  loto: 'Applying, verifying and removing locks needs a connection, so everyone sees the same lockout. Do not start work on a lockout that is not recorded.',
  permit: 'Permits need a connection: issuing, approving, closing, signing and entry are checked against the live permit.',
  gas_test: 'Gas tests need a connection, because a failing test suspends the permit at once. If the reading is unsafe, get everyone out now.',
  service_status: 'Taking equipment out of service or returning it needs a connection, so nobody relies on an old status. Tag unsafe equipment by hand now.',
  sign: 'Signing needs a connection, so your signature goes on the current version.',
  stop_work: 'Recording a stop work needs a connection. Stop the work and tell everyone now; record it when you’re back online.',
  alert: 'Answering an alert needs a connection. If you need help, call for it now.',
  dvir: 'Vehicle inspections need a connection for now.',
  forklift: 'Forklift checks need a connection for now.',
  supplies: 'Supply requests need a connection for now.',
  module_check: 'Crane, rigging, machine, warehouse and production line checks and reports need a connection. If something is unsafe, stop using it, tag it by hand and tell your supervisor now.',
  other: 'This needs a connection.'
} as const

export type OnlineOnlyKey = keyof typeof ONLINE_ONLY

// ---------------------------------------------------------------------------------------------------------------------
// The queue
// ---------------------------------------------------------------------------------------------------------------------

export type QueueState = 'waiting' | 'sending' | 'rejected'

export type QueueItem = {

  /** Given by the phone's store: the order things were done in. */
  seq?: number

  /** Chosen once on the phone. The server does an id once, however many times it arrives. */
  id: string
  v: 1
  scope: string
  organizationId: string
  userId: string
  organizationName: string
  kind: QueueKind

  /** The record it belongs to. Within a group, nothing goes ahead of an item that was refused. */
  group: string
  label: string

  /** The Field screen where it was written. */
  href: string | null
  payload: any
  createdAt: number
  state: QueueState
  attempts: number
  error: string | null
  detail?: any
}

/** Unsent work is never thrown away to make room: a full queue refuses new work and says so. */
export const MAX_QUEUE_ITEMS = 200
export const MAX_QUEUE_PHOTO_BYTES = 150_000_000

const bySeq = (a: QueueItem, b: QueueItem) => (a.seq || 0) - (b.seq || 0)

/** Whether an earlier item of the same record was refused (it must be dealt with first). */
export const isBlocked = (item: QueueItem, items: QueueItem[]) => items.some(other => other.state === 'rejected' && other.group === item.group && (other.seq || 0) < (item.seq || 0))

/** The next item to send: strictly in order, passing over refused items and what depends on them. */
export const nextToSend = (items: QueueItem[]) => [...items].sort(bySeq).find(item => item.state !== 'rejected' && !isBlocked(item, items)) || null

export const queueSummary = (items: QueueItem[]) => {
  const rejected = items.filter(item => item.state === 'rejected').length

  return { total: items.length, rejected, waiting: items.length - rejected }
}

/** What the server said about one item. `unreachable`: no answer, so it may or may not have arrived. */
export type SendOutcome =
  | { status: 'done'; result: any }
  | { status: 'rejected'; error: string; detail?: any }
  | { status: 'unreachable'; failed?: boolean }
  | { status: 'busy' }
  | { status: 'signed_out' }
  | { status: 'other_person' }

/** An item the server fails on this often is set aside (about five minutes), so it can't hold back the rest for good. */
export const MAX_SERVER_FAILURES = 20

/** What to do with an item after an answer. Only a clear "done" removes it. */
export const applyOutcome = (item: QueueItem, outcome: SendOutcome): { remove: true } | { remove: false; item: QueueItem; stop: boolean } => {
  if (outcome.status === 'done') return { remove: true }

  if (outcome.status === 'rejected') {
    return { remove: false, stop: false, item: { ...item, state: 'rejected', error: outcome.error || 'The server refused this.', detail: outcome.detail ?? null } }
  }

  if (outcome.status === 'unreachable' && outcome.failed && item.attempts >= MAX_SERVER_FAILURES) {
    return { remove: false, stop: false, item: { ...item, state: 'rejected', attempts: 0, error: 'The server has a problem with this. Try again later. If it keeps happening, tell your administrator.', detail: null } }
  }

  return { remove: false, stop: true, item: { ...item, state: 'waiting', error: null } }
}

/** How an HTTP answer from the sync route reads. */
export const outcomeOf = (status: number, body: any): SendOutcome => {
  if (status === 401) return { status: 'signed_out' }
  if (status === 409 && body?.code === 'other_person') return { status: 'other_person' }
  if (status === 200 && body?.status === 'done') return { status: 'done', result: body.result ?? null }
  if (status === 200 && body?.status === 'busy') return { status: 'busy' }
  if (status === 200 && body?.status === 'rejected') return { status: 'rejected', error: String(body.error || 'The server refused this.'), detail: body.detail ?? null }

  // The server was reached and broke. That is usually passing, but can be this item.
  if (status === 500) return { status: 'unreachable', failed: true }

  // Anything else (a gateway page, a deploy in progress, a crash) is not an answer about the item.
  return { status: 'unreachable' }
}

// ---------------------------------------------------------------------------------------------------------------------
// Inspection answers
// ---------------------------------------------------------------------------------------------------------------------

export type AnswerValue = { value: string | null; notes: string | null }

/** An answer with the one it replaces, so the server can tell when someone else answered in between. */
export type SentAnswer = AnswerValue & { base: AnswerValue }

const clean = (answer: Partial<AnswerValue> | null | undefined, choice: boolean) => {
  const value = String(answer?.value ?? '').trim()

  return { value: choice ? value.toLowerCase() : value.replace(/^(-?\d+),(\d+)$/, '$1.$2'), notes: String(answer?.notes ?? '').trim() }
}

const same = (a: { value: string; notes: string }, b: { value: string; notes: string }) => a.value === b.value && a.notes === b.notes

/**
 * One answer against what the server has now: keep the server's when the person didn't change it; take theirs when
 * nobody else changed it (or both agree); otherwise it is a conflict for the person to settle.
 */
export const mergeAnswer = (current: AnswerValue, sent: SentAnswer, responseType: string): 'keep' | 'take' | 'conflict' => {
  const choice = responseType === 'pass_fail_na' || responseType === 'yes_no_na'
  const now = clean(current, choice)
  const mine = clean(sent, choice)
  const before = clean(sent.base, choice)

  if (same(mine, now) || same(mine, before)) return 'keep'

  return same(now, before) ? 'take' : 'conflict'
}

export type AnswerConflict = { itemId: string; prompt: string; current: AnswerValue }

/** "Use my answers": the refused answers again, now knowingly replacing what the server has. */
export const overrideConflicts = (answers: Record<string, SentAnswer>, conflicts: AnswerConflict[]) => {
  const next = { ...answers }

  for (const conflict of conflicts) if (next[conflict.itemId]) next[conflict.itemId] = { ...next[conflict.itemId], base: conflict.current }

  return next
}

/**
 * Where new answers for an inspection go: into its last unsent answers item when that was never tried or was refused,
 * otherwise a new item. One that was tried may already have arrived, so it is resent as it was.
 */
export const answersItemToExtend = (items: QueueItem[], inspectionId: string) => {
  const last = [...items].sort(bySeq).filter(item => item.kind === 'inspection.answers' && item.payload?.inspectionId === inspectionId).pop()

  return last && (last.state === 'rejected' || (last.state === 'waiting' && last.attempts === 0)) ? last : null
}

/** Adds answers to a waiting item, keeping the earliest base. Answering a refused question again settles its conflict. */
export const extendAnswers = (item: QueueItem, added: Record<string, SentAnswer>): Record<string, SentAnswer> => {
  const settled = overrideConflicts(item.payload.answers, ((item.detail?.conflicts || []) as AnswerConflict[]).filter(conflict => conflict.itemId in added))
  const next = { ...settled }

  for (const [itemId, answer] of Object.entries(added)) next[itemId] = { ...answer, base: next[itemId]?.base ?? answer.base }

  return next
}

/** An inspection's answers as the phone has them: the saved ones with everything unsent on top, in order. */
export const overlayAnswers = (saved: Record<string, AnswerValue>, items: QueueItem[], inspectionId: string) => {
  const next = { ...saved }

  for (const item of [...items].sort(bySeq)) {
    if ((item.kind !== 'inspection.answers' && item.kind !== 'inspection.complete') || item.payload?.inspectionId !== inspectionId) continue

    for (const [itemId, answer] of Object.entries((item.payload.answers || {}) as Record<string, SentAnswer>)) if (itemId in next) next[itemId] = { value: answer.value, notes: answer.notes }
  }

  return next
}

// ---------------------------------------------------------------------------------------------------------------------
// The offline pages
// ---------------------------------------------------------------------------------------------------------------------

export type OfflineView =
  | { view: 'home' | 'forms' | 'inspections' | 'report' | 'emergency' | 'sds' | 'loto' | 'unsent' }
  | { view: 'form' | 'inspection' | 'procedure' | 'chemical' | 'loto_procedure'; id: string }
  | { view: 'report_kind'; slug: string }
  | { view: 'online_only'; reason: OnlineOnlyKey }

/** Which offline page a Field address shows. `path` is without the base path. */
export const offlineView = (path: string): OfflineView => {
  const parts = path.replace(/[?#].*$/, '').replace(/\/+$/, '').split('/').filter(Boolean)
  const [root, area, id, more] = parts

  if (root !== 'field') return { view: 'online_only', reason: 'other' }
  if (!area) return { view: 'home' }

  if (area === 'unsent') return { view: 'unsent' }
  if (area === 'forms' && !id) return { view: 'forms' }
  if (area === 'forms' && isId(id) && !more) return { view: 'form', id }
  if (area === 'inspections' && !id) return { view: 'inspections' }
  if (area === 'inspections' && isId(id) && !more) return { view: 'inspection', id }
  if (area === 'report' && !id) return { view: 'report' }
  if (area === 'report' && !more) return reportQueueable(id) ? { view: 'report_kind', slug: id } : { view: 'online_only', reason: 'incident' }
  if (area === 'emergency' && !id) return { view: 'emergency' }
  if (area === 'emergency' && isId(id) && !more) return { view: 'procedure', id }
  if (area === 'sds' && !id) return { view: 'sds' }
  if (area === 'sds' && isId(id) && !more) return { view: 'chemical', id }
  if (area === 'loto' && !id) return { view: 'loto' }
  if (area === 'loto' && isId(id) && !more) return { view: 'loto_procedure', id }
  if (area === 'loto') return { view: 'online_only', reason: 'loto' }
  if (area === 'permits') return { view: 'online_only', reason: 'permit' }
  if (area === 'equipment') return { view: 'online_only', reason: 'service_status' }
  if (area === 'dvir' || area === 'fleet') return { view: 'online_only', reason: 'dvir' }
  if (area === 'forklifts') return { view: 'online_only', reason: 'forklift' }
  if (area === 'supplies') return { view: 'online_only', reason: 'supplies' }
  if (['cranes', 'machines', 'warehouse', 'manufacturing'].includes(area)) return { view: 'online_only', reason: 'module_check' }

  return { view: 'online_only', reason: 'other' }
}
