import { timingSafeEqual } from 'node:crypto'

import { NextResponse } from 'next/server'

import { runHrCron } from '@/lib/forgeHrCron'

export const dynamic = 'force-dynamic'

/**
 * Slice 49: HR's daily run for every company that uses HR (see lib/forgeHrCron.ts). Called by the platform scheduler
 * with `Authorization: Bearer $FORGE_CRON_SECRET`, like /api/sanitation/cron. Safe to run again the same day.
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
  const result = await runHrCron()

  return NextResponse.json({ ok: !result.failed, ...result }, { status: result.failed ? 500 : 200 })
}

export const GET = run
export const POST = run
