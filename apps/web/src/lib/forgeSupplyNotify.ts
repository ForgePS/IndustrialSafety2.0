import { createServiceRoleClient } from '@repo/supabase/server'

import { getEffectiveTenantAccess } from '@/lib/forgeEffectiveAccess'
import { selectAllPages, selectInChunks } from '@/lib/forgeInChunks'
import { getTenantScopeAssignments } from '@/lib/forgeScope'
import type { SupplyRequest } from '@/lib/forgeSupplyRequests'

/**
 * Port slice 28b: notices about safety supply requests, through the shared notification service (one
 * forge_notification_events row per recipient with an in-app delivery and a pending email delivery that the outbox drain
 * sends), same shape as forgeScanNotify.ts. 1.0 notified only the station's chosen people; here:
 *
 * - a new request goes to the station's chosen people, or, when it names nobody (or the request came from the app), to
 *   active members with supplies.issue whose grant reaches the supply room's location. Urgent requests say so first.
 * - approved, backordered, ready, denied, fulfilled and cancelled-by-the-team go to the requester when their personnel
 *   record has a login.
 *
 * The person who acted is never told about their own action. Never throws: a notice problem must never fail a request.
 */

const SOURCE = 'safety_supplies'
const ISSUE_PERMISSION = 'supplies.issue'

const db = () => createServiceRoleClient() as any

const activeMemberIds = async (organizationId: string, userIds: string[]) => {
  const ids = [...new Set(userIds.filter(Boolean))]

  if (!ids.length) return new Set<string>()

  const { data } = await selectInChunks<any>(ids, chunk =>
    db()
      .from('organization_memberships')
      .select('user_id')
      .eq('organization_id', organizationId)
      .eq('is_active', true)
      .in('user_id', chunk)
      .order('user_id')
  )

  return new Set<string>((data || []).map((row: any) => row.user_id))
}

/** Members holding supplies.issue through a role or an allow override (a prefilter; the grant is checked after). */
const issueCandidates = async (organizationId: string) => {
  const supabase = db()

  const { data: permission } = await supabase
    .from('forge_permission_registry')
    .select('id')
    .eq('permission_key', ISSUE_PERMISSION)
    .maybeSingle()

  if (!permission) return []

  // Role grants are read for every company's roles, so they and the role and override holders are read page by page.
  const [{ data: grants }, { data: overrides }] = await Promise.all([
    selectAllPages<any>((from, to) =>
      supabase
        .from('forge_tenant_role_permissions')
        .select('role_id')
        .eq('permission_id', permission.id)
        .eq('allowed', true)
        .order('role_id')
        .range(from, to)
    ),
    selectAllPages<any>((from, to) =>
      supabase
        .from('forge_user_permission_overrides')
        .select('user_id')
        .eq('organization_id', organizationId)
        .eq('permission_id', permission.id)
        .eq('override_state', 'allow')
        .order('user_id')
        .range(from, to)
    )
  ])

  const roleIds = [...new Set<string>((grants || []).map((row: any) => row.role_id))]

  const { data: roleUsers } = await selectInChunks<any>(roleIds, chunk =>
    supabase
      .from('forge_tenant_user_roles')
      .select('user_id')
      .eq('organization_id', organizationId)
      .in('role_id', chunk)
      .order('user_id')
      .order('role_id')
  )

  return [...new Set<string>([...(roleUsers || []), ...(overrides || [])].map((row: any) => row.user_id))]
}

/** Who should hear about a new request at a location: supplies.issue holders whose grant reaches it. */
export const supplyTeamAt = async (organizationId: string, locationId: string) => {
  const members = await activeMemberIds(organizationId, await issueCandidates(organizationId))
  const result: string[] = []

  await Promise.all(
    [...members].map(async userId => {
      const access = await getEffectiveTenantAccess({ organizationId, userId })
      const grant = access.effective.find(item => item.permissionKey === ISSUE_PERMISSION && item.allowed)

      if (!grant) return
      if (grant.scope === 'organization') return void result.push(userId)
      if (grant.scope !== 'location') return
      const assignments = await getTenantScopeAssignments({ organizationId, userId })

      if ((assignments.locationIds || []).includes(locationId)) result.push(userId)
    })
  )

  return result
}

