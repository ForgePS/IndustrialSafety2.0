import { timingSafeEqual } from 'node:crypto'

import { NextResponse } from 'next/server'
import { revalidatePath } from 'next/cache'

import { runBackgroundImports } from '@/lib/forgeImportServer'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

/**
 * Port slice 23c: background imports, called by the platform scheduler every few minutes with `Authorization: Bearer
 * $FORGE_CRON_SECRET` (same pattern as /api/chemicals/cron). Every job left to run in the background (running or
 * rolling back) is continued, a batch at a time, as the person who started the run (or asked for the rollback), after
 * checking that person still has the rights; otherwise the job is handed back with the reason in its journal. Each
 * request works for about 40 seconds; the next one carries on.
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

  const result = await runBackgroundImports({ budgetMs: 40_000 })

  if (result.jobs) revalidatePath('/imports', 'layout')

  return NextResponse.json({ ok: true, ...result })
}

export const GET = run
export const POST = run
