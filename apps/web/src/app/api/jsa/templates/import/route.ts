import { jsaRoute, respond } from '@/lib/forgeJsaApi'
import { importJsaTemplates } from '@/lib/forgeJsaTemplates'

/**
 * POST { scope: 'tenant' | 'platform', industryKey, packageKey?, templates: [...], mode: 'validate' | 'apply' }.
 * Validate returns the preview / error report without writing. Apply writes only when everything validates.
 */
export const POST = jsaRoute(async ({ actor, body }) => respond(await importJsaTemplates(actor, body)))
