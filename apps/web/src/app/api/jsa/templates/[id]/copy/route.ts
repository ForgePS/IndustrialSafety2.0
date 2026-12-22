import { jsaRoute, respond } from '@/lib/forgeJsaApi'
import { copyJsaTemplate } from '@/lib/forgeJsaTemplates'

/** POST { title, locationId, departmentId, workAreaId, equipmentId, allowDuplicate }: copy into a draft JSA. */
export const POST = jsaRoute<{ id: string }>(async ({ actor, params, body }) => respond(await copyJsaTemplate(actor, params.id, body), 201))
