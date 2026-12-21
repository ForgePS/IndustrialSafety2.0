import { jsaRoute, respond } from '@/lib/forgeJsaApi'
import { acknowledgeJsa } from '@/lib/forgeJsaManagement'

/** POST { accepted, signatureName, signatureMethod, signatureData }: the signed-in employee acknowledges this revision. */
export const POST = jsaRoute<{ id: string }>(async ({ actor, params, body }) => respond(await acknowledgeJsa(actor, params.id, body), 201))
