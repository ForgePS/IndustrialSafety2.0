import { timingSafeEqual } from 'node:crypto'

import { NextResponse } from 'next/server'

import { runSupplyReminderCron } from '@/lib/forgeSupplyReminders'

export const dynamic = 'force-dynamic'

/**
 * Port slice 28d: Safety Supplies reminders, called daily by the platform scheduler with
 * "Authorization: Bearer $FORGE_CRON_SECRET" (same pattern as /api/chemicals/cron): one digest per person of what is new
 * since their last one, for the locations their supplies grants reach: low stock and expiring lots (supplies.stock), PPE
 * due for replacement (supplies.issue), unit inspections and kit checks due (supplies.inspect). forge_supply_notice_log
 * keeps each reminder to once per subject, stage and due date.
 *
 * Notices go into the shared notification outbox; /api/helpdesk/cron sends the emails. The monthly department report
 * is a Reporting schedule, sent by /api/reporting/cron.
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

  return NextResponse.json({ ok: true, ...(await runSupplyReminderCron()) })
}

export const GET = run
export const POST = run
