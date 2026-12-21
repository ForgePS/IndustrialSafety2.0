import { jsaRoute, respond } from '@/lib/forgeJsaApi'
import { loadJsaWorkspace, recordJsaReviewDecision } from '@/lib/forgeJsaManagement'

/**
 * POST: a signed review decision for the JSA's current stage (site validation, supervisor review or safety manager
 * review): { decision, comments, signatureName, signatureMethod, signatureData, expectedRowVersion }.
 */
export const POST = jsaRoute<{ id: string }>(async ({ actor, params, body }) => {
  const loaded = await loadJsaWorkspace(actor, params.id)

  if (!loaded.ok) return respond(loaded)
  
return respond(await recordJsaReviewDecision(actor, params.id, { ...body, stage: body.stage || loaded.jsa.status }))
})
