import { createServiceRoleClient } from '@repo/supabase/server'

import type { AwsSmsConfig, SmsSendResult } from '@/lib/forgeSmsAws'
import { awsSmsRequest, readAwsSmsResponse } from '@/lib/forgeSmsAws'

/**
 * Port slice 26: sends queued text messages (forge_sms_outbox). forge_sms_claim checks expiry, the company's setting,
 * consent, the number and the announcement hours again just before each send; forge_sms_finish records the result.
 *
 * With no provider configured nothing is claimed and nothing is sent: queued texts expire.
 */

type SmsMessage = { to: string; body: string; ttlSeconds: number }

/** null = we can't tell whether it was sent (the request was cut off). */
export interface SmsAdapter {
  readonly name: string
  send(message: SmsMessage): Promise<SmsSendResult | null>
}

const SEND_TIMEOUT_MS = 10_000

class AwsSmsAdapter implements SmsAdapter {
  readonly name = 'aws'

  constructor(private readonly config: AwsSmsConfig) {}

  async send(message: SmsMessage) {
    const request = awsSmsRequest(this.config, message)

    try {
      const response = await fetch(request.url, { method: 'POST', headers: request.headers, body: request.body, cache: 'no-store', signal: AbortSignal.timeout(SEND_TIMEOUT_MS) })

      return readAwsSmsResponse(response.status, await response.json().catch(() => null), this.config.dryRun)
    } catch (error) {
      console.error('[sms] AWS request failed', error instanceof Error ? error.name : 'unknown')

      return null
    }
  }
}

/** Local test adapter: writes each text to a JSON file instead of sending it. Never set FORGE_SMS_CAPTURE_DIR in a deployment. */
class CaptureSmsAdapter implements SmsAdapter {
  readonly name = 'capture'

  constructor(private readonly directory: string) {}

  async send(message: SmsMessage): Promise<SmsSendResult> {
    try {
      const { mkdir, writeFile } = await import('node:fs/promises')
      const { join } = await import('node:path')
      const { randomUUID } = await import('node:crypto')
      const id = randomUUID()

      await mkdir(this.directory, { recursive: true })
      await writeFile(join(this.directory, `${Date.now()}-${id}.json`), JSON.stringify({ id, ...message }))

      return { ok: true, messageId: id }
    } catch (error) {
      return { ok: false, retryable: false, error: error instanceof Error ? error.message : 'Capture failed.' }
    }
  }
}

/**
 * AWS when an origination identity, a region and credentials are all set. Capture only when no origination identity is
 * set, so a half-configured AWS setup sends nothing instead of writing people's texts to disk.
 */
export const getSmsAdapter = (): SmsAdapter | null => {
  const env = process.env
  const originationIdentity = env.FORGE_SMS_ORIGINATION_IDENTITY
  const region = env.FORGE_SMS_REGION || env.AWS_REGION

  if (originationIdentity) {
    if (!region || !/^[a-z0-9-]+$/.test(region) || !env.AWS_ACCESS_KEY_ID || !env.AWS_SECRET_ACCESS_KEY) return null

    return new AwsSmsAdapter({
      region,
      originationIdentity,
      configurationSetName: env.FORGE_SMS_CONFIGURATION_SET || undefined,
      protectConfigurationId: env.FORGE_SMS_PROTECT_CONFIGURATION_ID || undefined,
      maxPrice: env.FORGE_SMS_MAX_PRICE || undefined,
      dryRun: env.FORGE_SMS_DRY_RUN === 'true',
      credentials: { accessKeyId: env.AWS_ACCESS_KEY_ID, secretAccessKey: env.AWS_SECRET_ACCESS_KEY, sessionToken: env.AWS_SESSION_TOKEN || undefined }
    })
  }

  return env.FORGE_SMS_CAPTURE_DIR ? new CaptureSmsAdapter(env.FORGE_SMS_CAPTURE_DIR) : null
}

const BATCH = 5

/**
 * Sends what is due, emergency texts first, until nothing is left or the time is up. Each claim is only as big as one
 * round of sends, so a text's two-minute lease can't run out while it waits for its turn. A send we can't be sure about
 * is left to its lease: forge_sms_claim then retries an emergency text and marks an announcement text uncertain.
 */
export const dispatchSms = async ({
  organizationId = null,
  adapter = getSmsAdapter(),
  maxMs = 45_000,
  now = null
}: { organizationId?: string | null; adapter?: SmsAdapter | null; maxMs?: number; now?: Date | null } = {}) => {
  const summary = { sent: 0, failed: 0, retrying: 0, optedOut: 0, unsure: 0 }

  if (!adapter) return { ...summary, skipped: 'No text message provider is configured.' }
  const db = createServiceRoleClient() as any
  const started = Date.now()

  while (Date.now() - started < maxMs) {
    const { data, error } = await db.rpc('forge_sms_claim', { p_limit: BATCH, p_now: now ? now.toISOString() : null, p_organization_id: organizationId })

    if (error) throw new Error('Unable to read the text message queue: ' + error.message)
    const rows = (data || []) as any[]

    if (!rows.length) break

    await Promise.all(
      rows.map(async row => {
        const ttlSeconds = (Date.parse(row.expires_at) - (now || new Date()).getTime()) / 1000
        const result = await adapter.send({ to: row.phone, body: row.body, ttlSeconds })

        if (!result) {
          summary.unsure += 1

          return
        }

        const { data: status, error: finishError } = await db.rpc('forge_sms_finish', {
          p_id: row.id,
          p_lease_token: row.lease_token,
          p_result: { ok: result.ok, provider: adapter.name, message_id: result.messageId || null, error: result.error || null, retryable: result.retryable === true, opted_out: result.optedOut === true }
        })

        if (finishError) console.error('[sms] unable to record a result', row.id, finishError.message)
        if (status === 'sent') summary.sent += 1
        else if (status === 'pending') summary.retrying += 1
        else if (result.optedOut) summary.optedOut += 1
        else if (status === 'failed') summary.failed += 1
      })
    )
  }

  return summary
}

export type SmsQueued = { queued: number; disabled?: boolean; skipped: Record<string, number> }

/** Queues texts for the people whose consent covers this purpose. Nothing is queued when the company has texts off. */
export const enqueueSms = async (input: { organizationId: string; purpose: 'emergency' | 'announcements'; sourceId: string; step: string; personnelIds: string[]; body: string; expiresAt: string }): Promise<SmsQueued> => {
  const { data, error } = await (createServiceRoleClient() as any).rpc('forge_sms_enqueue', {
    p_organization_id: input.organizationId,
    p_purpose: input.purpose,
    p_source_id: input.sourceId,
    p_step: input.step,
    p_personnel_ids: input.personnelIds,
    p_body: input.body,
    p_expires_at: input.expiresAt
  })

  if (error) throw new Error('Texts could not be queued: ' + error.message)

  return data as SmsQueued
}
