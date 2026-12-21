import { jsaRoute, respond } from '@/lib/forgeJsaApi'
import { loadJsaWorkspace, transitionJsaLifecycle } from '@/lib/forgeJsaManagement'

/** POST: send a draft (or a changes-requested revision) to site validation. */
export const POST = jsaRoute<{ id: string }>(async ({ actor, params, body }) => {
  const loaded = await loadJsaWorkspace(actor, params.id)

  if (!loaded.ok) return respond(loaded)
  const key = loaded.jsa.status === 'changes_requested' ? 'resubmit' : 'submit'

  
return respond(await transitionJsaLifecycle(actor, params.id, key, body))
})
