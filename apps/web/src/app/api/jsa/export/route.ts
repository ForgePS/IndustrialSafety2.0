import { fileResponse, jsaRoute, respond } from '@/lib/forgeJsaApi'
import { exportJsaManualPdf, exportJsaRegisterXlsx } from '@/lib/forgeJsaDocuments'
import { XLSX_MIME } from '@/lib/forgeXlsxWrite'

/** GET ?type=manual|department|register&locationId=&departmentId= */
export const GET = jsaRoute(async ({ actor, url }) => {
  const type = url.searchParams.get('type')
  const filters = { locationId: url.searchParams.get('locationId'), departmentId: url.searchParams.get('departmentId') }

  if (type === 'register') {
    const result = await exportJsaRegisterXlsx(actor, filters)

    
return result.ok ? fileResponse(result.bytes, result.filename, XLSX_MIME) : respond(result)
  }

  if (type === 'department' && !filters.departmentId) return respond({ ok: false, status: 400, error: 'Choose a department.' })
  const result = await exportJsaManualPdf(actor, filters)

  
return result.ok ? fileResponse(result.bytes, result.filename, 'application/pdf') : respond(result)
})
