import { timingSafeEqual } from 'node:crypto'

import { NextResponse } from 'next/server'

import { runCraneCron } from '@/lib/forgeCraneNotify'

export const dynamic = 'force-dynamic'

/**
 * Cranes & rigging reminders, called by the platform scheduler (daily is enough) with `Authorization: Bearer
 * $FORGE_CRON_SECRET` (same pattern as /api/forklifts/cron). For each organization with cranes, rigging or crew
 * qualifications it tells the right people about crane periodic inspections and rigging inspections due within the
 * company's reminder window or overdue (cranes.manage at the location), and crew qualifications expiring or expired
 * (cranes.qualify at the person's location, and the person). Each notice goes once per subject, kind and due date
 * (forge_crane_notice_log).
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

  return NextResponse.json({ ok: true, ...(await runCraneCron()) })
}

export const GET = run
export const POST = run
