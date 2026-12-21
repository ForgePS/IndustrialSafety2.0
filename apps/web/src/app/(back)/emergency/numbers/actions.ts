'use server'

import { revalidatePath } from 'next/cache'
import { createServiceRoleClient } from '@repo/supabase/server'

import { writeForgeAudit } from '@/lib/forgeAudit'
import { canEditAt } from '@/lib/forgeEmergency'
import { loadEmergencyNumber } from '@/lib/forgeEmergencyNumbers'
import { cleanEmergencyNumber, isFieldId } from '@/lib/forgeFieldOpsRules'
import { tenantPermissionOrNull } from '@/lib/forgeLotoServer'

/**
 * Field slice F6: keep the plant emergency numbers. Company-wide numbers need emergency_management.edit for the whole
 * company; a location's numbers need it at that location. Checked here, whatever the page showed.
 */

type Result = { error?: string; message?: string; id?: string }

const db = () => createServiceRoleClient() as any

const editor = async () => {
  const context = await tenantPermissionOrNull('emergency_management.edit')

  if (!context) return null

  return { userId: context.user.id as string, organizationId: context.activeOrganization.id as string, access: context.access }
}

const done = () => {
  revalidatePath('/emergency/numbers')
  revalidatePath('/field/emergency')
}

export const saveEmergencyNumber = async (id: string | null, raw: Record<string, unknown>): Promise<Result> => {
  const who = await editor()

  if (!who) return { error: "You don't have permission to change emergency numbers." }
  const input = cleanEmergencyNumber(raw || {})

  if ('error' in input) return { error: input.error }

  const before = id ? (isFieldId(id) ? await loadEmergencyNumber(who.organizationId, id) : null) : null

  if (id && !before) return { error: 'That number was not found.' }

  // Both where it was and where it goes must be within the person's scope.
  if (before && !(await canEditAt(who.organizationId, who.userId, who.access, before.location_id))) return { error: "You can't change numbers for that place." }

  if (!(await canEditAt(who.organizationId, who.userId, who.access, input.locationId))) {
    return { error: input.locationId ? "You can't change numbers for that location." : 'Company-wide numbers need company-wide emergency plan access.' }
  }

  const values = { location_id: input.locationId, label: input.label, phone: input.phone, is_primary: input.isPrimary, sort_order: input.sortOrder, updated_by: who.userId }

  // One main number per place: a new main number takes over from the old one.
  if (input.isPrimary) {
    let clear = db().from('forge_emergency_numbers').update({ is_primary: false, updated_by: who.userId }).eq('organization_id', who.organizationId).eq('is_primary', true)

    clear = input.locationId ? clear.eq('location_id', input.locationId) : clear.is('location_id', null)
    if (id) clear = clear.neq('id', id)
    const { error } = await clear

    if (error) return { error: 'Unable to save: ' + error.message }
  }

  const { data, error } = id
    ? await db().from('forge_emergency_numbers').update(values).eq('organization_id', who.organizationId).eq('id', id).select('id').single()
    : await db()
        .from('forge_emergency_numbers')
        .insert({ ...values, organization_id: who.organizationId, created_by: who.userId })
        .select('id')
        .single()

  if (error) return { error: error.message.includes('at most 20') ? 'A place can have at most 20 emergency numbers.' : 'Unable to save: ' + error.message }

  await writeForgeAudit({
    actorUserId: who.userId,
    organizationId: who.organizationId,
    action: id ? 'emergency_number.updated' : 'emergency_number.created',
    entityType: 'emergency_number',
    entityId: data.id,
    beforeValue: before as any,
    afterValue: values
  }).catch(() => {})
  done()

  return { message: 'Saved.', id: data.id }
}

export const deleteEmergencyNumber = async (id: string): Promise<Result> => {
  const who = await editor()

  if (!who) return { error: "You don't have permission to change emergency numbers." }
  const before = isFieldId(id) ? await loadEmergencyNumber(who.organizationId, id) : null

  if (!before) return { error: 'That number was not found.' }
  if (!(await canEditAt(who.organizationId, who.userId, who.access, before.location_id))) return { error: "You can't change numbers for that place." }

  const { error } = await db().from('forge_emergency_numbers').delete().eq('organization_id', who.organizationId).eq('id', id)

  if (error) return { error: 'Unable to remove: ' + error.message }

  await writeForgeAudit({
    actorUserId: who.userId,
    organizationId: who.organizationId,
    action: 'emergency_number.deleted',
    entityType: 'emergency_number',
    entityId: id,
    beforeValue: before as any,
    afterValue: null
  }).catch(() => {})
  done()

  return { message: 'Removed.' }
}
