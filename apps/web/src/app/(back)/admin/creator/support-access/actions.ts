'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'

import { requireForgePlatformRole } from '@/lib/forgeCreatorAuth'
import { SupportAccessError, supportRpc } from '@/lib/forgeSupportAccess'
import { SUPPORT_LIMITS, SUPPORT_STAFF_ROLES, clampGrantHours } from '@/lib/forgeSupportAccessRules'

const requestSchema = z.object({
  organizationId: z.string().uuid('Choose a company.'),
  reason: z.string().trim().min(1, 'Say why you need access (a help request number is fine).').max(SUPPORT_LIMITS.reason),
  hours: z.coerce.number(),
  ticketReference: z.string().trim().max(SUPPORT_LIMITS.ticket).optional(),

  // A help desk ticket of the same company: the request links to it and its steps are posted to it.
  ticketId: z.string().uuid().optional()
})

const fail = (error: unknown, fallback: string) => ({ error: error instanceof SupportAccessError ? error.message : fallback })

/** Staff ask a company for read-only access. Its administrators approve it under Company › Forge Support Access. */
export const requestSupportAccess = async (input: z.infer<typeof requestSchema>) => {
  const { user } = await requireForgePlatformRole([...SUPPORT_STAFF_ROLES])
  const parsed = requestSchema.safeParse(input)

  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? 'Check the request.' }

  try {
    await supportRpc('forge_support_access_request', {
      p_org: parsed.data.organizationId,
      p_staff: user!.id,
      p_reason: parsed.data.reason,
      p_hours: clampGrantHours(parsed.data.hours),
      p_ticket: parsed.data.ticketReference || null,
      p_ticket_id: parsed.data.ticketId || null
    })
  } catch (error) {
    return fail(error, 'The request could not be sent.')
  }

  revalidatePath('/admin/creator/support-access')
  if (parsed.data.ticketId) revalidatePath(`/help-desk/console/tickets/${parsed.data.ticketId}`)

  return { message: 'Request sent. The company\u2019s administrators approve it under Company \u203a Forge Support Access.' }
}

/** Forge owners and creators can end any company's support access (its open sessions end with it). */
export const revokeSupportAccessAsForge = async (input: { organizationId: string; grantId: string }) => {
  const { user } = await requireForgePlatformRole(['forge_owner', 'forge_creator'])
  const parsed = z.object({ organizationId: z.string().uuid(), grantId: z.string().uuid() }).safeParse(input)

  if (!parsed.success) return { error: 'Unknown access.' }

  try {
    await supportRpc('forge_support_access_revoke', {
      p_org: parsed.data.organizationId,
      p_grant: parsed.data.grantId,
      p_actor: user!.id,
      p_kind: 'creator'
    })
  } catch (error) {
    return fail(error, 'Access could not be revoked.')
  }

  revalidatePath('/admin/creator/support-access')

  return { message: 'Access revoked.' }
}
