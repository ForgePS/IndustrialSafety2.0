import { cookies } from 'next/headers'
import { createServiceRoleClient } from '@repo/supabase/server'

import { SUPPORT_SESSION_COOKIE, isLive } from '@/lib/forgeSupportAccessRules'

/**
 * Forge Support access, server side. Staff (forge_owner, forge_creator, forge_support) see inside a company only
 * through a grant one of its administrators approved and a read-only session opened under it
 * (supabase/migrations/20270127100000_forge_support_access.sql). Every state change goes through the
 * forge_support_access_* database functions; this file reads and calls them.
 *
 * Where a session takes effect:
 *  - getTenantContext (lib/forgeTenantContext.ts) makes the session's company the active one when the session cookie
 *    names a live session of the signed-in person;
 *  - getEffectiveTenantAccess (lib/forgeEffectiveAccess.ts) gives that person only non-sensitive view permissions there;
 *  - middleware.ts refuses every write request while the cookie is set.
 */

const db = () => createServiceRoleClient() as any

export type SupportSession = {
  id: string
  organizationId: string
  organizationName: string
  organizationSlug: string
  grantId: string
  staffUserId: string
  viewAsUserId: string | null
  viewAsName: string | null
  startedAt: string
  expiresAt: string
}

export class SupportAccessError extends Error {}

const HUMAN_CODES = new Set(['42501', '55000', '22023', 'P0002'])

/** Calls a forge_support_access_* function. Their raised messages are written for people; anything else is not. */
export const supportRpc = async <T = any>(name: string, args: Record<string, unknown>): Promise<T> => {
  const { data, error } = await db().rpc(name, args)

  if (error) {
    if (HUMAN_CODES.has(error.code)) throw new SupportAccessError(error.message)
    console.error(`[support-access] ${name}`, error.code, error.message)
    throw new SupportAccessError('That did not work. Please try again.')
  }

  return data as T
}

const namesFor = async (userIds: (string | null | undefined)[]) => {
  const ids = [...new Set(userIds.filter(Boolean))] as string[]

  if (!ids.length) return new Map<string, string>()
  const { data } = await db().from('users').select('user_id, name, email').in('user_id', ids)

  return new Map<string, string>((data || []).map((row: any) => [row.user_id, row.name || row.email || 'Unknown user']))
}

/** The open session this person has in this company, or null. Used for every access check, so it stays one query. */
export const supportSessionForAccess = async (organizationId: string, userId: string, strict = false) => {
  const { data, error } = await db()
    .from('forge_support_access_sessions')
    .select('id, view_as_user_id, expires_at, ended_at')
    .eq('organization_id', organizationId)
    .eq('staff_user_id', userId)
    .is('ended_at', null)
    .gt('expires_at', new Date().toISOString())
    .maybeSingle()

  if (error && strict) throw new Error('Unable to load support access: ' + error.message)

  return data && isLive(data) ? (data as { id: string; view_as_user_id: string | null; expires_at: string }) : null
}

/** The live session named by this browser's cookie, if it belongs to the signed-in person. */
export const getCookieSupportSession = async (userId: string): Promise<SupportSession | null> => {
  const cookieStore = await cookies()
  const sessionId = cookieStore.get(SUPPORT_SESSION_COOKIE)?.value

  if (!sessionId || !/^[0-9a-f-]{36}$/i.test(sessionId)) return null

  const { data: row } = await db()
    .from('forge_support_access_sessions')
    .select('id, organization_id, grant_id, staff_user_id, view_as_user_id, started_at, expires_at, ended_at, organizations(id, name, slug, status)')
    .eq('id', sessionId)
    .eq('staff_user_id', userId)
    .maybeSingle()

  if (!row || !isLive(row) || row.organizations?.status !== 'active') return null

  const names = row.view_as_user_id ? await namesFor([row.view_as_user_id]) : new Map<string, string>()

  return {
    id: row.id,
    organizationId: row.organization_id,
    organizationName: row.organizations.name,
    organizationSlug: row.organizations.slug,
    grantId: row.grant_id,
    staffUserId: row.staff_user_id,
    viewAsUserId: row.view_as_user_id,
    viewAsName: row.view_as_user_id ? names.get(row.view_as_user_id) || null : null,
    startedAt: row.started_at,
    expiresAt: row.expires_at
  }
}

/** Whether this browser still carries a session cookie (live or not), so staff can clear it. */
export const hasSupportSessionCookie = async () => Boolean((await cookies()).get(SUPPORT_SESSION_COOKIE)?.value)

const grantView = (row: any, names: Map<string, string>, organizations?: Map<string, any>) => ({
  id: row.id as string,
  organizationId: row.organization_id as string,
  organizationName: organizations?.get(row.organization_id)?.name || '',
  status: (row.status === 'active' && !isLive({ ended_at: null, expires_at: row.expires_at }) ? 'expired' : row.status) as string,
  reason: row.reason as string,
  ticketReference: (row.ticket_reference || null) as string | null,
  requestedByName: names.get(row.requested_by) || 'Forge Support',
  requestedHours: row.requested_hours as number,
  approvedByName: row.approved_by ? names.get(row.approved_by) || 'An administrator' : null,
  startsAt: (row.starts_at || null) as string | null,
  expiresAt: (row.expires_at || null) as string | null,
  createdAt: row.created_at as string
})

export type SupportGrantView = ReturnType<typeof grantView>

