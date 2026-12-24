import { createServiceRoleClient } from '@repo/supabase/server'

import { getEffectiveTenantAccess } from '@/lib/forgeEffectiveAccess'
import { selectAllPages, selectInChunks } from '@/lib/forgeInChunks'
import { jsaWithinScope } from '@/lib/forgeJsa'
import type { JsaActor } from '@/lib/forgeJsaAccess'
import { statusLabel } from '@/lib/forgeJsaWorkflowRules'

/**
 * JSA notices through the shared notification service: one forge_notification_events row plus an in-app delivery
 * (sent) and an email delivery (pending, drained by the outbox job), deduped on payload.dedupe_key, the same shape
 * as forgePermitNotify. Recipients are always active members of the JSA's own organization whose permission scope
 * covers the JSA, so a notice never crosses tenants. Nobody is notified about their own action, and a notice
 * problem never fails the JSA action (callers catch).
 */

const SOURCE = 'jsa_jha'
const db = () => createServiceRoleClient() as any

type Notice = { userId: string; kind: string; dedupeKey: string; title: string; body: string; link: string }

const activeMembers = async (organizationId: string, userIds: string[]) => {
  if (!userIds.length) return new Set<string>()

  const { data } = await selectInChunks<any>(userIds, chunk =>
    db().from('organization_memberships').select('user_id').eq('organization_id', organizationId).eq('is_active', true).in('user_id', chunk).order('user_id')
  )

  
return new Set<string>((data || []).map((row: any) => row.user_id))
}

/** Queues each notice once. actorUserId is null for the scheduled job. Returns how many were new. */
export const queueJsaNotices = async (organizationId: string, resourceId: string, notices: Notice[], actorUserId: string | null) => {
  const members = await activeMembers(organizationId, [...new Set(notices.map(n => n.userId))])
  const supabase = db()
  let queued = 0

  for (const notice of notices) {
    if (notice.userId === actorUserId || !members.has(notice.userId)) continue
    const { data: existing } = await supabase.from('forge_notification_events').select('id').eq('source_module', SOURCE).eq('payload->>dedupe_key', notice.dedupeKey).limit(1)

    if (existing?.length) continue

    const { data: event, error } = await supabase
      .from('forge_notification_events')
      .insert({
        organization_id: organizationId,
        source_module: SOURCE,
        event_type: notice.kind,
        visibility: 'customer',
        resource_type: 'jsa',
        resource_id: resourceId,
        actor_user_id: actorUserId,
        title: notice.title.slice(0, 200),
        body: notice.body.slice(0, 2000),
        payload: { kind: notice.kind, dedupe_key: notice.dedupeKey, recipient_user_id: notice.userId }
      })
      .select('id')
      .single()

    if (error || !event) throw new Error('Unable to queue JSA notice: ' + (error?.message || 'no event'))

    const now = new Date().toISOString()

    const { error: deliveryError } = await supabase.from('forge_notification_deliveries').insert(
      (['in_app', 'email'] as const).map(channel => ({
        event_id: event.id,
        organization_id: organizationId,
        recipient_user_id: notice.userId,
        recipient_audience: 'customer',
        channel,
        status: channel === 'in_app' ? 'sent' : 'pending',
        title: notice.title.slice(0, 200),
        body: notice.body.slice(0, 2000),
        link_path: notice.link,
        sent_at: channel === 'in_app' ? now : null
      }))
    )

    if (deliveryError) {
      await supabase.from('forge_notification_events').delete().eq('id', event.id)
      throw new Error('Unable to queue JSA notice deliveries: ' + deliveryError.message)
    }

    queued++
  }

  
return queued
}

/** People's access already read in this run, by user id: for a job that checks many JSAs of one organization. */
export type JsaAccessCache = Map<string, ReturnType<typeof getEffectiveTenantAccess>>

/** Active members holding permissionKey whose scope covers the JSA. */
export const jsaPermissionHolders = async (organizationId: string, permissionKey: string, jsa: any, cache?: JsaAccessCache) => {
  const supabase = db()
  const { data: permissions } = await supabase.from('forge_permission_registry').select('id').eq('permission_key', permissionKey)
  const permissionIds = (permissions || []).map((row: any) => row.id)

  if (!permissionIds.length) return []

  const [{ data: assigned }, { data: overrides }] = await Promise.all([
    selectAllPages<any>((from, to) =>
      supabase.from('forge_tenant_user_roles').select('user_id, role_id').eq('organization_id', organizationId).order('user_id').order('role_id').range(from, to)
    ),
    supabase.from('forge_user_permission_overrides').select('user_id').eq('organization_id', organizationId).in('permission_id', permissionIds).eq('override_state', 'allow')
  ])

  const { data: grants } = await selectInChunks<any>(
    (assigned || []).map((row: any) => row.role_id),
    chunk => supabase.from('forge_tenant_role_permissions').select('role_id').in('role_id', chunk).in('permission_id', permissionIds).eq('allowed', true).order('role_id').order('permission_id')
  )

  const roleIds = new Set<string>((grants || []).map((row: any) => row.role_id))

  const candidates = [
    ...(await activeMembers(organizationId, [
      ...new Set<string>([...(assigned || []).filter((row: any) => roleIds.has(row.role_id)), ...(overrides || [])].map((row: any) => row.user_id))
    ]))
  ].slice(0, 200)

  const checked = await Promise.all(
    candidates.map(async userId => {
      const reading = cache?.get(userId) || getEffectiveTenantAccess({ organizationId, userId })

      cache?.set(userId, reading)
      const access = await reading
      const grant = access.effective.find(item => item.permissionKey === permissionKey && item.allowed)

      if (!grant) return null
      
return (await jsaWithinScope({ organizationId, userId, scope: grant.scope, jsa })) ? userId : null
    })
  )

  
return checked.filter((id): id is string => Boolean(id))
}

