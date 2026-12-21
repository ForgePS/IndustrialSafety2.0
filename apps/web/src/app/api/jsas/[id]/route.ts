import { jsaRoute, respond } from '@/lib/forgeJsaApi'
import { loadJsaWorkspace, transitionJsaLifecycle, updateJsaSections } from '@/lib/forgeJsaManagement'

/** GET: the full JSA revision. PATCH: edit general sections (draft / changes requested). DELETE: archive. */
export const GET = jsaRoute<{ id: string }>(async ({ actor, params }) => respond(await loadJsaWorkspace(actor, params.id)))

export const PATCH = jsaRoute<{ id: string }>(async ({ actor, params, body }) =>
  respond(await updateJsaSections(actor, params.id, body.values || {}, Number(body.expectedRowVersion)))
)

const ARCHIVE_BY_STATUS: Record<string, string> = { rejected: 'archive_rejected', retired: 'archive_retired', superseded: 'archive_superseded' }

export const DELETE = jsaRoute<{ id: string }>(async ({ actor, params, url }) => {
  const loaded = await loadJsaWorkspace(actor, params.id)

  if (!loaded.ok) return respond(loaded)
  const key = ARCHIVE_BY_STATUS[loaded.jsa.status]

  if (!key) return respond({ ok: false, status: 409, error: 'Only rejected, retired or superseded revisions can be archived. Retire an active revision first.' })
  
return respond(await transitionJsaLifecycle(actor, params.id, key, { comment: url.searchParams.get('reason'), expectedRowVersion: loaded.jsa.row_version }))
})
