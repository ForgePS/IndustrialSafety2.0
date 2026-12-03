'use server'

import { revalidatePath } from 'next/cache'

import { isUuid } from '@/lib/forgeEmergencyRules'
import { msgSession } from '@/lib/forgeMessagingAccess'
import { cleanGroup, cleanTemplate } from '@/lib/forgeMessagingRules'
import { msgAudit, msgRpc } from '@/lib/forgeMessagingServer'

/** Port slice 26: saved groups, templates and settings. All need messaging.manage for the whole company. */

type Result = { error?: string; message?: string; id?: string }

const NO_RIGHT = "You don't have permission to manage messaging."

const managerSession = async () => {
  const who = await msgSession()

  return who?.rights.manage ? who : null
}

const asObject = (raw: unknown) => (raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {})

export const saveGroup = async (id: string | null, raw: Record<string, unknown>): Promise<Result> => {
  const who = await managerSession()

  if (!who) return { error: NO_RIGHT }
  if (id !== null && !isUuid(id)) return { error: 'Group not found.' }
  const group = cleanGroup(asObject(raw))

  if ('error' in group) return { error: group.error }

  // The database checks that everything in the group belongs to the company.
  const result = await msgRpc<string>('forge_msg_group_save', {
    p_organization_id: who.organizationId,
    p_actor_user_id: who.userId,
    p_group_id: id,
    p_data: {
      name: group.name,
      description: group.description,
      location_ids: group.locationIds,
      department_ids: group.departmentIds,
      personnel_ids: group.personnelIds
    }
  })

  if (!result.data) return { error: result.error || 'Unable to save the group.' }

  await msgAudit(who, id ? 'group.updated' : 'group.created', 'forge_msg_group', result.data, {
    locations: group.locationIds.length,
    departments: group.departmentIds.length,
    people: group.personnelIds.length
  })

  revalidatePath('/messaging/groups')

  return { id: result.data, message: 'Group saved.' }
}

export const archiveGroup = async (id: string): Promise<Result> => {
  const who = await managerSession()

  if (!who) return { error: NO_RIGHT }
  if (!isUuid(id)) return { error: 'Group not found.' }
  const result = await msgRpc<string>('forge_msg_group_save', { p_organization_id: who.organizationId, p_actor_user_id: who.userId, p_group_id: id, p_data: { archive: true } })

  if (result.error) return { error: result.error }
  await msgAudit(who, 'group.archived', 'forge_msg_group', id)
  revalidatePath('/messaging/groups')

  return { message: 'Group archived.' }
}

export const saveTemplate = async (id: string | null, raw: Record<string, unknown>): Promise<Result> => {
  const who = await managerSession()

  if (!who) return { error: NO_RIGHT }
  if (id !== null && !isUuid(id)) return { error: 'Template not found.' }
  const template = cleanTemplate(asObject(raw))

  if ('error' in template) return { error: template.error }

  const result = await msgRpc<string>('forge_msg_template_save', {
    p_organization_id: who.organizationId,
    p_actor_user_id: who.userId,
    p_template_id: id,
    p_data: { name: template.name, title: template.title, body: template.body, require_ack: template.requireAck }
  })

  if (!result.data) return { error: result.error || 'Unable to save the template.' }
  await msgAudit(who, id ? 'template.updated' : 'template.created', 'forge_msg_template', result.data, { require_ack: template.requireAck })
  revalidatePath('/messaging/templates')

  return { id: result.data, message: 'Template saved.' }
}

export const archiveTemplate = async (id: string): Promise<Result> => {
  const who = await managerSession()

  if (!who) return { error: NO_RIGHT }
  if (!isUuid(id)) return { error: 'Template not found.' }
  const result = await msgRpc<string>('forge_msg_template_save', { p_organization_id: who.organizationId, p_actor_user_id: who.userId, p_template_id: id, p_data: { archive: true } })

  if (result.error) return { error: result.error }
  await msgAudit(who, 'template.archived', 'forge_msg_template', id)
  revalidatePath('/messaging/templates')

  return { message: 'Template archived.' }
}

export const saveSettings = async (raw: { smsEnabled?: unknown; allowAttachments?: unknown; reminderHours?: unknown }): Promise<Result> => {
  const who = await managerSession()

  if (!who) return { error: NO_RIGHT }
  const hours = Number(raw?.reminderHours)

  if (typeof raw?.smsEnabled !== 'boolean' || typeof raw.allowAttachments !== 'boolean') return { error: 'Reload the page and try again.' }
  if (!Number.isInteger(hours) || hours < 1 || hours > 168) return { error: 'Enter 1 to 168 hours.' }
  const facts = { sms_enabled: raw.smsEnabled, allow_attachments: raw.allowAttachments, ack_reminder_hours: hours }
  const result = await msgRpc('forge_msg_save_settings', { p_organization_id: who.organizationId, p_actor_user_id: who.userId, p_data: facts })

  if (result.error) return { error: result.error }
  await msgAudit(who, 'settings.updated', 'forge_msg_settings', who.organizationId, facts)
  revalidatePath('/messaging/settings')

  return { message: 'Settings saved.' }
}
