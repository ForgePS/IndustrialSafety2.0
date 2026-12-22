'use server'

import { revalidatePath } from 'next/cache'

import { saveSignature } from '@/lib/forgeFormAutoSign'
import { getTenantContext } from '@/lib/forgeTenantContext'

/** Saves (or, with null, removes) the signed-in person's own saved signature in their active company. */
export const saveMySignatureAction = async (image: string | null): Promise<{ ok: true } | { ok: false; error: string }> => {
  const context = await getTenantContext()

  if (!context.user || !context.activeOrganization) return { ok: false, error: 'Sign in to a company first.' }
  if (context.supportSession) return { ok: false, error: 'Forge Support sessions are read-only.' }

  const result = await saveSignature({ organizationId: context.activeOrganization.id, userId: context.user.id, image: typeof image === 'string' ? image : null })

  if (result.ok) revalidatePath('/my-profile')

  return result
}
