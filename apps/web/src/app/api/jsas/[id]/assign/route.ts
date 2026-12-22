import { jsaRoute, respond } from '@/lib/forgeJsaApi'
import { assignJsa, cancelJsaAssignment } from '@/lib/forgeJsaManagement'

/** POST { personnelIds, dueDate, notes }: assign the JSA lineage. POST { cancelAssignmentId }: cancel one. */
export const POST = jsaRoute<{ id: string }>(async ({ actor, params, body }) => {
  if (body.cancelAssignmentId) return respond(await cancelJsaAssignment(actor, String(body.cancelAssignmentId)))
  
return respond(await assignJsa(actor, params.id, body))
})
