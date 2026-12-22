import { createServiceRoleClient } from '@repo/supabase/server'

import { getEffectiveTenantAccess } from '@/lib/forgeEffectiveAccess'
import { FIELD_ACCESS } from '@/lib/forgeFieldRules'
import { chunk, mapWithConcurrency } from '@/lib/forgeInChunks'
import type { PushEvent, PushResult } from '@/lib/forgePushRules'
import { pushEndpoint, pushMessage, pushOutcome, pushResult } from '@/lib/forgePushRules'
import type { PushKeys, PushRequest } from '@/lib/forgeWebPush'
import { pushKeys, pushRequest } from '@/lib/forgeWebPush'

/**
 * Field slice F8b: sends the 'push' rows of the shared notification outbox. The database adds one beside a person's
 * in-app notice when they have a phone turned on (trigger forge_push_queue). forge_push_claim leaves out what is too
 * old, already read or replaced; whether the person may still use the Field app in that company is checked here, for
 * each send.
 */

const db = () => createServiceRoleClient() as any
const SEND_TIMEOUT_MS = 10_000
const BATCH = 40
const AT_ONCE = 10

/** null: no answer. */
type Send = (request: PushRequest) => Promise<number | null>

const sendNow: Send = async ({ url, headers, body }) => {
  try {
    // A push service never redirects; following one would lead past the check of the address.
    const response = await fetch(url, { method: 'POST', headers, body: new Uint8Array(body), redirect: 'manual', cache: 'no-store', signal: AbortSignal.timeout(SEND_TIMEOUT_MS) })

    void response.body?.cancel().catch(() => {})

    return response.status
  } catch {
    return null
  }
}

/**
 * Local test sender: writes each request to a JSON file instead of calling the push service. An endpoint that ends in
 * "/answer-<status>" gets that status. Never set FORGE_PUSH_CAPTURE_DIR in a deployment.
 */
const captureTo =
  (directory: string): Send =>
  async ({ url, headers, body }) => {
    const { mkdir, writeFile } = await import('node:fs/promises')
    const { join } = await import('node:path')
    const { randomUUID } = await import('node:crypto')
    const status = Number(url.match(/\/answer-(\d{3})$/)?.[1]) || 201

    await mkdir(directory, { recursive: true })
    await writeFile(join(directory, `${Date.now()}-${randomUUID()}.json`), JSON.stringify({ url, headers, status, body: body.toString('base64url') }))

    return status
  }

const sender = (): Send => (process.env.FORGE_PUSH_CAPTURE_DIR ? captureTo(process.env.FORGE_PUSH_CAPTURE_DIR) : sendNow)

type Claimed = PushEvent & { id: string; organization_id: string; user_id: string; attempts: number; event_id: string; expires_at: string }
type Phone = { id: string; organization_id: string; user_id: string; endpoint: string; p256dh: string; auth: string; server_key: string }
type Person = { allowed: boolean; companies: number }

const must = <T>({ data, error }: { data: T; error: any }, what: string) => {
  if (error) throw new Error(`Unable to ${what}: ${error.message}`)

  return data
}

/** What the person may do in this company now. An outage throws: it must not read as lost access. */
const checkPerson = async (organizationId: string, userId: string): Promise<Person> => {
  const memberships = must<any[]>(
    await db().from('organization_memberships').select('organization_id, organizations!inner(status)').eq('user_id', userId).eq('is_active', true).eq('organizations.status', 'active'),
    'read the memberships'
  )

  if (!memberships.some(row => row.organization_id === organizationId)) return { allowed: false, companies: memberships.length }
  const access = await getEffectiveTenantAccess({ organizationId, userId, strict: true })

  return { allowed: access.effective.some(item => item.permissionKey === FIELD_ACCESS && item.allowed), companies: memberships.length }
}

const loadPhones = async (userIds: string[]) => {
  const phones: Phone[] = []

  // At most 10 phones a person in a company, so a slice of people stays under the 1,000-row cap.
  for (const slice of chunk([...new Set(userIds)], 40))
    phones.push(...must<Phone[]>(await db().from('forge_push_subscriptions').select('id, organization_id, user_id, endpoint, p256dh, auth, server_key').in('user_id', slice).order('id'), 'read the phones'))

  return phones
}

const sendTo = async (send: Send, keys: PushKeys, phone: Phone, text: string, options: { topic: string; urgency: 'high' | 'normal' | 'low'; ttlSeconds: number }): Promise<PushResult> => {
  // Stored addresses were checked when they were saved; the list of push services may have changed since.
  if (!pushEndpoint(phone.endpoint)) return 'refused'

  let status: number | null

  try {
    status = await send(pushRequest(keys, phone, { text, ...options }))
  } catch (error) {
    // A key that can't be used. The endpoint stays out of the log: it is a secret address.
    console.error('[push] a message could not be prepared', phone.id, (error as Error).message)

    return 'refused'
  }

  const result = status === null ? 'retry' : pushResult(status)

  if (result === 'refused') console.error('[push] refused by', new URL(phone.endpoint).hostname, status)

  return result
}

