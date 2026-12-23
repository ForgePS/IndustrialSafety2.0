import { createServiceRoleClient } from '@repo/supabase/server'

import type { EffectivePermission } from '@/lib/forgeEffectiveAccess'
import { getScopedPersonnel } from '@/lib/forgePersonnel'
import { newestFirst, selectAll, selectInChunks } from '@/lib/forgeInChunks'

export const getTrainingScopePersonnel = async ({
  organizationId,
  userId,
  permission
}: {
  organizationId: string
  userId: string
  permission: EffectivePermission
}) => {
  return getScopedPersonnel({
    organizationId,
    userId,
    permission
  })
}

export const getTrainingOverview = async ({
  organizationId,
  userId,
  permission
}: {
  organizationId: string
  userId: string
  permission: EffectivePermission
}) => {
  const supabase = createServiceRoleClient() as any
  const personnel = await getTrainingScopePersonnel({ organizationId, userId, permission })
  const personnelIds = personnel.map((item: any) => item.id)

  // Every course (archived ones too, for the Active / Archived filter and old assignments), and active groups with
  // their members for the assignment list's group filter.
  const [{ data: courses }, assignmentsResult, completionsResult, { data: groups }, { data: members }] = await Promise.all([
    selectAll<any>(supabase.from('forge_training_courses').select('*').eq('organization_id', organizationId).order('title').order('id')),
    selectInChunks<any>(
      personnelIds,
      chunk =>
        supabase
          .from('forge_training_assignments')
          .select('*, forge_training_courses(title, course_code), forge_personnel(first_name, last_name, employee_number)')
          .eq('organization_id', organizationId)
          .in('personnel_id', chunk)
          .order('assigned_at', { ascending: false })
          .order('id'),
      newestFirst('assigned_at')
    ),
    selectInChunks<any>(
      personnelIds,
      chunk =>
        supabase
          .from('forge_training_completions')
          .select('*, forge_training_courses(title, course_code), forge_personnel(first_name, last_name, employee_number)')
          .eq('organization_id', organizationId)
          .in('personnel_id', chunk)
          .is('archived_at', null)
          .order('completed_at', { ascending: false })
          .order('id'),
      newestFirst('completed_at')
    ),
    supabase.from('forge_training_groups').select('id, name').eq('organization_id', organizationId).eq('is_active', true).order('name'),
    selectAll<any>(supabase.from('forge_training_group_members').select('group_id, personnel_id').eq('organization_id', organizationId).order('group_id').order('personnel_id'))
  ])

  if (assignmentsResult.error) throw new Error(`Unable to load training assignments: ${assignmentsResult.error.message}`)
  if (completionsResult.error) throw new Error(`Unable to load training completions: ${completionsResult.error.message}`)

  const memberIds = new Map<string, string[]>()

  for (const row of members || []) memberIds.set(row.group_id, [...(memberIds.get(row.group_id) || []), row.personnel_id])

  return {
    // Active courses (as before, for the AI tools' counts) and archived ones separately.
    courses: (courses || []).filter((course: any) => course.is_active),
    archivedCourses: (courses || []).filter((course: any) => !course.is_active),
    groups: (groups || []).map((group: any) => ({ id: group.id as string, name: group.name as string, memberIds: memberIds.get(group.id) || [] })),
    personnel,
    assignments: assignmentsResult.data || [],
    completions: completionsResult.data || []
  }
}

// ---------------------------------------------------------------------------
// The Training page. getTrainingOverview above reads every column of every record, which the AI tools and analytics
// need; the page shows a few columns, and only a page of completions at a time.
// ---------------------------------------------------------------------------

type TrainingScope = { organizationId: string; userId: string; permission: EffectivePermission }

export const COMPLETIONS_PAGE_SIZE = 100

export type TrainingCompletionRow = {
  id: string
  completed_at: string
  result: string
  approval_status: string
  hours: number | null
  forge_training_courses: { title: string; course_code: string | null } | null
  forge_personnel: { first_name: string; last_name: string; employee_number: string | null } | null
}

/** Whose training the viewer may see: null for everyone in the company, else the people in their scope. */
const trainingScopeIds = async (scope: TrainingScope): Promise<string[] | null> =>
  scope.permission.scope === 'organization' ? null : (await getTrainingScopePersonnel(scope)).map((person: any) => person.id as string)

const completionPage = async ({
  organizationId,
  personnelIds,
  resultLabels,
  q = '',
  offset = 0
}: {
  organizationId: string
  personnelIds: string[] | null
  resultLabels: Record<string, string>
  q?: string
  offset?: number
}): Promise<{ rows: TrainingCompletionRow[]; total: number }> => {
  const search = q.trim().toLowerCase().slice(0, 100)

  const { data, error } = await (createServiceRoleClient() as any).rpc('forge_training_completion_page', {
    p_organization_id: organizationId,
    p_personnel_ids: personnelIds,
    p_search: search,
    p_results: search ? Object.keys(resultLabels).filter(key => resultLabels[key]!.toLowerCase().includes(search)) : [],
    p_limit: COMPLETIONS_PAGE_SIZE,
    p_offset: offset
  })

  if (error) throw new Error(`Unable to load training completions: ${error.message}`)

  return { rows: data?.rows || [], total: Number(data?.total || 0) }
}

