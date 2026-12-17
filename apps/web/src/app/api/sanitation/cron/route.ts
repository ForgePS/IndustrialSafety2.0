import { timingSafeEqual } from 'node:crypto'

import { NextResponse } from 'next/server'

import { runSanitationCron } from '@/lib/forgeSanitationCleaning'

export const dynamic = 'force-dynamic'

/**
 * Port slice 30b: makes the cleaning tasks that are due on the master sanitation schedule, for every company. Called
 * by the platform scheduler every hour with `Authorization: Bearer $FORGE_CRON_SECRET` (same pattern as
 * /api/permits/cron). A schedule entry with a task still open gets no second one, and its next due time moves past now,
 * so a missed run doesn't pile up tasks. Assigned people with a sign-in get a notice.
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
  const result = await runSanitationCron()

  return NextResponse.json({ ok: !('error' in result), ...result }, { status: 'error' in result ? 500 : 200 })
}

export const GET = run
export const POST = run
