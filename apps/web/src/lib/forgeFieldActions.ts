import { createServiceRoleClient } from '@repo/supabase/server'

import { getUserNames } from '@/lib/forgeLoto'
import { correctiveActionWithinScope } from '@/lib/forgeCorrectiveActions'
import type { EffectivePermission } from '@/lib/forgeEffectiveAccess'
import { listRecordEvidence } from '@/lib/forgeEvidence'
import { listActionInspectionPhotos } from '@/lib/forgeInspectionPhotos'
import type { FieldSession } from '@/lib/forgeField'
import { canCompleteCapa } from '@/lib/forgeFieldRules'

/**
 * Field slice F3: the person's corrective actions. The list is what's assigned to them; a detail page is open to
 * anyone whose corrective_actions.view scope reaches the action, as on the desktop. Updates need view, photos
 * edit + records.evidence.upload, completing corrective_actions.submit (and edit when the plan is still empty).
 */

const db = () => createServiceRoleClient() as any

const grantOf = (session: FieldSession, key: string): EffectivePermission | null => session.access.effective.find(item => item.permissionKey === key && item.allowed) || null

const mayUseActions = (session: FieldSession) => session.view.moduleRoutes.has('/corrective-actions') && Boolean(grantOf(session, 'corrective_actions.view'))

const LIST_STATUSES = ['open', 'in_progress', 'pending_verification']

export const listMyFieldActions = async (session: FieldSession) => {
  if (!mayUseActions(session)) return null

  const { data, error } = await db()
    .from('forge_corrective_actions')
    .select('id, action_number, title, status, severity, due_at, location_id, locations(name)')
    .eq('organization_id', session.organizationId)
    .eq('assigned_user_id', session.userId)
    .is('archived_at', null)
    .in('status', LIST_STATUSES)
    .order('due_at', { ascending: true, nullsFirst: false })
    .limit(200)

  if (error) throw new Error('Unable to load corrective actions: ' + error.message)

  return (data || []) as any[]
}

export const loadFieldAction = async (session: FieldSession, actionId: string) => {
  if (!mayUseActions(session)) return null

  const { data: action } = await db().from('forge_corrective_actions').select('*, locations(name)').eq('organization_id', session.organizationId).eq('id', actionId).maybeSingle()

  if (!action || action.archived_at) return null

  const within = (key: string) => {
    const grant = grantOf(session, key)

    return grant ? correctiveActionWithinScope({ organizationId: session.organizationId, userId: session.userId, scope: grant.scope, action }) : Promise.resolve(false)
  }

  const [mayView, mayEdit, maySubmit] = await Promise.all([within('corrective_actions.view'), within('corrective_actions.edit'), within('corrective_actions.submit')])

  if (!mayView) return null

  const [{ data: comments }, evidence, inspectionPhotos] = await Promise.all([
    db()
      .from('forge_corrective_action_comments')
      .select('id, comment, created_by, created_at')
      .eq('organization_id', session.organizationId)
      .eq('corrective_action_id', actionId)
      .order('created_at', { ascending: false })
      .limit(30),
    listRecordEvidence({ organizationId: session.organizationId, resourceType: 'corrective_action', resourceId: actionId }),
    listActionInspectionPhotos(session.organizationId, actionId)
  ])

  const names = await getUserNames({ organizationId: session.organizationId, userIds: (comments || []).map((row: any) => row.created_by) })
  const workable = ['open', 'in_progress'].includes(action.status)

  return {
    action,
    comments: (comments || []).map((row: any) => ({ ...row, author: names[row.created_by] || null })),
    photos: evidence.filter(row => row.evidence_type === 'photo').map(row => ({ id: row.id, fileName: row.file_name, uploadedAt: row.uploaded_at })),
    inspectionPhotos,
    canUploadPhotos: workable && mayEdit && session.view.permissions.has('records.evidence.upload'),
    canComplete: maySubmit && canCompleteCapa(action.status, session.view.permissions) && (Boolean(String(action.action_plan || '').trim()) || mayEdit),
    needsPlan: !String(action.action_plan || '').trim()
  }
}

export type FieldAction = NonNullable<Awaited<ReturnType<typeof loadFieldAction>>>
