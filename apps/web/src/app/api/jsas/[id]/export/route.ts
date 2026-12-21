import { fileResponse, jsaRoute, respond } from '@/lib/forgeJsaApi'
import { exportJsaPdf } from '@/lib/forgeJsaDocuments'

/** GET: this exact revision as a PDF. Revisions not authorized for field use carry their banner on every page. */
export const GET = jsaRoute<{ id: string }>(async ({ actor, params }) => {
  const result = await exportJsaPdf(actor, params.id)

  if (!result.ok) return respond(result)
  
return fileResponse(result.bytes, result.filename, 'application/pdf')
})
