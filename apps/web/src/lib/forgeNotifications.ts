import { createServiceRoleClient } from '@repo/supabase/server'

import { appUrl } from '@/lib/appPath'
import { chunk, selectInChunks } from '@/lib/forgeInChunks'

// Platform notification service. Domain modules (Help Desk today) write events and
// deliveries in the database; this module reads inboxes and drains the email outbox
// through a provider adapter so no vendor is wired into the ticket domain.

export type NotificationDelivery = {
  id: string
  title: string
  body: string | null
  link_path: string | null
  read_at: string | null
  created_at: string
  recipient_audience: 'customer' | 'internal'
  event: { source_module: string; event_type: string } | null
}

export const listInbox = async (userId: string, { limit = 50, unreadOnly = false } = {}) => {
  const db = createServiceRoleClient() as any
  let query = db
    .from('forge_notification_deliveries')
    .select('id,title,body,link_path,read_at,created_at,recipient_audience,event:forge_notification_events(source_module,event_type)')
    .eq('recipient_user_id', userId)
    .eq('channel', 'in_app')
    .order('created_at', { ascending: false })
    .limit(Math.min(Math.max(limit, 1), 200))

  if (unreadOnly) query = query.is('read_at', null)
  const { data, error } = await query

  if (error) throw new Error('Unable to load notifications.')

  return (data || []) as NotificationDelivery[]
}

export const unreadCount = async (userId: string) => {
  const db = createServiceRoleClient() as any

  const { count } = await db
    .from('forge_notification_deliveries')
    .select('id', { count: 'exact', head: true })
    .eq('recipient_user_id', userId)
    .eq('channel', 'in_app')
    .is('read_at', null)

  return count || 0
}

export const markNotificationsRead = async (userId: string, ids: string[] | 'all') => {
  const db = createServiceRoleClient() as any

  const markRead = () =>
    db
      .from('forge_notification_deliveries')
      .update({ read_at: new Date().toISOString(), updated_at: new Date().toISOString() })
      .eq('recipient_user_id', userId)
      .eq('channel', 'in_app')
      .is('read_at', null)

  if (ids !== 'all' && !ids.length) return 0

  // Up to 200 ids: one update per slice keeps each URL short.
  const slices = ids === 'all' ? [null] : chunk([...new Set(ids.slice(0, 200))])
  let updated = 0

  for (const slice of slices) {
    const { data, error } = await (slice ? markRead().in('id', slice) : markRead()).select('id')

    if (error) throw new Error('Unable to update notifications.')
    updated += (data || []).length
  }

  return updated
}

// ---------------------------------------------------------------------------
// Email delivery
// ---------------------------------------------------------------------------
export type EmailAttachment = { filename: string; content: Uint8Array; contentType: string }
export type EmailMessage = { to: string; subject: string; text: string; html: string; attachments?: EmailAttachment[] }
export type EmailSendResult = { ok: true; providerMessageId: string | null } | { ok: false; error: string; retryable: boolean }

const toBase64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64')

export interface EmailAdapter {
  readonly name: string
  send(message: EmailMessage): Promise<EmailSendResult>
}

class ResendEmailAdapter implements EmailAdapter {
  readonly name = 'resend'

  constructor(
    private readonly apiKey: string,
    private readonly from: string
  ) {}

  async send(message: EmailMessage): Promise<EmailSendResult> {
    try {
      const response = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + this.apiKey, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          from: this.from,
          to: [message.to],
          subject: message.subject,
          text: message.text,
          html: message.html,
          ...(message.attachments?.length
            ? { attachments: message.attachments.map(item => ({ filename: item.filename, content: toBase64(item.content), content_type: item.contentType })) }
            : {})
        }),
        cache: 'no-store'
      })

      const payload = await response.json().catch(() => ({}))

      if (!response.ok) {
        return { ok: false, error: String(payload?.message || payload?.error || response.statusText).slice(0, 500), retryable: response.status >= 500 || response.status === 429 }
      }

      return { ok: true, providerMessageId: payload?.id || null }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message.slice(0, 500) : 'Email request failed.', retryable: true }
    }
  }
}

/**
 * Local test adapter: writes each message (attachments base64) as a JSON file instead of sending it.
 * Used only when FORGE_EMAIL_CAPTURE_DIR is set and no real provider is configured. Never set it in a deployment.
 */
class CaptureEmailAdapter implements EmailAdapter {
  readonly name = 'capture'

  constructor(private readonly directory: string) {}

