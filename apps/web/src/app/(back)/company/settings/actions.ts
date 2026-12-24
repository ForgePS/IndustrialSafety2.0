'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { createServiceRoleClient } from '@repo/supabase/server'

import { requireTenantPermission } from '@/lib/forgeTenantAuth'

const overrideSchema = z.object({
  elementId: z.string().uuid(),
  label: z.string().trim().optional(),
  description: z.string().trim().optional(),
  hidden: z.boolean().nullable(),
  sortOrder: z.number().int().nullable()
})

// Every changed item on the page goes in one save.
const overridesSchema = z.array(overrideSchema).min(1).max(1000)

type TenantContext = Awaited<ReturnType<typeof requireTenantPermission>>

const saveOverride = async (context: TenantContext, supabase: any, input: z.infer<typeof overrideSchema>) => {
  const { data: element } = await supabase
    .from('forge_experience_elements')
    .select('*')
    .eq('id', input.elementId)
    .maybeSingle()

  if (!element) return { error: 'Experience element not found.' }
  if (element.tenant_edit_mode === 'none') return { error: 'Forge Creator has locked this element.' }

  const { data: before } = await supabase
    .from('forge_tenant_experience_overrides')
    .select('*')
    .eq('organization_id', context.activeOrganization.id)
    .eq('element_id', element.id)
    .maybeSingle()

  const payload = {
    organization_id: context.activeOrganization.id,
    element_id: element.id,
    label: element.can_rename ? input.label || null : before?.label || null,
    description:
      ['content', 'full'].includes(element.tenant_edit_mode)
        ? input.description || null
        : before?.description || null,
    hidden: element.can_hide ? input.hidden : before?.hidden ?? null,
    sort_order: element.can_reorder ? input.sortOrder : before?.sort_order ?? null,
    updated_by: context.user.id,
    updated_at: new Date().toISOString()
  }

  const { error } = await supabase.from('forge_tenant_experience_overrides').upsert(payload)

  if (error) return { error: error.message as string }

  await supabase.from('forge_creator_audit_log').insert({
    actor_user_id: context.user.id,
    organization_id: context.activeOrganization.id,
    action: 'tenant.experience_customized',
    entity_type: 'experience_element',
    entity_id: element.id,
    before_value: before,
    after_value: payload
  })

  return { error: null }
}

/** Saves each item on its own, with its own audit entry: one that is refused doesn't stop the rest. */
export const saveTenantExperienceOverrides = async (inputs: z.infer<typeof overridesSchema>) => {
  const context = await requireTenantPermission('tenant.settings.manage')
  const parsed = overridesSchema.safeParse(inputs)

  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? 'Invalid customization.' }

  const supabase = createServiceRoleClient() as any
  const saved: string[] = []
  const failed: { elementId: string; error: string }[] = []

  for (const input of parsed.data) {
    const { error } = await saveOverride(context, supabase, input)

    if (error) failed.push({ elementId: input.elementId, error })
    else saved.push(input.elementId)
  }

  if (saved.length) {
    revalidatePath('/company/settings')
    revalidatePath('/dashboard')
    revalidatePath('/', 'layout')
  }

  return { saved, failed }
}

export const resetTenantExperienceOverride = async (elementId: string) => {
  const context = await requireTenantPermission('tenant.settings.manage')
  const supabase = createServiceRoleClient() as any

  const { data: before } = await supabase
    .from('forge_tenant_experience_overrides')
    .select('*')
    .eq('organization_id', context.activeOrganization.id)
    .eq('element_id', elementId)
    .maybeSingle()

  const { error } = await supabase
    .from('forge_tenant_experience_overrides')
    .delete()
    .eq('organization_id', context.activeOrganization.id)
    .eq('element_id', elementId)

  if (error) return { error: error.message }

  await supabase.from('forge_creator_audit_log').insert({
    actor_user_id: context.user.id,
    organization_id: context.activeOrganization.id,
    action: 'tenant.experience_reset',
    entity_type: 'experience_element',
    entity_id: elementId,
    before_value: before,
    after_value: null
  })

  revalidatePath('/company/settings')
  revalidatePath('/dashboard')
  revalidatePath('/', 'layout')

  return { message: 'Reset to Forge default.' }
}
