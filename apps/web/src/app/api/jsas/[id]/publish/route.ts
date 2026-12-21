import { jsaRoute, respond } from '@/lib/forgeJsaApi'
import { transitionJsaLifecycle } from '@/lib/forgeJsaManagement'

/** POST: make an approved revision the active one (supersedes the previous active revision). */
export const POST = jsaRoute<{ id: string }>(async ({ actor, params, body }) => respond(await transitionJsaLifecycle(actor, params.id, 'activate', body)))