/** One page of the completions in the viewer's scope, newest first, with how many match the search in all. */
export const getTrainingCompletionPage = async ({
  resultLabels,
  q,
  offset,
  ...scope
}: TrainingScope & { resultLabels: Record<string, string>; q?: string; offset?: number }) =>
  completionPage({ organizationId: scope.organizationId, personnelIds: await trainingScopeIds(scope), resultLabels, q, offset })

/** What the Training page shows: courses, groups and assignments in the viewer's scope, and the first page of completions. */
export const getTrainingPageData = async ({ resultLabels, ...scope }: TrainingScope & { resultLabels: Record<string, string> }) => {
  const { organizationId } = scope
  const supabase = createServiceRoleClient() as any
  const personnelIds = await trainingScopeIds(scope)

  // The inner join leaves out archived people, as getScopedPersonnel does.
  const assignmentQuery = () =>
    supabase
      .from('forge_training_assignments')
      .select(
        'id, status, due_date, course_id, personnel_id, notes, assigned_at, forge_training_courses(title, course_code), forge_personnel!inner(first_name, last_name, employee_number)'
      )
      .eq('organization_id', organizationId)
      .is('forge_personnel.archived_at', null)

  const inOrder = (query: any) => query.order('assigned_at', { ascending: false }).order('id')

  const [coursesResult, assignmentsResult, completions, groupsResult, membersResult] = await Promise.all([
    selectAll<any>(
      supabase
        .from('forge_training_courses')
        .select('id, course_code, title, category_key, delivery_method, duration_minutes, is_active')
        .eq('organization_id', organizationId)
        .order('title')
        .order('id')
    ),
    personnelIds
      ? selectInChunks<any>(personnelIds, chunk => inOrder(assignmentQuery().in('personnel_id', chunk)), newestFirst('assigned_at'))
      : selectAll<any>(inOrder(assignmentQuery())),
    completionPage({ organizationId, personnelIds, resultLabels }),
    supabase.from('forge_training_groups').select('id, name').eq('organization_id', organizationId).eq('is_active', true).order('name'),
    selectAll<any>(
      supabase.from('forge_training_group_members').select('group_id, personnel_id').eq('organization_id', organizationId).order('group_id').order('personnel_id')
    )
  ])

  if (coursesResult.error) throw new Error(`Unable to load training courses: ${coursesResult.error.message}`)
  if (assignmentsResult.error) throw new Error(`Unable to load training assignments: ${assignmentsResult.error.message}`)

  const courses = coursesResult.data || []
  const memberIds = new Map<string, string[]>()

  for (const row of membersResult.data || []) {
    const ids = memberIds.get(row.group_id)

    if (ids) ids.push(row.personnel_id)
    else memberIds.set(row.group_id, [row.personnel_id])
  }

  return {
    courses: courses.filter((course: any) => course.is_active),
    archivedCourses: courses.filter((course: any) => !course.is_active),
    groups: (groupsResult.data || []).map((group: any) => ({ id: group.id as string, name: group.name as string, memberIds: memberIds.get(group.id) || [] })),
    assignments: assignmentsResult.data || [],
    completions
  }
}

/**
 * The home dashboard's training counts, counted in the database: overdue assignments, certifications expiring by
 * `renewBy` or already expired (the rules of assignmentOverdue and trainingRenewals), and how many completions fall
 * between each day in `since` and today.
 */
export const getTrainingDashboardCounts = async ({ today, renewBy, since, ...scope }: TrainingScope & { today: string; renewBy: string; since: string[] }) => {
  const { data, error } = await (createServiceRoleClient() as any).rpc('forge_training_dashboard_counts', {
    p_organization_id: scope.organizationId,
    p_personnel_ids: await trainingScopeIds(scope),
    p_today: today,
    p_renew_by: renewBy,
    p_since: since
  })

  if (error) throw new Error(`Unable to count training: ${error.message}`)

  return data as { overdue: number; expiring: number; expired: number; completed: number[] }
}

export const getMyTraining = async ({
  organizationId,
  userId
}: {
  organizationId: string
  userId: string
}) => {
  const supabase = createServiceRoleClient() as any

  const { data: personnel } = await supabase
    .from('forge_personnel')
    .select('*')
    .eq('organization_id', organizationId)
    .eq('auth_user_id', userId)
    .is('archived_at', null)
    .maybeSingle()

  if (!personnel) {
    return {
      personnel: null,
      assignments: [],
      completions: []
    }
  }

  const [{ data: assignments }, { data: completions }] = await Promise.all([
    supabase
      .from('forge_training_assignments')
      .select('*, forge_training_courses(title, course_code, description, delivery_method, duration_minutes)')
      .eq('organization_id', organizationId)
      .eq('personnel_id', personnel.id)
      .neq('status', 'canceled')
      .order('due_date', { ascending: true, nullsFirst: false }),
    supabase
      .from('forge_training_completions')
      .select('*, forge_training_courses(title, course_code, validity_months)')
      .eq('organization_id', organizationId)
      .eq('personnel_id', personnel.id)
      .is('archived_at', null)
      .order('completed_at', { ascending: false })
  ])

  return {
    personnel,
    assignments: assignments || [],
    completions: completions || []
  }
}
