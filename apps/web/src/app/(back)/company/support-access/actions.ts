'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'

import { SupportAccessError, supportRpc } from '@/lib/forgeSupportAccess'
import { SUPPORT_LIMITS, clampGrantHours } from '@/lib/forgeSupportAccessRules'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

/**
 * Company administrators (tenant.users.manage) decide whether Forge staff may look inside the company. The database
 * functions record who decided and keep every window to 7 days at most.
 */

const PATH = '/company/support-access'

const fail = (error: unknown, fallback: string) => ({ error: error instanceof SupportAccessError ? error.message : fallback })

const admin = async () => {
  const context = await requireTenantPermission('tenant.users.manage')

  // A support session never decides about support access (its access is read-only anyway).
  if (context.supportSession) throw new SupportAccessError('Not available in a support session.')

  return context
}

const decisionSchema = z.object({ grantId: z.string().uuid(), hours: z.coerce.number().optional() })

export const approveSupportAccess = async (input: z.infer<typeof decisionSchema>) => {
  try {
    const context = await admin()
    const parsed = decisionSchema.parse(input)

    await supportRpc('forge_support_access_approve', {
      p_org: context.activeOrganization.id,
      p_grant: parsed.grantId,
      p_admin: context.user.id,
      p_hours: clampGrantHours(parsed.hours)
    })
  } catch (error) {
    return fail(error, 'The request could not be approved.')
  }

  revalidatePath(PATH)

  return { message: 'Approved. Forge Support can now open a read-only session.' }
}

export const declineSupportAccess = async (input: { grantId: string }) => {
  try {
    const context = await admin()
    const { grantId } = decisionSchema.parse(input)

    await supportRpc('forge_support_access_decline', { p_org: context.activeOrganization.id, p_grant: grantId, p_admin: context.user.id })
  } catch (error) {
    return fail(error, 'The request could not be declined.')
  }

  revalidatePath(PATH)

  return { message: 'Request declined.' }
}

export const revokeSupportAccess = async (input: { grantId: string }) => {
  try {
    const context = await admin()
    const { grantId } = decisionSchema.parse(input)

    await supportRpc('forge_support_access_revoke', {
      p_org: context.activeOrganization.id,
      p_grant: grantId,
      p_actor: context.user.id,
      p_kind: 'admin'
    })
  } catch (error) {
    return fail(error, 'Access could not be revoked.')
  }

  revalidatePath(PATH)

  return { message: 'Support access revoked. Any open session has ended.' }
}

const openSchema = z.object({ hours: z.coerce.number(), reason: z.string().trim().max(SUPPORT_LIMITS.reason).optional() })

export const openSupportAccess = async (input: z.infer<typeof openSchema>) => {
  try {
    const context = await admin()
    const parsed = openSchema.parse(input)

    await supportRpc('forge_support_access_approve', {
      p_org: context.activeOrganization.id,
      p_grant: null,
      p_admin: context.user.id,
      p_hours: clampGrantHours(parsed.hours),
      p_reason: parsed.reason || null
    })
  } catch (error) {
    return fail(error, 'Access could not be opened.')
  }

  revalidatePath(PATH)

  return { message: 'Forge Support can now open a read-only session.' }
}