const usersOfPersonnel = async (organizationId: string, personnelIds: string[]) => {
  const { data } = await selectInChunks<any>(personnelIds, chunk =>
    db().from('forge_personnel').select('auth_user_id').eq('organization_id', organizationId).in('id', chunk)
  )

  
return (data || []).map((p: any) => p.auth_user_id).filter(Boolean) as string[]
}

const STAGE_NEXT_PERMISSION: Record<string, string> = {
  site_validation: 'jsa_jha.validate',
  supervisor_review: 'jsa_jha.review',
  safety_manager_review: 'jsa_jha.approve',
  approved: 'jsa_jha.publish'
}

export type JsaNoticeInput = {
  jsa: any
  event: string
  stage?: string
  decision?: string
  toStatus?: string
  comments?: string | null
  personnelIds?: string[]
  dueDate?: string | null
  stopWork?: { id: string; report_number: string; description: string }
}

export const notifyJsaEvent = async (actor: JsaActor, input: JsaNoticeInput) => {
  const { jsa } = input
  const org = actor.organizationId

  if (jsa.organization_id !== org) return 0
  const label = jsa.jsa_number + ' ' + jsa.title + ' (Rev ' + (jsa.revision_label ?? '') + ')'
  const link = '/jsas/' + jsa.id
  const notices: Notice[] = []
  const key = (suffix: string) => 'jsa:' + jsa.id + ':' + jsa.row_version + ':' + suffix

  const nextStatus = input.toStatus || ''

  if (STAGE_NEXT_PERMISSION[nextStatus] && (input.event === 'submit' || input.event === 'resubmit' || input.event === 'review_decision' || input.event === 'reinstate')) {
    const holders = await jsaPermissionHolders(org, STAGE_NEXT_PERMISSION[nextStatus], jsa)

    for (const userId of holders) {
      notices.push({
        userId,
        kind: 'jsa_action_required',
        dedupeKey: key(nextStatus + ':' + userId),
        title: 'JSA awaiting ' + statusLabel(nextStatus).toLowerCase() + ': ' + jsa.jsa_number,
        body: label + ' is ready for ' + statusLabel(nextStatus).toLowerCase() + '.',
        link
      })
    }
  }

  if (['changes_requested', 'rejected'].includes(nextStatus) && jsa.created_by) {
    notices.push({
      userId: jsa.created_by,
      kind: 'jsa_returned',
      dedupeKey: key(nextStatus),
      title: 'JSA ' + statusLabel(nextStatus).toLowerCase() + ': ' + jsa.jsa_number,
      body: label + ' was ' + statusLabel(nextStatus).toLowerCase() + (input.comments ? ': ' + input.comments : '.'),
      link
    })
  }

  if (input.event === 'assigned' && input.personnelIds?.length) {
    for (const userId of await usersOfPersonnel(org, input.personnelIds)) {
      notices.push({
        userId,
        kind: 'jsa_assigned',
        dedupeKey: 'jsa:' + (jsa.parent_jsa_id || jsa.id) + ':assigned:' + userId + ':' + (input.dueDate || ''),
        title: 'JSA assigned: ' + jsa.jsa_number,
        body: 'Review and acknowledge ' + jsa.jsa_number + ' ' + jsa.title + (input.dueDate ? ' by ' + input.dueDate : '') + '.',
        link: '/jsas/assigned'
      })
    }
  }

  if (input.event === 'activate' || input.event === 'suspend') {
    // Employees assigned to the lineage must (re)acknowledge a new revision; a suspension stops field use.
    const rootId = jsa.parent_jsa_id || jsa.id
    const { data: assigned } = await db().from('forge_jsa_assignments').select('personnel_id').eq('organization_id', org).eq('root_jsa_id', rootId).eq('completion_status', 'assigned')

    for (const userId of await usersOfPersonnel(org, (assigned || []).map((a: any) => a.personnel_id))) {
      notices.push({
        userId,
        kind: input.event === 'activate' ? 'jsa_revision_published' : 'jsa_suspended',
        dedupeKey: key(input.event + ':' + userId),
        title: (input.event === 'activate' ? 'New JSA revision to acknowledge: ' : 'JSA suspended - do not use: ') + jsa.jsa_number,
        body:
          input.event === 'activate'
            ? label + ' is now in effect. Review and acknowledge the current revision.'
            : label + ' was suspended' + (input.comments ? ': ' + input.comments : '.') + ' Stop work that relies on it.',
        link: '/jsas/assigned'
      })
    }
  }

  if (input.event === 'stop_work' && input.stopWork) {
    for (const userId of await jsaPermissionHolders(org, 'jsa_jha.stopwork_resolve', jsa)) {
      notices.push({
        userId,
        kind: 'jsa_stop_work',
        dedupeKey: 'jsa:stopwork:' + input.stopWork.id + ':' + userId,
        title: 'Stop-work reported: ' + input.stopWork.report_number,
        body: 'Work under ' + label + ' was stopped: ' + input.stopWork.description,
        link: '/jsas/stop-work'
      })
    }
  }

  if (!notices.length) return 0
  
return queueJsaNotices(org, jsa.id, notices, actor.userId)
}
