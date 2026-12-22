import { jsaRoute, respond } from '@/lib/forgeJsaApi'
import { advanceBriefing, loadBriefingWorkspace, updateBriefingVerification } from '@/lib/forgeJsaBriefings'

/** GET: briefing with crew, permits, hazards and authorization blockers. PATCH: verification. POST { to }: start. */
export const GET = jsaRoute<{ id: string }>(async ({ actor, params }) => respond(await loadBriefingWorkspace(actor, params.id)))
export const PATCH = jsaRoute<{ id: string }>(async ({ actor, params, body }) => respond(await updateBriefingVerification(actor, params.id, body)))
export const POST = jsaRoute<{ id: string }>(async ({ actor, params, body }) =>
  respond(await advanceBriefing(actor, params.id, body.to === 'active' ? 'active' : 'briefing'))
)
