import { jsaRoute, respond } from '@/lib/forgeJsaApi'
import { getJsaTemplate } from '@/lib/forgeJsaTemplates'

/** GET: template preview (platform or own organization) and this organization's existing copies. */
export const GET = jsaRoute<{ id: string }>(async ({ actor, params }) => respond(await getJsaTemplate(actor, params.id)))
