'use server'

import { revalidatePath } from 'next/cache'

import { setAutoSignature } from '@/lib/forgeFormAutoSign'
import { getEffectiveTenantAccess } from '@/lib/forgeEffectiveAccess'
import { getTenantContext } from '@/lib/forgeTenantContext'

/**
 * Turns a form's automatic EHS Director signature on (for the caller's own saved signature) or off. Needs forms.manage,
 * as the page does; turning it on also needs forms.sign_director company-wide and a saved signature (setAutoSignature).
 */
export const setAutoSignatureAction = async (templateId: string, on: boolean, includeSupervisor: boolean): Promise<{ ok: true } | { ok: false; error: string }> => {
  const context = await getTenantContext()

  if (!context.user || !context.activeOrganization) return { ok: false, error: 'Sign in to a company first.' }
  if (context.supportSession) return { ok: false, error: 'Forge Support sessions are read-only.' }

  const organizationId = context.activeOrganization.id
  const access = await getEffectiveTenantAccess({ organizationId, userId: context.user.id })

  if (!access.effective.some(item => item.permissionKey === 'forms.manage' && item.allowed)) return { ok: false, error: 'You need permission to manage forms.' }
  if (!/^[0-9a-f-]{36}$/i.test(String(templateId))) return { ok: false, error: 'Form not found.' }

  const result = await setAutoSignature({ organizationId, actorUserId: context.user.id, templateId, on: Boolean(on), includeSupervisor: Boolean(includeSupervisor) })

  if (result.ok) revalidatePath(`/forms/templates/${templateId}`)

  return result
}
