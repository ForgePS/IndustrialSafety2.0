import { timingSafeEqual } from 'node:crypto'

import { NextResponse } from 'next/server'

import { runMachineCron } from '@/lib/forgeMachineNotify'

export const dynamic = 'force-dynamic'

/**
 * Machine safety reminders, called by the platform scheduler (daily is enough) with `Authorization: Bearer
 * $FORGE_CRON_SECRET` (same pattern as /api/cranes/cron). For each organization with machines it tells the people with
 * machines.manage at the machine's location about periodic inspections due or overdue, guarding risk assessments due,
 * overdue or missing, and machines with hazardous energy and no approved LOTO procedure. Each notice goes once per
 * subject, stage, due date and person (forge_machine_notice_log).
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

  return NextResponse.json({ ok: true, ...(await runMachineCron()) })
}

export const GET = run
export const POST = run
