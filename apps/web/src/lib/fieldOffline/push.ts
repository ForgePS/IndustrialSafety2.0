'use client'

import { appPath } from '@/lib/appPath'
import { offlineDb } from '@/lib/fieldOffline/db'
import type { OfflineScope } from '@/lib/fieldOffline/rules'

/**
 * Field slice F8b: this browser's push subscription. A browser has one for the Field app, whoever is signed in, so the
 * server knows whose it is (a phone is shared) and this only keeps the browser and the server in step.
 */

const PUSH_PATH = '/field/push'

/** Kept on the phone: whose the subscription is, so opening a page doesn't ask the server each time. */
const PUSH_KEY = 'push'
const CHECK_MS = 24 * 60 * 60_000

type Kept = { userId: string; endpoint: string; at: number }

/** Why the switch can't be used here. */
export type PushBlock = 'install' | 'unsupported' | 'denied' | 'update' | 'server' | 'offline'
export type PushState = { on: boolean } | { block: PushBlock }

const PUSH_ERROR = 'That did not work. Check your connection and try again.'

const isIos = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
const isInstalled = () => window.matchMedia('(display-mode: standalone)').matches || (navigator as any).standalone === true

const remember = async (kept: Kept | null) => {
  // Without storage (blocked or full) the server is asked each time instead.
  await (kept ? offlineDb().meta.put({ key: PUSH_KEY, value: kept }).then(() => {}) : offlineDb().meta.delete(PUSH_KEY)).catch(() => {})
}

const remembered = async (): Promise<Kept | null> => (await offlineDb().meta.get(PUSH_KEY).catch(() => null))?.value ?? null

const ask = async (body: Record<string, unknown>, timeout = 15_000) => {
  const response = await fetch(appPath(PUSH_PATH), { method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeout) })

  return { status: response.status, body: await response.json().catch(() => null) }
}

const within = <T>(work: Promise<T>, ms: number): Promise<T | null> => Promise.race([work, new Promise<null>(resolve => setTimeout(() => resolve(null), ms))])

let before: Promise<unknown> = Promise.resolve()

/**
 * One change at a time, in every open window: the check on opening a page must not take a subscription the person is
 * just turning on for one somebody left behind.
 */
const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
  if (navigator.locks) return navigator.locks.request('forge-field-push', work) as Promise<T>
  const next = before.then(work, work)

  before = next

  return next
}

/** The Field worker's registration, without waiting for one that isn't there (a development server, an old browser). */
const registered = async () => (navigator.serviceWorker && 'PushManager' in window ? ((await navigator.serviceWorker.getRegistration(appPath('/field')).catch(() => undefined)) ?? null) : null)

const currentPhone = async () => (await registered())?.pushManager.getSubscription() ?? null

/** Whether the worker in charge can show notifications. One from before slice F8b doesn't answer. */
const workerCanPush = (registration: ServiceWorkerRegistration) =>
  new Promise<boolean>(resolve => {
    const { port1, port2 } = new MessageChannel()

    port1.onmessage = () => resolve(true)
    setTimeout(() => resolve(false), 3000)
    registration.active?.postMessage({ type: 'CAN_PUSH' }, [port2])
  })

const toBytes = (key: string) => Uint8Array.from(atob(key.replace(/-/g, '+').replace(/_/g, '/')), char => char.charCodeAt(0))
const toText = (bytes: ArrayBuffer | null) => (bytes ? btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') : '')

const madeWith = (phone: PushSubscription, publicKey: string) => {
  const key = toText(phone.options?.applicationServerKey ?? null)

  // Some browsers don't say; then only the push service can tell.
  return !key || key === publicKey
}

const save = async (person: OfflineScope, phone: PushSubscription, replaces: string | null) => {
  const answer = await ask({ action: 'on', organizationId: person.organizationId, userId: person.userId, endpoint: phone.endpoint, p256dh: toText(phone.getKey('p256dh')), auth: toText(phone.getKey('auth')), ...(replaces && replaces !== phone.endpoint ? { replaces } : {}) })

  if (answer.status !== 200) return (answer.body?.error as string) || PUSH_ERROR
  await remember({ userId: person.userId, endpoint: phone.endpoint, at: Date.now() })

  return null
}

const subscribe = (registration: ServiceWorkerRegistration, publicKey: string) => registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: toBytes(publicKey) })

/** What the switch on Me shows. */
export const pushState = async (person: OfflineScope, publicKey: string | null): Promise<PushState> => {
  if (!publicKey) return { block: 'server' }

  if (!('Notification' in window) || !('PushManager' in window) || !navigator.serviceWorker) return { block: isIos() && !isInstalled() ? 'install' : 'unsupported' }
  if (Notification.permission === 'denied') return { block: 'denied' }

  const registration = await within(navigator.serviceWorker.ready, 10_000)

  if (!registration) return { block: 'unsupported' }
  if (!(await workerCanPush(registration))) return { block: 'update' }

  const phone = await registration.pushManager.getSubscription()

  if (!phone || Notification.permission !== 'granted') return { on: false }
  const answer = await ask({ action: 'status', organizationId: person.organizationId, userId: person.userId, endpoint: phone.endpoint }).catch(() => null)

  if (!answer) return { block: 'offline' }

  return { on: answer.status === 200 && Boolean(answer.body?.on) }
}

