import { jsaRoute, respond } from '@/lib/forgeJsaApi'
import { bulkCopyJsaTemplates, listJsaTemplates } from '@/lib/forgeJsaTemplates'

/** GET: platform and own-organization templates (filters: industry, category, search, source) plus package catalog. */
export const GET = jsaRoute(async ({ actor, url }) => {
  const source = url.searchParams.get('source')

  
return respond(
    await listJsaTemplates(actor, {
      industry: url.searchParams.get('industry'),
      category: url.searchParams.get('category'),
      search: url.searchParams.get('search'),
      source: source === 'platform' || source === 'tenant' ? source : null
    })
  )
})

/** POST { templateIds, locationId }: bulk-copy templates into independent draft JSAs. */
export const POST = jsaRoute(async ({ actor, body }) => respond(await bulkCopyJsaTemplates(actor, body.templateIds, body), 201))
