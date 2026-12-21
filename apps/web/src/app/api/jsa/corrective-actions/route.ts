import { jsaRoute, respond } from '@/lib/forgeJsaApi'
import { createJsaCorrectiveAction, listJsaCorrectiveActions } from '@/lib/forgeJsaBriefings'

/** GET ?open=true. POST { jsaId, hazardId?, stopWorkReportId?, title, description, dueAt, assignedPersonnelId, severity }. */
export const GET = jsaRoute(async ({ actor, url }) => respond(await listJsaCorrectiveActions(actor, { open: url.searchParams.get('open') === 'true' })))
export const POST = jsaRoute(async ({ actor, body }) => respond(await createJsaCorrectiveAction(actor, body), 201))
