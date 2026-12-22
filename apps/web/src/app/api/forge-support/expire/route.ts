import { timingSafeEqual } from 'node:crypto'

import { NextResponse } from 'next/server'

import { supportRpc } from '@/lib/forgeSupportAccess'

export const dynamic = 'force-dynamic'

const authorized = (request: Request) => {
  const secret = process.env.FORGE_SUPPORT_CRON_SECRET || ''
  const header = request.headers.get('authorization') || ''
  const token = header.startsWith('Bearer ') ? header.slice(7) : ''

  if (secret.length < 24 || token.length !== secret.length) return false

  return timingSafeEqual(Buffer.from(token), Buffer.from(secret))
}

/**
 * Scheduled job: grants past their window become "expired" and leftover sessions are closed. Access already stops at
 * expires_at without it; this keeps the records and the company's log tidy.
 */
async function run(request: Request) {
  if (!authorized(request)) return NextResponse.json({ error: 'Unauthorized.' }, { status: 401 })

  const expired = await supportRpc<number>('forge_support_access_expire', {})

  return NextResponse.json({ ok: true, expired })
}

export const GET = run
export const POST = run
