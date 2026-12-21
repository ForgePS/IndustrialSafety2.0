import { jsaRoute, respond } from '@/lib/forgeJsaApi'
import { applyJsaValidationOperation } from '@/lib/forgeJsaManagement'

/** POST /api/jsas/:id/validate { op: item | evidence | risk | control, ... }: site validation entries. */
export const POST = jsaRoute<{ id: string }>(async ({ actor, params, body }) => respond(await applyJsaValidationOperation(actor, params.id, body)))
