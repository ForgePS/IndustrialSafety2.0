import { timingSafeEqual } from 'node:crypto'

import { NextResponse } from 'next/server'

import { runChemicalCron } from '@/lib/forgeChemicalNotify'

export const dynamic = 'force-dynamic'

/**
 * Chemical safety reminders, called by the platform scheduler (daily is enough) with `Authorization: Bearer
 * $FORGE_CRON_SECRET` (same pattern as /api/machines/cron): SDS reviews due or overdue and approved chemicals with no
 * SDS (to chemicals.manage / chemicals.approve), requests waiting (to approvers), and containers expiring, expired or
 * overdue for a count (to chemicals.inventory at the container's location). Each notice goes once per subject, stage,
 * due date and person (forge_chemical_notice_log).
 *
 * Notices go into the shared notification outbox; /api/helpdesk/cron sends the emails.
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

  return NextResponse.json({ ok: true, ...(await runChemicalCron()) })
}

export const GET = run
export const POST = run
