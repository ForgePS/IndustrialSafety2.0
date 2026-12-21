import { createServiceRoleClient } from '@repo/supabase/server'

import type { EmergencyNumber } from '@/lib/forgeFieldOpsRules'

/**
 * Field slice F6: the plant emergency numbers (1.0's plantEmergencyNumber). Everyone in the company may read them;
 * the actions check emergency_management.edit and its scope before writing.
 */

const db = () => createServiceRoleClient() as any

export const EMERGENCY_NUMBER_COLUMNS = 'id, location_id, label, phone, is_primary, sort_order'

export const listEmergencyNumbers = async (organizationId: string): Promise<EmergencyNumber[]> => {
  const { data, error } = await db()
    .from('forge_emergency_numbers')
    .select(EMERGENCY_NUMBER_COLUMNS)
    .eq('organization_id', organizationId)
    .order('location_id', { ascending: true, nullsFirst: true })
    .order('sort_order')
    .order('label')

  if (error) throw new Error('Unable to load emergency numbers: ' + error.message)

  return (data || []) as EmergencyNumber[]
}

export const loadEmergencyNumber = async (organizationId: string, id: string) => {
  const { data } = await db().from('forge_emergency_numbers').select(EMERGENCY_NUMBER_COLUMNS).eq('organization_id', organizationId).eq('id', id).maybeSingle()

  return (data || null) as EmergencyNumber | null
}