/** Staff console: companies open to support now, this person's waiting requests, and their open sessions. */
export const staffSupportOverview = async (userId: string) => {
  const now = new Date().toISOString()

  const [{ data: open }, { data: pending }, { data: sessions }, { data: organizations }] = await Promise.all([
    db().from('forge_support_access_grants').select('*').eq('status', 'active').gt('expires_at', now).order('expires_at'),
    db().from('forge_support_access_grants').select('*').eq('status', 'pending').eq('requested_by', userId).order('created_at', { ascending: false }),
    db().from('forge_support_access_sessions').select('id, organization_id, view_as_user_id, expires_at, ended_at').eq('staff_user_id', userId).is('ended_at', null).gt('expires_at', now),
    db().from('organizations').select('id, name, slug, status').eq('status', 'active').order('name')
  ])

  const organizationById = new Map<string, any>((organizations || []).map((org: any) => [org.id, org]))
  const names = await namesFor([...(open || []), ...(pending || [])].flatMap((row: any) => [row.requested_by, row.approved_by]))
  const sessionByOrg = new Map<string, any>((sessions || []).map((row: any) => [row.organization_id, row]))

  // Members a session may view the app as, for each open company.
  const openOrgIds = [...new Set((open || []).map((row: any) => row.organization_id))] as string[]

  const { data: memberships } = openOrgIds.length
    ? await db().from('organization_memberships').select('organization_id, user_id').in('organization_id', openOrgIds).eq('is_active', true)
    : { data: [] }

  const memberNames = await namesFor((memberships || []).map((row: any) => row.user_id))
  const membersByOrg = new Map<string, { userId: string; name: string }[]>()

  for (const row of memberships || []) {
    const list = membersByOrg.get(row.organization_id) || []

    list.push({ userId: row.user_id, name: memberNames.get(row.user_id) || 'Unknown user' })
    membersByOrg.set(row.organization_id, list)
  }

  return {
    open: (open || []).map((row: any) => ({
      ...grantView(row, names, organizationById),
      session: sessionByOrg.get(row.organization_id)
        ? { id: sessionByOrg.get(row.organization_id).id as string, expiresAt: sessionByOrg.get(row.organization_id).expires_at as string }
        : null,
      members: (membersByOrg.get(row.organization_id) || []).sort((a, b) => a.name.localeCompare(b.name))
    })),
    pending: (pending || []).map((row: any) => grantView(row, names, organizationById)),
    organizations: (organizations || []).map((org: any) => ({ id: org.id as string, name: org.name as string }))
  }
}

/** Company page: grants (newest first), open sessions and the audit trail. */
export const companySupportOverview = async (organizationId: string) => {
  const now = new Date().toISOString()

  const [{ data: grants }, { data: sessions }, { data: audit }] = await Promise.all([
    db().from('forge_support_access_grants').select('*').eq('organization_id', organizationId).order('created_at', { ascending: false }).limit(50),
    db().from('forge_support_access_sessions').select('id, staff_user_id, view_as_user_id, started_at, expires_at, ended_at').eq('organization_id', organizationId).is('ended_at', null).gt('expires_at', now),
    db().from('forge_support_access_audit').select('*').eq('organization_id', organizationId).order('created_at', { ascending: false }).limit(300)
  ])

  const names = await namesFor([
    ...(grants || []).flatMap((row: any) => [row.requested_by, row.approved_by]),
    ...(sessions || []).flatMap((row: any) => [row.staff_user_id, row.view_as_user_id]),
    ...(audit || []).flatMap((row: any) => [row.actor_user_id, row.view_as_user_id])
  ])

  return {
    grants: (grants || []).map((row: any) => grantView(row, names)),
    sessions: (sessions || []).map((row: any) => ({
      id: row.id as string,
      staffName: names.get(row.staff_user_id) || 'Forge Support',
      viewAsName: row.view_as_user_id ? names.get(row.view_as_user_id) || null : null,
      startedAt: row.started_at as string,
      expiresAt: row.expires_at as string
    })),
    audit: (audit || []).map((row: any) => ({
      id: String(row.id),
      createdAt: row.created_at as string,
      actorName: row.actor_user_id ? names.get(row.actor_user_id) || 'Unknown user' : 'Forge (automatic)',
      actorKind: row.actor_kind as string,
      action: row.action as string,
      summary: row.summary as string,
      viewAsName: row.view_as_user_id ? names.get(row.view_as_user_id) || null : null
    }))
  }
}

export type TicketSupportAccess = {
  grantId: string
  status: 'pending' | 'active' | 'declined' | 'revoked' | 'expired'
  requestedHours: number
  requestedByName: string
  expiresAt: string | null
  sessionOpen: boolean
}

/** The latest support access grant asked for from this ticket, or null (help desk ticket pages). */
export const ticketSupportAccess = async (organizationId: string, ticketId: string): Promise<TicketSupportAccess | null> => {
  const { data: grant } = await db()
    .from('forge_support_access_grants')
    .select('id, status, requested_hours, requested_by, expires_at')
    .eq('organization_id', organizationId)
    .eq('ticket_id', ticketId)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle()

  if (!grant) return null
  const live = grant.status === 'active' && isLive({ ended_at: null, expires_at: grant.expires_at })

  const [names, { count }] = await Promise.all([
    namesFor([grant.requested_by]),
    live
      ? db()
          .from('forge_support_access_sessions')
          .select('id', { count: 'exact', head: true })
          .eq('grant_id', grant.id)
          .is('ended_at', null)
          .gt('expires_at', new Date().toISOString())
      : Promise.resolve({ count: 0 })
  ])

  return {
    grantId: grant.id,
    status: grant.status === 'active' && !live ? 'expired' : grant.status,
    requestedHours: grant.requested_hours,
    requestedByName: names.get(grant.requested_by) || 'Forge Support',
    expiresAt: grant.expires_at,
    sessionOpen: Boolean(count)
  }
}
