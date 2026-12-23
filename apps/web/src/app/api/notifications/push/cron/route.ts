import { timingSafeEqual } from 'node:crypto'

import { NextResponse } from 'next/server'

import { dispatchPush } from '@/lib/forgePush'

export const dynamic = 'force-dynamic'
export const maxDuration = 120

/**
 * Field slice F8b: called every few minutes by the platform scheduler with "Authorization: Bearer $FORGE_CRON_SECRET".
 * Sends the push notifications that are waiting. Emergencies, messages and announcements are also sent as they happen;
 * this sends the rest, and whatever failed. Runs can overlap: each notice is claimed.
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

  try {
    return NextResponse.json({ ok: true, ...(await dispatchPush({ maxMs: 90_000 })) })
  } catch (failure) {
    console.error('[push] cron', (failure as Error).message)

    return NextResponse.json({ ok: false, error: 'Push notifications could not be sent.' }, { status: 500 })
  }
}

export const GET = run
export const POST = run
