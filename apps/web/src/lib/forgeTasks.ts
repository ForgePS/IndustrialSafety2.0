import { createServiceRoleClient } from '@repo/supabase/server'
import type { EffectivePermission } from '@/lib/forgeEffectiveAccess'
import { getTenantScopeAssignments } from '@/lib/forgeScope'
import { selectAll } from '@/lib/forgeInChunks'

/** A subtask or checklist item. */
export type TaskItem = { id: string; kind: 'subtask' | 'checklist'; title: string; done_at: string | null }

/** Whether a task's subtasks and checklist can still change: not once it is finished, or while a CAPA runs it. */
export const taskListsOpen = (task: { archived_at?: string | null; status: string; source_type?: string | null }) =>
  !task.archived_at && !['completed', 'canceled'].includes(task.status) && task.source_type !== 'corrective_action'

export const taskWithinScope = async ({
  organizationId,
  userId,
  scope,
  task
}: {
  organizationId: string
  userId: string
  scope: string | null
  task: {
    organization_id: string
    assigned_user_id?: string | null
    created_by?: string | null
    location_id?: string | null
    division_id?: string | null
  }
}) => {
  if (task.organization_id !== organizationId) return false

  if (scope === 'organization') return true

  if (scope === 'own' || scope === 'assigned') {
    return task.assigned_user_id === userId || task.created_by === userId
  }

  const assignments = await getTenantScopeAssignments({ organizationId, userId })

  if (scope === 'location') {
    return Boolean(
      (task.location_id && assignments.locationIds.includes(task.location_id)) ||
      task.assigned_user_id === userId
    )
  }

  if (scope === 'division') {
    return Boolean(
      (task.division_id && assignments.divisionIds.includes(task.division_id)) ||
      task.assigned_user_id === userId
    )
  }

  return false
}

export const getScopedTasks = async ({
  organizationId,
  userId,
  permission,
  includeArchived = false
}: {
  organizationId: string
  userId: string
  permission: EffectivePermission
  includeArchived?: boolean
}) => {
  const supabase = createServiceRoleClient() as any

  let query = supabase
    .from('forge_tasks')
    .select('*, forge_personnel!forge_tasks_assigned_personnel_id_fkey(first_name, last_name, employee_number, auth_user_id), locations(name, code), divisions(name, code), forge_task_items(done_at)')
    .eq('organization_id', organizationId)
    .order('due_at', { ascending: true, nullsFirst: false })
    .order('created_at', { ascending: false })
    .order('id')

  if (!includeArchived) query = query.is('archived_at', null)

  switch (permission.scope) {
    case 'organization':
      break
    case 'own':
    case 'assigned':
      query = query.or('assigned_user_id.eq.' + userId + ',created_by.eq.' + userId)
      break
    case 'location': {
      const { locationIds } = await getTenantScopeAssignments({ organizationId, userId })
      if (!locationIds.length) {
        query = query.eq('assigned_user_id', userId)
      } else {
        query = query.or(
          'assigned_user_id.eq.' + userId + ',location_id.in.(' + locationIds.join(',') + ')'
        )
      }
      break
    }
    case 'division': {
      const { divisionIds } = await getTenantScopeAssignments({ organizationId, userId })
      if (!divisionIds.length) {
        query = query.eq('assigned_user_id', userId)
      } else {
        query = query.or(
          'assigned_user_id.eq.' + userId + ',division_id.in.(' + divisionIds.join(',') + ')'
        )
      }
      break
    }
    default:
      return []
  }

  // Read past the 1,000-row cap a page at a time.
  const { data, error } = await selectAll<any>(query)
  if (error) throw new Error('Unable to load Tasks: ' + error.message)

  return data || []
}

export const getTaskDetail = async ({
  organizationId,
  taskId
}: {
  organizationId: string
  taskId: string
}) => {
  const supabase = createServiceRoleClient() as any

  const [{ data: comments, error: commentsError }, { data: activity, error: activityError }, { data: items, error: itemsError }] = await Promise.all([
    supabase
      .from('forge_task_comments')
      .select('*')
      .eq('organization_id', organizationId)
      .eq('task_id', taskId)
      .order('created_at'),
    supabase
      .from('forge_task_activity')
      .select('*')
      .eq('organization_id', organizationId)
      .eq('task_id', taskId)
      .order('created_at', { ascending: false }),
    supabase
      .from('forge_task_items')
      .select('id, kind, title, done_at')
      .eq('organization_id', organizationId)
      .eq('task_id', taskId)
      .order('sort_order')
      .order('created_at')
      .order('id')
  ])

  if (commentsError) throw new Error('Unable to load task comments: ' + commentsError.message)
  if (activityError) throw new Error('Unable to load task activity: ' + activityError.message)
  if (itemsError) throw new Error('Unable to load task lists: ' + itemsError.message)

  return {
    comments: comments || [],
    activity: activity || [],
    items: (items || []) as TaskItem[]
  }
}
