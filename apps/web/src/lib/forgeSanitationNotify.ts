import { createServiceRoleClient } from '@repo/supabase/server'

import { writeForgeAudit } from '@/lib/forgeAudit'
import { getEffectiveTenantAccess } from '@/lib/forgeEffectiveAccess'
import { fetchInChunks, mapWithConcurrency, selectAllPages } from '@/lib/forgeInChunks'
import { covers, sanitationRights } from '@/lib/forgeSanitation'
import type { SanitationNotice } from '@/lib/forgeSanitationRules'

/**
 * Port slice 30a: in-app and email notices for Sanitation. A dust exceedance and a critical finding go to everyone
 * who manages sanitation at the location (1.0 told only the person who recorded the dust). Failures are reported,
 * never thrown, so a notice can't undo the record it is about: each one is logged and written to the audit log
 * (`sanitation_notice.failed`, on the record the notice was about).
 */

const db = () => createServiceRoleClient() as any

type Resource = { type: string; id: string }
type NoticeText = { title: string; body: string; link: string }

/** Leaves a trace of a notice nobody got. Never throws. */
export const recordNoticeFailure = async ({
  organizationId,
  eventType,
  resource,
  actorUserId,
  reason
}: {
  organizationId: string
  eventType: SanitationNotice
  resource: Resource
  actorUserId: string | null
  reason: string
}) => {
  console.error('[sanitation] notice', eventType, resource.type, resource.id, reason)

  try {
    await writeForgeAudit({
      actorUserId,
      organizationId,
      action: 'sanitation_notice.failed',
      entityType: resource.type,
      entityId: resource.id,
      afterValue: { notice: eventType },
      reason: reason.slice(0, 1000)
    })
  } catch (error) {
    console.error('[sanitation] notice failure not recorded', resource.id, (error as Error).message)
  }
}

const activeMemberIds = async (organizationId: string, userIds: string[]) => {
  const members = await fetchInChunks<{ user_id: string }>(
    userIds,
    chunk => db().from('organization_memberships').select('user_id').eq('organization_id', organizationId).eq('is_active', true).in('user_id', chunk).order('user_id'),
    'Unable to load organization members'
  )

  return new Set<string>(members.map(row => row.user_id))
}

/** Active members whose sanitation.manage grant reaches the location. Throws when that can't be read. */
export const sanitationManagersAt = async (organizationId: string, locationId: string) => {
  const supabase = db()
  const { data: permission, error } = await supabase.from('forge_permission_registry').select('id').eq('permission_key', 'sanitation.manage').maybeSingle()

  if (error || !permission) throw new Error('Unable to load the sanitation permission: ' + (error?.message || 'not found'))

  // Role grants are read for every company's roles, so they are read page by page and matched in slices.
  const [grants, overrides] = await Promise.all([
    selectAllPages<{ role_id: string }>((from, to) =>
      supabase.from('forge_tenant_role_permissions').select('role_id').eq('permission_id', permission.id).eq('allowed', true).order('role_id').range(from, to)
    ),
    selectAllPages<{ user_id: string }>((from, to) =>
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

  const failed = grants.error || overrides.error

  if (failed) throw new Error('Unable to load who manages sanitation: ' + failed.message)

  const roleUsers = await fetchInChunks<{ user_id: string }>(
    (grants.data || []).map(row => row.role_id),
    chunk => supabase.from('forge_tenant_user_roles').select('user_id').eq('organization_id', organizationId).in('role_id', chunk).order('user_id').order('role_id'),
    'Unable to load who manages sanitation'
  )

  const candidates = [
    ...(await activeMemberIds(
      organizationId,
      [...roleUsers, ...(overrides.data || [])].map(row => row.user_id)
    ))
  ]

  // Strict: a failed read must not look like "manages nothing here".
  const checked = await mapWithConcurrency(candidates, 6, async userId => {
    const rights = await sanitationRights(organizationId, userId, await getEffectiveTenantAccess({ organizationId, userId, strict: true }), true)

    return covers(rights.manage, locationId) ? userId : null
  })

  return checked.filter((userId): userId is string => Boolean(userId))
}

/** One event with an in-app and an email delivery for each recipient who is still an active member. */
export const queueSanitationNotice = async ({
  organizationId,
  eventType,
  resource,
  notice,
  recipients,
  actorUserId
}: {
  organizationId: string
  eventType: SanitationNotice
  resource: Resource
  notice: NoticeText
  recipients: string[]
  actorUserId: string | null
}) => {
  try {
    const to = [...(await activeMemberIds(organizationId, recipients))]

    if (!to.length) return { ok: true as const, sent: 0 }

    const supabase = db()

    const { data: event, error } = await supabase
      .from('forge_notification_events')
      .insert({
        organization_id: organizationId,
        source_module: 'sanitation',
        event_type: eventType,
        visibility: 'customer',
        resource_type: resource.type,
        resource_id: resource.id,
        actor_user_id: actorUserId,
        title: notice.title.slice(0, 200),
        body: notice.body.slice(0, 2000),
        payload: {}
      })
      .select('id')
      .single()

    if (error || !event) throw new Error(error?.message || 'no event')

    const now = new Date().toISOString()

    const rows = to.flatMap(userId =>
      (['in_app', 'email'] as const).map(channel => ({
        event_id: event.id,
        organization_id: organizationId,
        recipient_user_id: userId,
        recipient_audience: 'customer',
        channel,
        status: channel === 'in_app' ? 'sent' : 'pending',
        title: notice.title.slice(0, 200),
        body: notice.body.slice(0, 2000),
        link_path: notice.link,
        sent_at: channel === 'in_app' ? now : null
      }))
    )

    const { error: deliveryError } = await supabase.from('forge_notification_deliveries').insert(rows)

    if (deliveryError) {
      await supabase.from('forge_notification_events').delete().eq('id', event.id)
      throw new Error(deliveryError.message)
    }

    return { ok: true as const, sent: to.length }
  } catch (error) {
    await recordNoticeFailure({ organizationId, eventType, resource, actorUserId, reason: (error as Error).message })

    return { ok: false as const, sent: 0 }
  }
}

/** A notice to everyone who manages sanitation at the location, except the person who acted. */
export const notifySanitationManagers = async ({ locationId, ...input }: Omit<Parameters<typeof queueSanitationNotice>[0], 'recipients'> & { locationId: string }) => {
  try {
    const recipients = (await sanitationManagersAt(input.organizationId, locationId)).filter(id => id !== input.actorUserId)

    return await queueSanitationNotice({ ...input, recipients })
  } catch (error) {
    await recordNoticeFailure({ ...input, reason: (error as Error).message })

    return { ok: false as const, sent: 0 }
  }
}
