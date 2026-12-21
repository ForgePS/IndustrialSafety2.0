import { jsaRoute, respond } from '@/lib/forgeJsaApi'
import { completeBriefing } from '@/lib/forgeJsaBriefings'

/** POST { notes }: close out completed work. */
export const POST = jsaRoute<{ id: string }>(async ({ actor, params, body }) => respond(await completeBriefing(actor, params.id, body)))
