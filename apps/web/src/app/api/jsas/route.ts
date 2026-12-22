import { jsaRoute, pageParams, respond } from '@/lib/forgeJsaApi'
import { copyJsaTemplate } from '@/lib/forgeJsaTemplates'
import { createBlankJsa, listJsasForActor } from '@/lib/forgeJsaManagement'

/** GET /api/jsas: JSAs in the caller's scope (paged). POST /api/jsas: create a draft, blank or from a template. */
export const GET = jsaRoute(async ({ actor, url }) => {
  const { page, pageSize, from, to } = pageParams(url)

  const result = await listJsasForActor(actor, {
    status: url.searchParams.get('status'),
    search: url.searchParams.get('search'),
    locationId: url.searchParams.get('locationId'),
    departmentId: url.searchParams.get('departmentId'),
    fieldUseOnly: url.searchParams.get('fieldUse') === 'true',
    from,
    to
  })

  
return respond(result.ok ? { ...result, page, pageSize } : result)
})

export const POST = jsaRoute(async ({ actor, body }) => {
  if (body.templateId) return respond(await copyJsaTemplate(actor, String(body.templateId), body), 201)
  
return respond(await createBlankJsa(actor, body), 201)
})
