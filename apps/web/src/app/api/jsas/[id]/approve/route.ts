import { jsaRoute, respond } from '@/lib/forgeJsaApi'
import { recordJsaReviewDecision } from '@/lib/forgeJsaManagement'

/**
 * POST: final (safety manager) approval, or a configured additional approval stage ({ stage }), with an electronic
 * signature. Approval is refused while any approval gate is open.
 */
export const POST = jsaRoute<{ id: string }>(async ({ actor, params, body }) =>
  respond(await recordJsaReviewDecision(actor, params.id, { ...body, stage: body.stage || 'safety_manager_review', decision: 'approved' }))
)