const queue = async ({
  organizationId,
  userIds,
  actorUserId,
  eventType,
  request,
  dedupe,
  title,
  body,
  link,
  urgent = false
}: {
  organizationId: string
  userIds: string[]
  actorUserId: string | null
  eventType: string
  request: Pick<SupplyRequest, 'id' | 'request_number'>
  dedupe: string
  title: string
  body: string
  link: string
  urgent?: boolean
}) => {
  const supabase = db()
  const recipients = [...(await activeMemberIds(organizationId, userIds))].filter(id => id !== actorUserId)
  const now = new Date().toISOString()
  let queued = 0

  for (const userId of recipients) {
    const dedupeKey = `${dedupe}:${userId}`

    const { data: existing } = await supabase
      .from('forge_notification_events')
      .select('id')
      .eq('source_module', SOURCE)
      .eq('payload->>dedupe_key', dedupeKey)
      .limit(1)

    if (existing?.length) continue

    const { data: event, error } = await supabase
      .from('forge_notification_events')
      .insert({
        organization_id: organizationId,
        source_module: SOURCE,
        event_type: eventType,
        visibility: 'customer',
        resource_type: 'supply_request',
        resource_id: request.id,
        actor_user_id: actorUserId,
        title: title.slice(0, 200),
        body: body.slice(0, 2000),
        payload: {
          kind: eventType,
          dedupe_key: dedupeKey,
          recipient_user_id: userId,
          request_number: request.request_number,
          urgent
        }
      })
      .select('id')
      .single()

    if (error || !event) {
      console.error('[supplies] request notice event', request.id, error?.message)
      continue
    }

    const { error: deliveryError } = await supabase.from('forge_notification_deliveries').insert(
      (['in_app', 'email'] as const).map(channel => ({
        event_id: event.id,
        organization_id: organizationId,
        recipient_user_id: userId,
        recipient_audience: 'customer',
        channel,
        status: channel === 'in_app' ? 'sent' : 'pending',
        title: title.slice(0, 200),
        body: body.slice(0, 2000),
        link_path: link,
        sent_at: channel === 'in_app' ? now : null
      }))
    )

    if (deliveryError) {
      await supabase.from('forge_notification_events').delete().eq('id', event.id)
      console.error('[supplies] request notice delivery', request.id, deliveryError.message)
      continue
    }

    queued += 1
  }

  return queued
}

/** A new request: the station's chosen people, else the supplies team at the room's location. */
export const notifyRequestSubmitted = async ({
  organizationId,
  request,
  lineCount,
  roomName,
  notifyUserIds,
  actorUserId
}: {
  organizationId: string
  request: SupplyRequest
  lineCount: number
  roomName: string
  notifyUserIds: string[]
  actorUserId: string | null
}) => {
  try {
    const chosen = await activeMemberIds(organizationId, notifyUserIds)
    const userIds = chosen.size ? [...chosen] : await supplyTeamAt(organizationId, request.location_id)
    const urgent = request.priority === 'urgent'

    return await queue({
      organizationId,
      userIds,
      actorUserId,
      eventType: urgent ? 'supply_request_urgent' : 'supply_request_submitted',
      request,
      dedupe: `supply-request:${request.id}:submitted`,
      title: `${urgent ? 'URGENT: ' : ''}Supply request ${request.request_number} from ${request.requester_name}`,
      body: `${lineCount} item${lineCount === 1 ? '' : 's'} requested from ${roomName}.${request.needed_by ? ` Needed by ${request.needed_by}.` : ''}`,
      link: `/supplies/requests/${request.id}`,
      urgent
    })
  } catch (error) {
    console.error('[supplies] request notice', request.id, (error as Error).message)

    return 0
  }
}

const REQUESTER_NOTICES: Record<string, { title: string; body: string }> = {
  approved: { title: 'approved', body: 'Your supply request was approved.' },
  backordered: { title: 'backordered', body: 'Some of what you asked for is on backorder.' },
  ready: { title: 'ready for pickup', body: 'Your supplies are ready for pickup.' },
  denied: { title: 'not approved', body: 'Your supply request was not approved.' },
  fulfilled: { title: 'handed over', body: 'Your supplies were handed over.' },
  cancelled: { title: 'cancelled', body: 'Your supply request was cancelled.' }
}

/** A change the requester should know about, to their login when they have one. */
export const notifyRequester = async ({
  organizationId,
  request,
  kind,
  message,
  actorUserId,
  eventKey
}: {
  organizationId: string
  request: SupplyRequest
  kind: string
  message: string | null
  actorUserId: string | null
  eventKey: string
}) => {
  const notice = REQUESTER_NOTICES[kind]

  if (!notice || !request.personnel_id) return 0

  try {
    const { data: person } = await db()
      .from('forge_personnel')
      .select('auth_user_id')
      .eq('organization_id', organizationId)
      .eq('id', request.personnel_id)
      .maybeSingle()

    if (!person?.auth_user_id) return 0

    return await queue({
      organizationId,
      userIds: [person.auth_user_id],
      actorUserId,
      eventType: `supply_request_${kind}`,
      request,
      dedupe: `supply-request:${request.id}:${kind}:${eventKey}`,
      title: `Supply request ${request.request_number} ${notice.title}`,
      body: [notice.body, message].filter(Boolean).join(' '),
      link: `/supplies/my-requests/${request.id}`
    })
  } catch (error) {
    console.error('[supplies] requester notice', request.id, (error as Error).message)

    return 0
  }
}
