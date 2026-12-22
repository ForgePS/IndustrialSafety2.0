import { jsaRoute, respond } from '@/lib/forgeJsaApi'
import { createBriefing, listBriefings } from '@/lib/forgeJsaBriefings'

/** GET ?status=open|planned|...&mine=true. POST { jsaId, workLocation, scheduledAt, equipmentId, leadPersonnelId, participantPersonnelIds }. */
export const GET = jsaRoute(async ({ actor, url }) =>
  respond(await listBriefings(actor, { status: url.searchParams.get('status'), mine: url.searchParams.get('mine') === 'true' }))
)
export const POST = jsaRoute(async ({ actor, body }) => respond(await createBriefing(actor, String(body.jsaId || ''), body), 201))
