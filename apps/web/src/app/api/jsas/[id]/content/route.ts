import { jsaRoute, respond } from '@/lib/forgeJsaApi'
import { applyJsaContentOperation } from '@/lib/forgeJsaManagement'

/**
 * POST /api/jsas/:id/content { op, ... }: builder edits of a draft revision. op is one of update_sections, add_step,
 * update_step, delete_step, duplicate_step, reorder_steps, add_hazard, update_hazard, delete_hazard, add_control,
 * update_control, delete_control, add_ppe, delete_ppe, add_permit, delete_permit, add_reference, delete_reference.
 */
export const POST = jsaRoute<{ id: string }>(async ({ actor, params, body }) => respond(await applyJsaContentOperation(actor, params.id, body)))
