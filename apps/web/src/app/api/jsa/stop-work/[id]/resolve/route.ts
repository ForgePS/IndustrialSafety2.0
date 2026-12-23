import { jsaRoute, respond } from '@/lib/forgeJsaApi'
import { resolveStopWorkReport } from '@/lib/forgeJsaBriefings'

/** POST { action: 'resolve', resolution } or { action: 'authorize_restart' }. */
export const POST = jsaRoute<{ id: string }>(async ({ actor, params, body }) => respond(await resolveStopWorkReport(actor, params.id, body)))