  async send(message: EmailMessage): Promise<EmailSendResult> {
    try {
      const { mkdir, writeFile } = await import('node:fs/promises')
      const { join } = await import('node:path')
      const { randomUUID } = await import('node:crypto')
      const id = randomUUID()

      await mkdir(this.directory, { recursive: true })
      await writeFile(
        join(this.directory, `${Date.now()}-${id}.json`),
        JSON.stringify({
          id,
          to: message.to,
          subject: message.subject,
          text: message.text,
          attachments: (message.attachments || []).map(item => ({ filename: item.filename, contentType: item.contentType, size: item.content.byteLength, content: toBase64(item.content) }))
        })
      )

      return { ok: true, providerMessageId: id }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message.slice(0, 500) : 'Capture failed.', retryable: false }
    }
  }
}

export const getEmailAdapter = (): EmailAdapter | null => {
  const apiKey = process.env.RESEND_API_KEY
  const from = process.env.FORGE_NOTIFICATIONS_EMAIL_FROM

  if (apiKey && from) return new ResendEmailAdapter(apiKey, from)
  if (!apiKey && process.env.FORGE_EMAIL_CAPTURE_DIR) return new CaptureEmailAdapter(process.env.FORGE_EMAIL_CAPTURE_DIR)

  return null
}

const escapeHtml = (value: string) =>
  value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')

/** The full address of a notice's page, or null when the deployment has no address configured. */
const noticeUrl = (path: string) => {
  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL || ''

  return process.env.NEXT_PUBLIC_APP_URL || siteUrl ? appUrl(path, siteUrl) : null
}

export const renderNotificationEmail = (delivery: { title: string; body: string | null; link_path: string | null }) => {
  const link = delivery.link_path ? noticeUrl(delivery.link_path) : null
  const text = [delivery.title, '', delivery.body || '', link ? '\nOpen in Forge: ' + link : ''].join('\n').trim()

  const html =
    `<div style="font-family:Arial,sans-serif;max-width:560px">` +
    `<h2 style="font-size:18px">${escapeHtml(delivery.title)}</h2>` +
    (delivery.body ? `<p style="white-space:pre-wrap">${escapeHtml(delivery.body)}</p>` : '') +
    (link ? `<p><a href="${escapeHtml(link)}">Open in Forge</a></p>` : '') +
    `<p style="color:#777;font-size:12px">You are receiving this because of your Forge notification settings.</p></div>`

  return { subject: delivery.title.slice(0, 200), text, html }
}

const MAX_ATTEMPTS = 5

export const dispatchPendingEmails = async ({ limit = 50, adapter = getEmailAdapter() }: { limit?: number; adapter?: EmailAdapter | null } = {}) => {
  const db = createServiceRoleClient() as any

  const { data: pending, error } = await db
    .from('forge_notification_deliveries')
    .select('id,recipient_user_id,recipient_audience,title,body,link_path,attempts,event:forge_notification_events(visibility)')
    .eq('channel', 'email')
    .eq('status', 'pending')
    .order('created_at')
    .limit(Math.min(limit, 200))

  if (error) throw new Error('Unable to read the email outbox.')
  const summary = { processed: 0, sent: 0, failed: 0, skipped: 0 }

  if (!pending?.length) return summary

  const userIds = [...new Set<string>(pending.map((row: any) => row.recipient_user_id))]
  const { data: users } = await selectInChunks<any>(userIds, slice => db.from('users').select('user_id,email').in('user_id', slice).order('user_id'))
  const emails = new Map<string, string>((users || []).map((row: any) => [row.user_id, row.email]))

  for (const delivery of pending as any[]) {
    summary.processed += 1
    const now = new Date().toISOString()
    const to = emails.get(delivery.recipient_user_id)


    // Defense in depth: internal events never go to customer recipients (also enforced by a DB trigger).
    if (delivery.event?.visibility === 'internal' && delivery.recipient_audience !== 'internal') {
      await db.from('forge_notification_deliveries').update({ status: 'skipped', last_error: 'Blocked: internal content for customer recipient.', updated_at: now }).eq('id', delivery.id)
      summary.skipped += 1
      continue
    }

    if (!adapter || !to) {
      await db
        .from('forge_notification_deliveries')
        .update({ status: 'skipped', last_error: adapter ? 'Recipient has no email address.' : 'No email provider is configured.', updated_at: now })
        .eq('id', delivery.id)
        .eq('status', 'pending')
      summary.skipped += 1
      continue
    }

    const result = await adapter.send({ to, ...renderNotificationEmail(delivery) })
    const attempts = (delivery.attempts || 0) + 1

    if (result.ok) {
      await db
        .from('forge_notification_deliveries')
        .update({ status: 'sent', sent_at: now, attempts, provider: adapter.name, provider_message_id: result.providerMessageId, last_error: null, updated_at: now })
        .eq('id', delivery.id)
      summary.sent += 1
    } else {
      await db
        .from('forge_notification_deliveries')
        .update({
          status: result.retryable && attempts < MAX_ATTEMPTS ? 'pending' : 'failed',
          attempts,
          provider: adapter.name,
          last_error: result.error,
          updated_at: now
        })
        .eq('id', delivery.id)
      summary.failed += 1
    }
  }

  return summary
}
