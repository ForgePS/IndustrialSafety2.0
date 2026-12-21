import { jsaRoute, respond } from '@/lib/forgeJsaApi'
import { listApprovalQueue } from '@/lib/forgeJsaManagement'

/** GET: JSAs awaiting site validation, supervisor review or safety manager review that the caller can see. */
export const GET = jsaRoute(async ({ actor }) => respond(await listApprovalQueue(actor)))
