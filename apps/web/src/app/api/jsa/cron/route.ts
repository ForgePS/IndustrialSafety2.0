import { timingSafeEqual } from 'node:crypto'

import { NextResponse } from 'next/server'

import { runJsaCron } from '@/lib/forgeJsaReviewReminders'

export const dynamic = 'force-dynamic'

/**
 * Daily JSA review reminders, called by the platform scheduler with `Authorization: Bearer $FORGE_CRON_SECRET` (same
 * pattern as /api/documents/cron). See forgeJsaReviewReminders.ts for who is told and when. Notices go into the
 * shared notification outbox; /api/helpdesk/cron sends the emails.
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

  return NextResponse.json({ ok: true, ...(await runJsaCron()) })
}

export const GET = run
export const POST = run
