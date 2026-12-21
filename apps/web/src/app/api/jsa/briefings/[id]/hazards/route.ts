import { jsaRoute, respond } from '@/lib/forgeJsaApi'
import { reportFieldHazard, reviewFieldHazard } from '@/lib/forgeJsaBriefings'

/**
 * POST { description, suggestedControl, invalidatesJsa }: report an additional field hazard (blocks authorization
 * until reassessed). POST { reportId, status, notes }: review a report.
 */
export const POST = jsaRoute<{ id: string }>(async ({ actor, params, body }) => {
  if (body.reportId) return respond(await reviewFieldHazard(actor, String(body.reportId), body))
  
return respond(await reportFieldHazard(actor, { ...body, executionId: params.id }), 201)
})
