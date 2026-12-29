import 'server-only'

import { createServiceRoleClient } from '@repo/supabase/server'

import { writeForgeAudit } from '@/lib/forgeAudit'
import { getEffectiveTenantAccess } from '@/lib/forgeEffectiveAccess'
import { hrRights, type Person, type StaffRight, everyone, reaches } from '@/lib/forgeHr'
import { fetchInChunks, mapWithConcurrency, selectAllPages } from '@/lib/forgeInChunks'

/**
 * Slice 49: in-app and email notices for Human Resources. A notice names the record and links to it, and leaves out
 * anything private (what a case says, pay, medical reasons), since email leaves Forge. A failed notice is logged and
 * audited, never thrown, so it can't undo the record it is about.
 */

const db = () => createServiceRoleClient() as any

export type HrNotice =
  | 'leave_requested'
  | 'leave_decided'
  | 'journey_started'
  | 'steps_due'
  | 'review_ready'
  | 'case_opened'
  | 'case_reply'
  | 'file_expiring'

const RIGHT_KEYS: Partial<Record<StaffRight, string>> = {
  timeOff: 'hr.time_off',
  manage: 'hr.manage',
  cases: 'hr.cases'
}

const activeMembers = async (organizationId: string, ids: (string | null | undefined)[]) => {
  const rows = await fetchInChunks<{ user_id: string }>(
    ids,
    chunk =>
      db()
        .from('organization_memberships')
        .select('user_id')
        .eq('organization_id', organizationId)
        .eq('is_active', true)
        .in('user_id', chunk)
        .order('user_id'),
    'Unable to load members'
  )

  return [...new Set(rows.map(row => row.user_id))]
}

/** Active members holding a staff right that reaches the record. With no record, those holding it company-wide. */
export const holdersOf = async (
  organizationId: string,
  right: 'timeOff' | 'manage' | 'cases',
  row: { location_id?: string | null; division_id?: string | null } | null
) => {
  const { data: permission, error } = await db()
    .from('forge_permission_registry')
    .select('id')
    .eq('permission_key', RIGHT_KEYS[right])
    .single()

  if (error) throw new Error(error.message)

  const [grants, overrides] = await Promise.all([
    selectAllPages<{ role_id: string }>((from, to) =>
      db()
        .from('forge_tenant_role_permissions')
        .select('role_id')
        .eq('permission_id', permission.id)
        .eq('allowed', true)
        .order('role_id')
        .range(from, to)
    ),
    selectAllPages<{ user_id: string }>((from, to) =>
      db()
        .from('forge_user_permission_overrides')
        .select('user_id')
        .eq('organization_id', organizationId)
        .eq('permission_id', permission.id)
        .eq('override_state', 'allow')
        .order('user_id')
        .range(from, to)
    )
  ])

  if (grants.error || overrides.error) throw new Error('Unable to load who runs HR.')

  const roleUsers = await fetchInChunks<{ user_id: string }>(
    (grants.data || []).map(item => item.role_id),
    chunk =>
      db()
        .from('forge_tenant_user_roles')
        .select('user_id')
        .eq('organization_id', organizationId)
        .in('role_id', chunk)
        .order('user_id')
        .order('role_id'),
    'Unable to load who runs HR'
  )

  const candidates = await activeMembers(
    organizationId,
    [...roleUsers, ...(overrides.data || [])].map(item => item.user_id)
  )

  const checked = await mapWithConcurrency(candidates, 6, async userId => {
    const rights = await hrRights(
      organizationId,
      userId,
      await getEffectiveTenantAccess({ organizationId, userId, strict: true }),
      true
    )

    return everyone(rights[right]) || (row && reaches(rights[right], row)) ? userId : null
  })

  return checked.filter((id): id is string => Boolean(id))
}

/** The nearest supervisor above a person who can sign in, or null. */
export const supervisorUser = (people: Person[], person: Person) => {
  const seen = new Set<string>([person.id])

  for (let next = person.supervisor_id; next && !seen.has(next); ) {
    seen.add(next)
    const above = people.find(item => item.id === next)

    if (!above) return null
    if (above.auth_user_id && !above.archived_at) return above.auth_user_id
    next = above.supervisor_id
  }

  return null
}

export const notifyHr = async ({
  organizationId,
  event,
  resource,
  title,
  body,
  link,
  to,
  actorUserId
}: {
  organizationId: string
  event: HrNotice
  resource: { type: string; id: string }
  title: string
  body: string
  link: string
  to: (string | null | undefined)[] | (() => Promise<(string | null | undefined)[]>)
  actorUserId: string | null
}) => {
  try {
    const wanted = (typeof to === 'function' ? await to() : to).filter(id => id && id !== actorUserId)
    const recipients = await activeMembers(organizationId, wanted)

    if (!recipients.length) return 0

    const { data: made, error } = await db()
      .from('forge_notification_events')
      .insert({
        organization_id: organizationId,
        source_module: 'human_resources',
        event_type: event,
        visibility: 'customer',
        resource_type: resource.type,
        resource_id: resource.id,
        actor_user_id: actorUserId,
        title: title.slice(0, 200),
        body: body.slice(0, 2000),
        payload: {}
      })
      .select('id')
      .single()

    if (error || !made) throw new Error(error?.message || 'no event')
    const now = new Date().toISOString()

    const { error: failed } = await db()
      .from('forge_notification_deliveries')
      .insert(
        recipients.flatMap(userId =>
          (['in_app', 'email'] as const).map(channel => ({
            event_id: made.id,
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
      )

    if (failed) {
      await db().from('forge_notification_events').delete().eq('id', made.id)
      throw new Error(failed.message)
    }

    return recipients.length
  } catch (error) {
    const reason = (error as Error).message

    console.error('[hr] notice', event, resource.type, resource.id, reason)
    await writeForgeAudit({
      actorUserId,
      organizationId,
      action: 'hr.notice_failed',
      entityType: resource.type,
      entityId: resource.id,
      afterValue: { notice: event },
      reason: reason.slice(0, 1000)
    }).catch(() => {})

    return 0
  }
}
