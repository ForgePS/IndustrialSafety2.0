import { timingSafeEqual } from 'node:crypto'

import { NextResponse } from 'next/server'

import { runMessagingCron } from '@/lib/forgeMessagingNotify'

export const dynamic = 'force-dynamic'
export const maxDuration = 120

/**
 * Port slice 26: called every few minutes by the platform scheduler with "Authorization: Bearer $FORGE_CRON_SECRET".
 * Sends queued text messages (emergency texts first, whether or not the company has Messaging), publishes scheduled
 * announcements that are due, and sends acknowledgment reminders once per person. Runs can overlap: texts are leased,
 * and publishing and reminders are each one transaction. Answers 500 when a part failed, so the scheduler shows it; the
 * next run tries that part again.
 *
 * Emails go into the shared notification outbox; /api/helpdesk/cron sends them.
 */
const authorized = (request: Request) => {
  const secret = process.env.FORGE_CRON_SECRET

  if (!secret) return false

  const supplied = Buffer.from(request.headers.get('authorization') || '')
  const expected = Buffer.from('Bearer ' + secret)

  return supplied.length === expected.length && timingSafeEqual(supplied, expected)
}

const run = async (request: Request) => {
  if (!authorized(request)) return NextResponse.json({ error: 'Unauthorized.' }, { status: 401 })
  const result = await runMessagingCron()

  return NextResponse.json({ ok: !result.errors, ...result }, { status: result.errors ? 500 : 200 })
}

export const GET = run
export const POST = run
