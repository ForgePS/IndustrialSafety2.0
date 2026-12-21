import { can } from '@/lib/forgeJsaAccess'
import { jsaRoute, respond } from '@/lib/forgeJsaApi'
import { getJsaSettings, updateJsaSettings } from '@/lib/forgeJsaManagement'

/** GET: the organization's JSA policy. PUT: update it (jsa_jha.settings_manage). */
export const GET = jsaRoute(async ({ actor }) => {
  if (!can(actor, 'jsa_jha.view')) return respond({ ok: false, status: 403, error: 'You do not have permission to view JSA settings.' })
  
return respond({ ok: true, settings: await getJsaSettings(actor.organizationId) })
})
export const PUT = jsaRoute(async ({ actor, body }) => respond(await updateJsaSettings(actor, body)))
