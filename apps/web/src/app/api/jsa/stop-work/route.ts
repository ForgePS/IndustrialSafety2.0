import { jsaRoute, respond } from '@/lib/forgeJsaApi'
import { createStopWorkReport, listStopWorkReports } from '@/lib/forgeJsaBriefings'

/** GET ?status=open|resolved|restart_authorized. POST { jsaId?, executionId?, locationId?, description, immediateAction, requiresJsaRevision }. */
export const GET = jsaRoute(async ({ actor, url }) => respond(await listStopWorkReports(actor, { status: url.searchParams.get('status') })))
export const POST = jsaRoute(async ({ actor, body }) => respond(await createStopWorkReport(actor, body), 201))
