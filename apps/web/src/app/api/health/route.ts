import { NextResponse } from 'next/server'

import { createServiceRoleClient } from '@repo/supabase/server'

export const dynamic = 'force-dynamic'

const DATABASE_TIMEOUT_MS = 3000

/**
 * The load balancer's health check (`/v2/api/health` inside 1.0, docs/DEPLOY_2X_PRODUCTION_PLAN.md). It answers
 * 200 when the app can reach its database through PostgREST, and 503 when it can't, so the load balancer stops
 * sending traffic to that task and the deploy rolls back.
 *
 * Unauthenticated and cheap: one head-only count on a small registry table, with a short timeout. It reveals no
 * data or configuration, only whether the database answered. File storage isn't checked here: an S3 blip
 * shouldn't take every task out of service.
 */
export async function GET() {
  const started = Date.now()

  const database = await Promise.race([
    (async () => {
      try {
        const { error } = await createServiceRoleClient().from('forge_feature_registry').select('feature_key', { count: 'exact', head: true }).limit(1)

        return error ? 'error' : 'ok'
      } catch {
        return 'error'
      }
    })(),
    new Promise<'timeout'>(resolve => setTimeout(() => resolve('timeout'), DATABASE_TIMEOUT_MS))
  ])

  const ok = database === 'ok'

  return NextResponse.json(
    { status: ok ? 'ok' : 'unavailable', database, ms: Date.now() - started },
    { status: ok ? 200 : 503, headers: { 'Cache-Control': 'no-store' } }
  )
}
