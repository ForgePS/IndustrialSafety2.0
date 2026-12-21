import { jsaRoute, respond } from '@/lib/forgeJsaApi'
import { getJsaDashboard } from '@/lib/forgeJsaManagement'

/** GET: dashboard counts. Filters: locationId, departmentId, workAreaId, equipmentId, category, riskLevel, status, personnelId, from, to. */
export const GET = jsaRoute(async ({ actor, url }) => {
  const q = (k: string) => url.searchParams.get(k)

  
return respond(
    await getJsaDashboard(actor, {
      locationId: q('locationId'),
      departmentId: q('departmentId'),
      workAreaId: q('workAreaId'),
      equipmentId: q('equipmentId'),
      category: q('category'),
      riskLevel: q('riskLevel'),
      status: q('status'),
      personnelId: q('personnelId'),
      from: q('from'),
      to: q('to')
    })
  )
})
