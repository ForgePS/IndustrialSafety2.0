import { jsaRoute, respond } from '@/lib/forgeJsaApi'
import { transitionJsaLifecycle } from '@/lib/forgeJsaManagement'

/** POST { comment }: suspend an active revision. POST { action: 'reinstate' }: back to approved for re-publication. */
export const POST = jsaRoute<{ id: string }>(async ({ actor, params, body }) =>
  respond(await transitionJsaLifecycle(actor, params.id, body.action === 'reinstate' ? 'reinstate' : 'suspend', body))
)
