import { jsaRoute, respond } from '@/lib/forgeJsaApi'
import { listJsaRevisions, reviseJsa } from '@/lib/forgeJsaManagement'

/** GET: every revision of the JSA's lineage. POST: start a new draft revision. */
export const GET = jsaRoute<{ id: string }>(async ({ actor, params }) => respond(await listJsaRevisions(actor, params.id)))
export const POST = jsaRoute<{ id: string }>(async ({ actor, params, body }) => respond(await reviseJsa(actor, params.id, body), 201))