/** From a tap only: browsers refuse to ask for permission otherwise. Returns what went wrong, or null. */
export const turnPushOn = async (person: OfflineScope, publicKey: string): Promise<string | null> => {
  const permission = await Notification.requestPermission()

  if (permission === 'denied') return 'This phone is set to block notifications from Forge Field.'
  if (permission !== 'granted') return 'Your phone needs your permission to show notifications. Turn it on again and choose Allow.'

  return inTurn(() => subscribeHere(person, publicKey))
}

const subscribeHere = async (person: OfflineScope, publicKey: string): Promise<string | null> => {
  const registration = await navigator.serviceWorker.ready
  const earlier = await registration.pushManager.getSubscription()
  let phone = earlier

  try {
    if (phone && !madeWith(phone, publicKey)) {
      await phone.unsubscribe()
      phone = null
    }

    phone ??= await subscribe(registration, publicKey)
  } catch (error) {
    console.error('[field] this browser refused push', error)

    return 'This browser could not turn on notifications.'
  }

  const problem = await save(person, phone, earlier?.endpoint || null).catch(() => PUSH_ERROR)

  // Not known to the server, so nothing could ever arrive: don't leave the browser half on.
  if (problem && phone !== earlier) await phone.unsubscribe().catch(() => {})

  return problem
}

/** Off for the open company. The browser's subscription goes with the last one. */
export const turnPushOffHere = (person: OfflineScope): Promise<string | null> => inTurn(() => unsubscribeHere(person))

const unsubscribeHere = async (person: OfflineScope): Promise<string | null> => {
  const phone = await currentPhone()

  if (!phone) return null
  const answer = await ask({ action: 'off', organizationId: person.organizationId, userId: person.userId, endpoint: phone.endpoint }).catch(() => null)

  if (answer?.status !== 200) return PUSH_ERROR

  if (!answer.body?.left) {
    await phone.unsubscribe().catch(() => {})
    await remember(null)
  }

  return null
}

/** Signing out. The browser's own subscription ends even when the server can't be told; it finds out at the next send. */
export const turnPushOff = async () => {
  const phone = await currentPhone()

  if (!phone) return
  await ask({ action: 'forget', endpoint: phone.endpoint }, 4000).catch(() => null)
  await phone.unsubscribe().catch(() => {})
  await remember(null)
}

/**
 * On every live Field page: a subscription another person left here is ended, and this person's own is renewed when the
 * browser replaced it or the server's key changed. Asks the server at most once a day while nothing changed.
 */
export const keepPush = async (person: OfflineScope) => {
  if (navigator.onLine) await inTurn(() => checkPhone(person))
}

const checkPhone = async (person: OfflineScope) => {
  const [phone, kept] = await Promise.all([currentPhone(), remembered()])
  const mine = kept?.userId === person.userId ? kept : null

  if (!phone && !mine) return
  if (phone && mine?.endpoint === phone.endpoint && Date.now() - mine.at < CHECK_MS) return

  if (phone && kept && !mine) return turnPushOffForOther(phone)

  // About the endpoint the server knows, which the browser may have replaced since.
  const answer = await ask({ action: 'status', organizationId: person.organizationId, userId: person.userId, endpoint: mine?.endpoint || phone!.endpoint }).catch(() => null)

  if (answer?.status !== 200) return
  const { publicKey, on, left, others } = answer.body as { publicKey: string | null; on: boolean; left: boolean; others: boolean }
  const seen = { userId: person.userId, at: Date.now() }

  if (!mine) {
    // This phone's own note is gone (its storage was cleared): the server says whose it is.
    if (phone && left && !others) return remember({ ...seen, endpoint: phone.endpoint })

    return phone ? turnPushOffForOther(phone) : undefined
  }

  if (Notification.permission !== 'granted') return phone ? undefined : remember(null)
  if (!publicKey) return
  if (phone && left && phone.endpoint === mine.endpoint && madeWith(phone, publicKey)) return remember({ ...seen, endpoint: phone.endpoint })

  // On only for another of their companies: it is renewed from there, so this one stays off.
  if (left && !on) return
  const registration = await registered()

  if (!registration) return
  const usable = phone && madeWith(phone, publicKey)

  if (phone && !usable) await phone.unsubscribe()
  const renewed = usable ? phone : await subscribe(registration, publicKey)
  const problem = await save(person, renewed, mine.endpoint).catch(() => PUSH_ERROR)

  // Signed out meanwhile, for one: nothing may stay on that the server doesn't know.
  if (problem && !usable) await renewed.unsubscribe().catch(() => {})
}

const turnPushOffForOther = async (phone: PushSubscription) => {
  await phone.unsubscribe().catch(() => {})
  await remember(null)
}
