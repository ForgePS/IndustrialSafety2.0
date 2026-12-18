'use server'

import { revalidatePath } from 'next/cache'
import { createServiceRoleClient } from '@repo/supabase/server'

import { fieldSession } from '@/lib/forgeField'
import { loadFieldEquipment } from '@/lib/forgeFieldPlaces'
import { fieldEquipmentPath, serviceChangeFor, validateServiceChange } from '@/lib/forgeFieldRules'

/**
 * Field slice F2: take equipment out of service or return it to service from its Field page. The same rule as a
 * signed-in member on the scan menu (qr_management.service_status or assets_equipment.edit, within their asset scope),
 * and the same database function, so the status and its history change together. History source: 'field_app'.
 */
export const setFieldEquipmentService = async ({ assetId, to, reason, notes }: { assetId: string; to: string; reason?: string | null; notes?: string | null }) => {
  const session = await fieldSession()

  if (!session?.allowed) return { ok: false as const, error: 'You must be signed in to the Field app.' }

  const invalid = validateServiceChange(to, reason)

  if (invalid) return { ok: false as const, error: invalid }

  const equipment = await loadFieldEquipment(session, assetId)

  if (!equipment) return { ok: false as const, error: 'Equipment not found.' }
  if (!equipment.canChangeService) return { ok: false as const, error: 'You are not allowed to change this equipment’s service status.' }
  if (serviceChangeFor(equipment.asset.status) !== to) return { ok: false as const, error: 'The equipment’s status has changed. Refresh and try again.' }

  const supabase = createServiceRoleClient() as any
  const user = session.user as any
  const actorName = user.user_metadata?.full_name || user.user_metadata?.name || user.email || null
  const cleanReason = String(reason || '').trim() || null
  const cleanNotes = String(notes || '').trim().slice(0, 2000) || null

  const { data: historyId, error } = await supabase.rpc('forge_set_asset_service_status', {
    p_organization_id: session.organizationId,
    p_asset_id: assetId,
    p_status: to,
    p_reason: cleanReason,
    p_notes: cleanNotes,
    p_source: 'field_app',
    p_qr_code_id: null,
    p_actor_user_id: session.userId,
    p_actor_personnel_id: null,
    p_actor_name: actorName,
    p_related_record_type: null,
    p_related_record_id: null
  })

  if (error) return { ok: false as const, error: error.message || 'Unable to change the service status.' }

  if (historyId) {
    const outOfService = to === 'out_of_service'

    await supabase.from('forge_asset_activity').insert({
      organization_id: session.organizationId,
      asset_id: assetId,
      activity_type: outOfService ? 'out_of_service' : 'returned_to_service',
      message: outOfService ? `${actorName || 'Someone'} marked this asset out of service in the Field app${cleanReason ? `: ${cleanReason}` : ''}.` : `${actorName || 'Someone'} returned this asset to service in the Field app.`,
      actor_user_id: session.userId,
      metadata: { source: 'field_app', reason: cleanReason, notes: cleanNotes, history_id: historyId }
    })
  }

  revalidatePath(fieldEquipmentPath(assetId))

  return { ok: true as const }
}
