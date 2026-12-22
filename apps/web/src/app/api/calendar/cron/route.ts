import { timingSafeEqual } from 'node:crypto'

import { NextResponse } from 'next/server'

import { runReminderCron } from '@/lib/forgeCalendarReminders'

export const dynamic = 'force-dynamic'

/**
 * Port slice 31b: sends the calendar and task reminders that are due, for every company. Called by the platform
 * scheduler every five minutes with `Authorization: Bearer $FORGE_CRON_SECRET` (same pattern as /api/permits/cron).
 * 1.0 sent due reminders only when someone opened the reminders.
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
  const result = await runReminderCron()

  return NextResponse.json({ ok: !('error' in result), ...result }, { status: 'error' in result ? 500 : 200 })
}

export const GET = run
export const POST = run
