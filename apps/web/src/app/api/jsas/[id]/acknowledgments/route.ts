import { jsaRoute, respond } from '@/lib/forgeJsaApi'
import { listAcknowledgmentStatus } from '@/lib/forgeJsaManagement'
import { loadJsaForActor } from '@/lib/forgeJsaAccess'

/** GET: assigned employees and whether each acknowledged the current revision of this JSA's lineage. */
export const GET = jsaRoute<{ id: string }>(async ({ actor, params, url }) => {
  const loaded = await loadJsaForActor(actor, params.id, 'jsa_jha.view')

  if (!loaded.ok) return respond(loaded)
  
return respond(await listAcknowledgmentStatus(actor, { rootJsaId: loaded.jsa.parent_jsa_id || loaded.jsa.id, status: url.searchParams.get('status') }))
})
