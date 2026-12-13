import { createServiceRoleClient } from '@repo/supabase/server'

import type { EffectivePermission } from '@/lib/forgeEffectiveAccess'
import { getTenantScopeAssignments } from '@/lib/forgeScope'
import { selectAllPages } from '@/lib/forgeInChunks'

export const getScopedPersonnel = async ({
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
  let scoped: (query: any) => any

  switch (permission.scope) {
    case 'organization':
      scoped = query => query
      break

    case 'own':
      scoped = query => query.eq('auth_user_id', userId)
      break

    case 'assigned':
      scoped = query => query.or(`auth_user_id.eq.${userId},supervisor_user_id.eq.${userId}`)
      break

    case 'location': {
      const { locationIds } = await getTenantScopeAssignments({ organizationId, userId })

      if (!locationIds.length) return []
      scoped = query => query.in('location_id', locationIds)
      break
    }

    case 'division': {
      const { divisionIds } = await getTenantScopeAssignments({ organizationId, userId })

      if (!divisionIds.length) return []
      scoped = query => query.in('division_id', divisionIds)
      break
    }

    default:
      return []
  }

  // A company can have more people than one request returns, so read them a page at a time.
  const { data, error } = await selectAllPages<any>((from, to) => {
    const query = scoped(
      supabase
        .from('forge_personnel')
        .select('*, locations(name, code), divisions(name, code), department:forge_departments!forge_personnel_department_id_fkey(name, code), position:forge_positions!forge_personnel_position_id_fkey(name)')
        .eq('organization_id', organizationId)
    )

    return (includeArchived ? query : query.is('archived_at', null)).order('last_name').order('first_name').order('id').range(from, to)
  })

  if (error) throw new Error(`Unable to load personnel: ${error.message}`)

  return data || []
}
