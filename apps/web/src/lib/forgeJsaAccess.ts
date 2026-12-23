import { createServiceRoleClient } from '@repo/supabase/server'

import { getEffectiveTenantAccess } from '@/lib/forgeEffectiveAccess'
import { jsaWithinScope } from '@/lib/forgeJsa'
import { getTenantScopeAssignments } from '@/lib/forgeScope'
import { getTenantContext } from '@/lib/forgeTenantContext'

/**
 * Server-side authorization for the JSA management module. The tenant always comes from the signed-in session
 * (getTenantContext), never from a request body or query string. Every service in forgeJsaManagement,
 * forgeJsaBriefings, forgeJsaTemplates and forgeJsaDocuments takes a JsaActor produced here and re-checks the
 * permission and record scope it needs, so API routes and server actions share one enforcement path.
 */

export type JsaActor = {
  organizationId: string
  userId: string
  email: string | null

  // permission key -> scope (own / assigned / location / division / organization) for every allowed permission
  permissions: Map<string, string | null>
}

export type JsaFailure = { ok: false; error: string; status: number; conflict?: boolean }
export type JsaResult<T> = ({ ok: true } & T) | JsaFailure

export const fail = (error: string, status = 400, conflict = false): JsaFailure => ({ ok: false, error, status, ...(conflict ? { conflict } : {}) })

export const db = () => createServiceRoleClient() as any

/** The signed-in user's actor in the active organization, or null when signed out or without an organization. */
export const getJsaActor = async (): Promise<JsaActor | null> => {
  const context = await getTenantContext()

  if (!context.user || !context.activeOrganization) return null

  const access = await getEffectiveTenantAccess({ organizationId: context.activeOrganization.id, userId: context.user.id })
  const permissions = new Map<string, string | null>()

  for (const item of access.effective) if (item.allowed) permissions.set(item.permissionKey, (item as any).scope ?? null)

  return {
    organizationId: context.activeOrganization.id,
    userId: context.user.id,
    email: (context.user as any).email ?? null,
    permissions
  }
}

export const can = (actor: JsaActor, permissionKey: string) => actor.permissions.has(permissionKey)
export const scopeOf = (actor: JsaActor, permissionKey: string) => actor.permissions.get(permissionKey) ?? null

/** Actor plus a required permission; null when either is missing. */
export const requireJsaActor = async (permissionKey: string) => {
  const actor = await getJsaActor()

  if (!actor || !can(actor, permissionKey)) return null
  
return actor
}

/**
 * Loads a JSA revision of the actor's organization and checks that it lies within the scope the actor holds for
 * permissionKey. Another tenant's id resolves as "not found", never as "forbidden", so ids cannot be probed.
 */
export const loadJsaForActor = async (actor: JsaActor, jsaId: string, permissionKey: string) => {
  if (!can(actor, permissionKey)) return fail('You do not have permission for this action.', 403)
  if (!isUuid(jsaId)) return fail('JSA not found.', 404)

  const { data: jsa, error } = await db()
    .from('forge_jsas')
    .select('*')
    .eq('organization_id', actor.organizationId)
    .eq('id', jsaId)
    .maybeSingle()

  if (error) return fail(error.message, 500)
  if (!jsa) return fail('JSA not found.', 404)

  const allowed = await jsaWithinScope({
    organizationId: actor.organizationId,
    userId: actor.userId,
    scope: scopeOf(actor, permissionKey),
    jsa
  })

  if (!allowed) return fail('JSA not found.', 404)

  return { ok: true as const, jsa }
}

/**
 * The filter that restricts a forge_jsas query to the rows the actor may see for permissionKey:
 * `query = (await jsaScopeFilter(actor, key))(query)`. It resolves to a function, never to the query itself: Supabase
 * query builders are thenable, so an async function that returned one would run it and hand back the response.
 *
 * With `embedded`, the query is on a table that embeds its JSA, and must select it as `forge_jsas!inner(...)`: the
 * filter then drops rows whose JSA is out of scope. That keeps the scope check in the database, where a list of JSA
 * ids in the URL would pass the gateway's limit at a few hundred JSAs.
 */
export const jsaScopeFilter = async (actor: JsaActor, permissionKey: string, { embedded = false } = {}): Promise<(query: any) => any> => {
  const scope = scopeOf(actor, permissionKey)

  if (scope === 'organization') return query => query

  if (scope === 'location' || scope === 'division') {
    const assignments = await getTenantScopeAssignments({ organizationId: actor.organizationId, userId: actor.userId })
    const ids = scope === 'location' ? assignments.locationIds : assignments.divisionIds
    const column = scope === 'location' ? 'location_id' : 'division_id'
    const clauses = ['created_by.eq.' + actor.userId]

    if (ids.length) clauses.push(column + '.in.(' + ids.join(',') + ')')

    return query => query.or(clauses.join(','), embedded ? { referencedTable: 'forge_jsas' } : undefined)
  }

  return query => query.eq((embedded ? 'forge_jsas.' : '') + 'created_by', actor.userId)
}

export const isUuid = (value: unknown): value is string =>
  typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)

export const cleanText = (value: unknown, max = 4000) => {
  if (typeof value !== 'string') return null
  const cleaned = value.trim()

  
return cleaned ? cleaned.slice(0, max) : null
}

export const cleanList = (value: unknown, max = 4000) => {
  if (Array.isArray(value)) return cleanText(value.map(v => String(v ?? '').trim()).filter(Boolean).join('\n'), max)
  
return cleanText(value, max)
}

/** The forge_personnel row of the signed-in user in this organization, if any. */
export const actorPersonnel = async (actor: JsaActor) => {
  const { data } = await db()
    .from('forge_personnel')
    .select('id, first_name, last_name, auth_user_id, location_id')
    .eq('organization_id', actor.organizationId)
    .eq('auth_user_id', actor.userId)
    .maybeSingle()

  
return data as { id: string; first_name: string | null; last_name: string | null; auth_user_id: string; location_id: string | null } | null
}

/** Checks that each id belongs to a row of `table` in the actor's organization. */
export const sameTenant = async (actor: JsaActor, table: string, ids: (string | null | undefined)[]) => {
  const wanted = [...new Set(ids.filter((id): id is string => Boolean(id)))]

  if (!wanted.length) return true
  if (!wanted.every(isUuid)) return false
  const { data, error } = await db().from(table).select('id').eq('organization_id', actor.organizationId).in('id', wanted)

  if (error) return false
  
return (data || []).length === wanted.length
}
