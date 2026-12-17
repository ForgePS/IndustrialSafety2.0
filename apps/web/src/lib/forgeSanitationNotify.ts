import { createServiceRoleClient } from '@repo/supabase/server'

import { getEffectiveTenantAccess } from '@/lib/forgeEffectiveAccess'
import { selectAllPages, selectInChunks } from '@/lib/forgeInChunks'
import { covers, sanitationRights } from '@/lib/forgeSanitation'

/**
 * Port slice 30a: in-app and email notices for Sanitation. A dust exceedance and a critical finding go to everyone
 * who manages sanitation at the location (1.0 told only the person who recorded the dust). Failures are reported,
 * never thrown, so a notice can't undo the record it is about.
 */

const db = () => createServiceRoleClient() as any

const activeMemberIds = async (organizationId: string, userIds: string[]) => {
  if (!userIds.length) return new Set<string>()

  const { data, error } = await selectInChunks<{ user_id: string }>(userIds, chunk =>
    db().from('organization_memberships').select('user_id').eq('organization_id', organizationId).eq('is_active', true).in('user_id', chunk).order('user_id')
  )

  if (error) throw new Error('Unable to load organization members: ' + error.message)

  return new Set<string>((data || []).map((row: any) => row.user_id))
}

/** Active members whose sanitation.manage grant reaches the location. */
export const sanitationManagersAt = async (organizationId: string, locationId: string) => {
  const supabase = db()
  const { data: permissions } = await supabase.from('forge_permission_registry').select('id').eq('permission_key', 'sanitation.manage')
  const permissionIds = (permissions || []).map((row: any) => row.id)

  if (!permissionIds.length) return []

  const [{ data: grants }, { data: overrides }] = await Promise.all([
    supabase.from('forge_tenant_role_permissions').select('role_id').in('permission_id', permissionIds).eq('allowed', true),
    supabase.from('forge_user_permission_overrides').select('user_id').eq('organization_id', organizationId).in('permission_id', permissionIds).eq('override_state', 'allow')
  ])

  const roleIds = [...new Set<string>((grants || []).map((row: any) => row.role_id))]

  const { data: roleUsers } = roleIds.length
    ? await selectAllPages((from, to) =>
        supabase.from('forge_tenant_user_roles').select('user_id').eq('organization_id', organizationId).in('role_id', roleIds).order('user_id').order('role_id').range(from, to)
      )
    : { data: [] }

  const candidates = [
    ...(await activeMemberIds(organizationId, [...new Set<string>([...(roleUsers || []), ...(overrides || [])].map((row: any) => row.user_id))]))
  ]

  const checked = await Promise.all(
    candidates.map(async userId => {
      const rights = await sanitationRights(organizationId, userId, await getEffectiveTenantAccess({ organizationId, userId }))

      return covers(rights.manage, locationId) ? userId : null
    })
  )

  return checked.filter((userId): userId is string => Boolean(userId))
}

export const queueSanitationNotice = async ({
  organizationId,
  eventType,
  resource,
  notice,
  recipients,
  actorUserId
}: {
  organizationId: string
  eventType: string
  resource: { type: string; id: string }
  notice: { title: string; body: string; link: string }
  recipients: string[]
  actorUserId: string | null
}) => {
  const to = [...new Set(recipients.filter(Boolean))]

  if (!to.length) return { ok: true as const, sent: 0 }

  const supabase = db()

  try {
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

    if (deliveryError) throw new Error(deliveryError.message)

    return { ok: true as const, sent: to.length }
  } catch (error) {
    console.error('Sanitation notice failed:', error instanceof Error ? error.message : error)

    return { ok: false as const, sent: 0 }
  }
}
