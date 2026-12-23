/**
 * Field slice F8b (docs/PORT_F8B_FIELD_PUSH.md): what a push notification may say, where it may be sent and what it
 * opens. Pure: no "@/" imports, so the rules tests load it directly.
 */

/** Who runs the push services of the browsers people use. The server never calls any other address. */
const PUSH_HOSTS = ['fcm.googleapis.com', 'web.push.apple.com', 'updates.push.services.mozilla.com']
const PUSH_HOST_SUFFIXES = ['.push.apple.com', '.push.services.mozilla.com', '.notify.windows.com']

/**
 * A subscription's endpoint is a URL the browser gives us and the server later calls. Only HTTPS, on the default port,
 * on a known push service: anything else could point the server at an address inside the network.
 */
export const pushEndpoint = (value: unknown): URL | null => {
  if (typeof value !== 'string' || !value || value.length > 1000 || /[\s\\]/.test(value)) return null

  try {
    const url = new URL(value)
    const known = PUSH_HOSTS.includes(url.hostname) || PUSH_HOST_SUFFIXES.some(suffix => url.hostname.endsWith(suffix))

    return url.protocol === 'https:' && !url.port && !url.username && !url.password && !url.hash && url.pathname.length > 1 && known ? url : null
  } catch {
    return null
  }
}

/** An uncompressed P-256 public key and a 16-byte secret, as browsers give them. */
export const isPushKey = (value: unknown): value is string => typeof value === 'string' && /^B[A-Za-z0-9_-]{86}$/.test(value)
export const isPushSecret = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9_-]{22}$/.test(value)

export type PushSubscriptionInput = { endpoint: string; p256dh: string; auth: string }

export const cleanSubscription = (input: any): PushSubscriptionInput | null =>
  pushEndpoint(input?.endpoint) && isPushKey(input.p256dh) && isPushSecret(input.auth) ? { endpoint: input.endpoint, p256dh: input.p256dh, auth: input.auth } : null

export type PushEvent = {
  source_module: string
  event_type: string
  resource_id: string | null

  /** False when a scheduled job raised it. */
  by_person: boolean
  is_drill: boolean
  event_at: string
}

export type PushKind = 'emergency' | 'all_clear' | 'help' | 'work' | 'message' | 'announcement' | 'alert'

export const pushKind = ({ source_module, event_type }: Pick<PushEvent, 'source_module' | 'event_type'>): PushKind => {
  if (source_module === 'emergency_alerts') return event_type === 'emergency_alert_need_help' ? 'help' : event_type === 'emergency_alert_all_clear' ? 'all_clear' : 'emergency'
  if (event_type === 'message_received') return 'message'
  if (event_type.startsWith('announcement_')) return 'announcement'

  // My Work doesn't list cleaning tasks, so a push about one opens the alerts, which link to it.
  if (source_module === 'sanitation') return 'alert'

  return /(^|_)(re)?assign(ed|ment)(_|$)/.test(event_type) ? 'work' : 'alert'
}

/** What the phone shows. Kept short: `at` lets the worker tell an older message that arrives late. */
export type PushMessage = { title: string; body: string; url: string; tag: string; at: number; urgent?: true; quiet?: true }

const TEXT: Record<PushKind, { title: string; body: string; url: string }> = {
  emergency: { title: 'Emergency alert', body: 'Open Forge Field now to read it.', url: '/field/emergency' },
  all_clear: { title: 'Emergency alert: all clear', body: 'Open Forge Field for the details.', url: '/field/emergency' },
  help: { title: 'Someone needs help', body: 'An answer to an emergency alert needs you. Open Forge Field.', url: '/field/emergency' },
  work: { title: 'New work for you', body: 'Open Forge Field to see it.', url: '/field/work' },
  message: { title: 'New message', body: 'Open Forge Field to read it.', url: '/field/messages' },
  announcement: { title: 'New announcement', body: 'Open Forge Field to read it.', url: '/field/alerts' },
  alert: { title: 'New alert', body: 'Open Forge Field to read it.', url: '/field/alerts' }
}

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/

/**
 * A push names no person, company, place or record, because a phone can be shared and shows it while locked: it only
 * says there is something to read, and the app shows it after its own checks.
 *
 * `companies`: how many companies the person is in. With more than one, another may be open on the phone and an alert's
 * own page would not be found, so it opens the list of alerts, which covers all of them.
 */
export const pushMessage = (event: PushEvent, companies = 1): PushMessage => {
  const kind = pushKind(event)
  const { title, body, url } = TEXT[kind]
  const emergency = kind === 'emergency' || kind === 'all_clear' || kind === 'help'
  const alertId = emergency && event.resource_id && UUID.test(event.resource_id) ? event.resource_id : null

  return {
    title: emergency && event.is_drill ? 'Drill: ' + title[0].toLowerCase() + title.slice(1) : title,
    body,
    url: companies > 1 ? '/field/alerts' : alertId ? `/field/emergency/alerts/${alertId}` : url,

    // One alert's messages replace each other on the phone, but a call for help never hides behind an update.
    tag: emergency ? `forge-${kind === 'help' ? 'help' : 'emergency'}-${alertId || 'all'}` : `forge-${kind}`,
    at: Date.parse(event.event_at) || 0,
    ...(emergency ? { urgent: true as const } : {}),

    // Reminders from scheduled jobs come at any hour: they show without a sound.
    ...(!emergency && !event.by_person && kind !== 'announcement' ? { quiet: true as const } : {})
  }
}

export type PushResult = 'sent' | 'gone' | 'retry' | 'refused'

/** What the push service's answer means. 404 and 410: the phone turned it off, or the browser is gone. */
export const pushResult = (status: number): PushResult => {
  if (status >= 200 && status < 300) return 'sent'
  if (status === 404 || status === 410) return 'gone'

  return status === 408 || status === 429 || status >= 500 ? 'retry' : 'refused'
}

/**
 * What to record for one notice after trying the person's phones. One phone reached is enough, except in an emergency:
 * there the others are tried again (a repeat replaces the first on the phones that have it).
 */
export const pushOutcome = (results: PushResult[], { urgent, attempts }: { urgent: boolean; attempts: number }): { status: 'sent' | 'pending' | 'failed' | 'skipped'; error: string | null } => {
  const some = (result: PushResult) => results.includes(result)

  if (some('retry') && attempts < 5 && (urgent || !some('sent'))) return { status: 'pending', error: 'The push service did not answer.' }
  if (some('sent')) return { status: 'sent', error: null }
  if (some('retry')) return { status: 'failed', error: 'The push service did not answer.' }
  if (some('refused')) return { status: 'failed', error: 'The push service refused it.' }

  return { status: 'skipped', error: 'No phone has notifications on.' }
}
