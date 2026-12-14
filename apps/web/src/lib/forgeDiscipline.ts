import 'server-only'

import { createServiceRoleClient } from '@repo/supabase/server'

import { disciplineImpact } from '@/lib/forgeDisciplineRules'
import type { EffectivePermission } from '@/lib/forgeEffectiveAccess'
import { fetchAllRows } from '@/lib/forgeFetchAll'
import { getTenantScopeAssignments, personnelRecordWithinScope } from '@/lib/forgeScope'
import { companyTimeZone } from '@/lib/forgeSupplyAccess'
import { todayIn } from '@/lib/forgeSupplyRules'

/** Port slice 29: disciplinary actions on the personnel file (reads and access; writes are in the personnel actions). */

const db = () => createServiceRoleClient() as any

export type DisciplinaryAction = {
  id: string
  organization_id: string
  personnel_id: string
  action_type: string
  category: string
  action_date: string
  reason: string
  details: string | null
  issued_by_name: string | null
  points: number
  counts_until: string
  status: 'active' | 'rescinded'
  rescinded_at: string | null
  rescinded_reason: string | null
  rescinded_by: string | null
  created_by: string | null
  created_at: string
  updated_at: string
  archived_at: string | null
}

export type DisciplinePerson = {
  id: string
  organization_id: string
  auth_user_id?: string | null
  supervisor_user_id?: string | null
  location_id?: string | null
  division_id?: string | null
}

const COLUMNS =
  'id, organization_id, personnel_id, action_type, category, action_date, reason, details, issued_by_name, points, counts_until, status, rescinded_at, rescinded_reason, rescinded_by, created_by, created_at, updated_at, archived_at'

/**
 * What the viewer may do with this person's disciplinary actions. Both permissions are scoped like the personnel file,
 * except that "own" and "assigned" never reach discipline (no one sees or records their own, nor their team's, through
 * those scopes). Manage includes view, as in 1.0.
 */
export const disciplineAccess = async ({
  organizationId,
  userId,
  access,
  person
}: {
  organizationId: string
  userId: string
  access: { effective: EffectivePermission[] }
  person: DisciplinePerson
}) => {
  const reaches = async (key: string) => {
    const permission = access.effective.find(item => item.permissionKey === key && item.allowed)

    if (!permission || permission.scope === 'own' || permission.scope === 'assigned') return false

    return personnelRecordWithinScope({ organizationId, userId, scope: permission.scope ?? null, record: person })
  }

  const canManage = await reaches('personnel.discipline.manage')
  const canView = canManage || (await reaches('personnel.discipline.view'))

  return { canView, canManage }
}

export const disciplineToday = async (organizationId: string) => todayIn(await companyTimeZone(organizationId))

export const listDisciplinaryActions = async (organizationId: string, personnelId: string) => {
  const { data, error } = await db()
    .from('forge_personnel_disciplinary_actions')
    .select(COLUMNS)
    .eq('organization_id', organizationId)
    .eq('personnel_id', personnelId)
    .is('archived_at', null)
    .order('action_date', { ascending: false })
    .order('created_at', { ascending: false })

  if (error) throw new Error(error.message)

  return (data || []) as DisciplinaryAction[]
}

export const loadDisciplinaryAction = async (organizationId: string, personnelId: string, id: string) => {
  const { data } = await db()
    .from('forge_personnel_disciplinary_actions')
    .select(COLUMNS)
    .eq('organization_id', organizationId)
    .eq('personnel_id', personnelId)
    .eq('id', id)
    .is('archived_at', null)
    .maybeSingle()

  return (data || null) as DisciplinaryAction | null
}

/** A person's actions and the points they take off the safety score today. */
export const personDiscipline = async (organizationId: string, personnelId: string) => {
  const [actions, today] = await Promise.all([
    listDisciplinaryActions(organizationId, personnelId),
    disciplineToday(organizationId)
  ])

  return { actions, today, impact: disciplineImpact(actions, today) }
}

export const loadDisciplinePerson = async (organizationId: string, personnelId: string) => {
  const { data } = await db()
    .from('forge_personnel')
    .select('*')
    .eq('organization_id', organizationId)
    .eq('id', personnelId)
    .maybeSingle()

  return (data || null) as (DisciplinePerson & Record<string, any>) | null
}

export type DisciplineRow = {
  personnelId: string
  locationId: string | null
  divisionId: string | null
  type: string
  status: string
  day: string
}

/**
 * Every unarchived disciplinary action the grant reaches (analytics: the employee score and the report's discipline
 * section). Organization scope sees all; location and division scope see the people placed there; own and assigned
 * see none, as on the personnel file.
 */
export const scopedDisciplineRows = async ({
  organizationId,
  userId,
  scope
}: {
  organizationId: string
  userId: string
  scope: string | null
}): Promise<DisciplineRow[]> => {
  if (scope !== 'organization' && scope !== 'location' && scope !== 'division') return []

  const rows = await fetchAllRows<any>(
    () =>
      db()
        .from('forge_personnel_disciplinary_actions')
        .select('id, personnel_id, action_type, status, action_date, forge_personnel!inner(location_id, division_id)')
        .eq('organization_id', organizationId)
        .is('archived_at', null)
        .order('id'),
    'Unable to load disciplinary actions'
  )

  const placed = rows.map(
    (row): DisciplineRow => ({
      personnelId: row.personnel_id,
      locationId: row.forge_personnel?.location_id || null,
      divisionId: row.forge_personnel?.division_id || null,
      type: row.action_type,
      status: row.status,
      day: row.action_date
    })
  )

  if (scope === 'organization') return placed
  const { locationIds, divisionIds } = await getTenantScopeAssignments({ organizationId, userId })

  return placed.filter(row =>
    scope === 'location'
      ? Boolean(row.locationId && locationIds.includes(row.locationId))
      : Boolean(row.divisionId && divisionIds.includes(row.divisionId))
  )
}
