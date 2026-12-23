import { jsaRoute, respond } from '@/lib/forgeJsaApi'
import { acknowledgeBriefing } from '@/lib/forgeJsaBriefings'

/** POST { participantId, signatureName, signatureData, inPerson }: crew acknowledgment of the briefing. */
export const POST = jsaRoute<{ id: string }>(async ({ actor, params, body }) => respond(await acknowledgeBriefing(actor, params.id, body)))
