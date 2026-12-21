import { jsaRoute, respond } from '@/lib/forgeJsaApi'
import { authorizeBriefing } from '@/lib/forgeJsaBriefings'

/** POST: authorize work once every verification, permit and crew acknowledgment is in place. */
export const POST = jsaRoute<{ id: string }>(async ({ actor, params }) => respond(await authorizeBriefing(actor, params.id)))