/**
 * Sends what is waiting until nothing is left or the time is up; `eventId` sends one event's notices only. Safe to run
 * several at once. Several waiting notices of one kind for one person make a single notification.
 */
export const dispatchPush = async ({ eventId = null, maxMs = 45_000, keys = pushKeys(), send = sender() }: { eventId?: string | null; maxMs?: number; keys?: PushKeys | null; send?: Send } = {}) => {
  const summary = { sent: 0, failed: 0, skipped: 0, retrying: 0, removed: 0 }
  const started = Date.now()
  const people = new Map<string, Promise<Person>>()

  if (!keys) {
    // Nothing can be sent, but what waited too long is still closed.
    must(await db().rpc('forge_push_claim', { p_limit: 0, p_event_id: eventId }), 'close old push notices')

    return { ...summary, off: 'Push notifications are not set up on this server.' }
  }

  while (Date.now() - started < maxMs) {
    const rows = must<Claimed[]>(await db().rpc('forge_push_claim', { p_limit: BATCH, p_event_id: eventId }), 'read the push queue')

    if (!rows.length) break
    const phones = await loadPhones(rows.map(row => row.user_id))
    const groups = new Map<string, Claimed[]>()

    for (const row of rows) {
      const key = [row.organization_id, row.user_id, pushMessage(row).tag].join('|')

      groups.set(key, [...(groups.get(key) || []), row])
    }

    await mapWithConcurrency([...groups.values()], AT_ONCE, async group => {
      const newest = group.reduce((a, b) => (Date.parse(b.event_at) > Date.parse(a.event_at) ? b : a))
      const { organization_id: organizationId, user_id: userId } = newest

      const finish = async (row: Claimed, status: string, error: string | null) => {
        const now = new Date().toISOString()

        // `attempts` is the claim: a later one owns the row now.
        const { error: problem } = await db()
          .from('forge_notification_deliveries')
          .update({ status, last_error: error, provider: 'webpush', updated_at: now, ...(status === 'sent' ? { sent_at: now } : {}) })
          .eq('id', row.id)
          .eq('status', 'pending')
          .eq('attempts', row.attempts)

        if (problem) console.error('[push] unable to record a result', row.id, problem.message)
        summary[status === 'pending' ? 'retrying' : (status as 'sent' | 'failed' | 'skipped')] += 1
      }

      try {
        const key = organizationId + '|' + userId

        if (!people.has(key)) people.set(key, checkPerson(organizationId, userId))
        const person = await people.get(key)!

        if (!person.allowed) {
          for (const row of group) await finish(row, 'skipped', 'The person can’t use the Field app now.')

          return
        }

        const message = pushMessage(newest, person.companies)
        const mine = phones.filter(phone => phone.user_id === userId && phone.organization_id === organizationId)

        const results = await Promise.all(
          mine.map(phone =>
            sendTo(send, keys, phone, JSON.stringify(message), {
              topic: message.tag,
              urgency: message.urgent ? 'high' : message.quiet ? 'low' : 'normal',
              ttlSeconds: (Date.parse(newest.expires_at) - Date.now()) / 1000
            })
          )
        )

        const withResult = (result: PushResult) => mine.filter((_, index) => results[index] === result)
        const reached = withResult('sent').map(phone => phone.id)

        // Gone, or made with a key this server no longer has: neither can ever work again.
        const removed = [...withResult('gone'), ...withResult('refused').filter(phone => phone.server_key !== keys.publicKey)]

        if (removed.length) {
          const { error } = await db().from('forge_push_subscriptions').delete().in('id', removed.map(phone => phone.id))

          if (error) console.error('[push] unable to remove phones that are gone', error.message)
          else summary.removed += removed.length
        }

        if (reached.length) await db().from('forge_push_subscriptions').update({ last_sent_at: new Date().toISOString() }).in('id', reached)

        for (const row of group) {
          const { status, error } = pushOutcome(results, { urgent: Boolean(message.urgent), attempts: row.attempts })

          await finish(row, status, error)
        }
      } catch (failure) {
        // Left as it is: the claim runs out and the next run tries again.
        console.error('[push] a notice was not sent', newest.id, (failure as Error).message)
        summary.retrying += group.length
      }
    })
  }

  return summary
}

/** Sends one event's notices now, or whatever is waiting. Never throws: the scheduled job sends what this doesn't. */
export const pushNow = async (eventId: string | null = null) => {
  try {
    await dispatchPush({ eventId, maxMs: eventId ? 45_000 : 15_000 })
  } catch (failure) {
    console.error('[push] sending', eventId || 'waiting notices', (failure as Error).message)
  }
}
