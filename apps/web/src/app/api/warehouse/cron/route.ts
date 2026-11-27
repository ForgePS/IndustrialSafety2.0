import { timingSafeEqual } from 'node:crypto'

import { NextResponse } from 'next/server'

import { runWarehouseCron } from '@/lib/forgeWarehouseNotify'

export const dynamic = 'force-dynamic'

/**
 * Port slice 24: warehouse safety reminders, called by the platform scheduler (hourly catches unsafe trailers left at
 * the dock; daily is enough for the rest) with "Authorization: Bearer $FORGE_CRON_SECRET" (same pattern as
 * /api/chemicals/cron): rack internal and expert inspections due soon or overdue and unsafe dock checks not released
 * after two hours (to warehouse.inspect at the location), red damage not offloaded and amber damage past its repair
 * date (to warehouse.manage at the location). Each notice goes once per subject, stage, due date and person
 * (forge_warehouse_notice_log).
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

  return NextResponse.json({ ok: true, ...(await runWarehouseCron()) })
}

export const GET = run
export const POST = run
