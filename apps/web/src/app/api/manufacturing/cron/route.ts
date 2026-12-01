import { timingSafeEqual } from 'node:crypto'

import { NextResponse } from 'next/server'

import { runMfgCron } from '@/lib/forgeManufacturingNotify'

export const dynamic = 'force-dynamic'

/**
 * Port slice 25: manufacturing safety reminders, called hourly by the platform scheduler with
 * "Authorization: Bearer $FORGE_CRON_SECRET" (same pattern as /api/warehouse/cron): hazard reviews due soon or
 * overdue, resumed safety stops not reviewed in time, lines on safety hold and crew without required training on the
 * latest startup check (to manufacturing.manage at the location), and running lines with no startup check by 10:00
 * company time (to manufacturing.operate at the location). Each notice goes once per subject, stage, due date and
 * person (forge_mfg_notice_log).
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

  return NextResponse.json({ ok: true, ...(await runMfgCron()) })
}

export const GET = run
export const POST = run
