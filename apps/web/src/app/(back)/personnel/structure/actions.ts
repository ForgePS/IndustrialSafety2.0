'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { createServiceRoleClient } from '@repo/supabase/server'

import { writeForgeAudit } from '@/lib/forgeAudit'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

const uuidOrNull = z
  .string()
  .transform(value => value.trim() || null)
  .refine(value => value === null || z.string().uuid().safeParse(value).success, 'Invalid selection.')

const textOrNull = (max: number) =>
  z
    .string()
    .max(max)
    .transform(value => value.trim() || null)

const departmentSchema = z.object({
  id: z.string().uuid().optional(),
  name: z.string().trim().min(1, 'Department name is required.').max(200),
  code: textOrNull(40),
  description: textOrNull(1000),
  location_id: uuidOrNull,
  division_id: uuidOrNull,
  contact_personnel_id: uuidOrNull
})

const divisionSchema = z.object({
  id: z.string().uuid().optional(),
  name: z.string().trim().min(1, 'Division name is required.').max(200),
  code: textOrNull(40)
})

const positionSchema = z.object({
  id: z.string().uuid().optional(),
  name: z.string().trim().min(1, 'Position name is required.').max(200),
  code: textOrNull(40),
  description: textOrNull(1000),
  department_id: uuidOrNull
})

export type DepartmentInput = z.input<typeof departmentSchema>
export type DivisionInput = z.input<typeof divisionSchema>
export type PositionInput = z.input<typeof positionSchema>

const duplicateMessage = (kind: 'Department' | 'Position', error: { code?: string; message?: string }) => {
  if (error.code === '23505') {
    return /code/.test(error.message || '')
      ? `Another active ${kind.toLowerCase()} already uses this code.`
      : `An active ${kind.toLowerCase()} with this name already exists here.`
  }

  
return error.message || `Unable to save ${kind.toLowerCase()}.`
}

const refresh = () => {
  revalidatePath('/personnel/structure')
  revalidatePath('/personnel')
}

/** Division names and codes are unique in the company, inactive ones included (compared without regard to case). */
const divisionProblem = async (supabase: any, organizationId: string, values: { name: string; code: string | null }, id?: string) => {
  const { data, error } = await supabase.from('divisions').select('id, name, code, is_active').eq('organization_id', organizationId)

  if (error) return 'Unable to check the existing divisions.'
  const same = (a: string | null, b: string | null) => Boolean(a && b) && a!.trim().toLowerCase() === b!.trim().toLowerCase()
  const others = ((data || []) as { id: string; name: string; code: string | null; is_active: boolean }[]).filter(item => item.id !== id)
  const named = others.find(item => same(item.name, values.name))

  if (named) return named.is_active ? 'A division with this name already exists.' : 'An inactive division already has this name. Reactivate it instead.'

  return others.some(item => same(item.code, values.code)) ? 'Another division already uses this code.' : null
}

const divisionError = (error: { code?: string; message?: string } | null) =>
  error?.code === '23505' ? 'Another division already uses this name or code.' : error?.message || 'Unable to save division.'

export const saveDivision = async (input: DivisionInput) => {
  const context = await requireTenantPermission('personnel.configure')
  const organizationId = context.activeOrganization.id
  const parsed = divisionSchema.safeParse(input)

  if (!parsed.success) return { error: parsed.error.issues[0]?.message || 'Check the division fields.' }

  const { id, ...values } = parsed.data
  const supabase = createServiceRoleClient() as any

  let before: any = null

  if (id) {
    const { data } = await supabase.from('divisions').select('*').eq('id', id).eq('organization_id', organizationId).maybeSingle()

    if (!data) return { error: 'Division not found.' }
    before = data
  }

  const problem = await divisionProblem(supabase, organizationId, values, id)

  if (problem) return { error: problem }

  const query = id
    ? supabase.from('divisions').update({ ...values, updated_at: new Date().toISOString() }).eq('id', id).eq('organization_id', organizationId)
    : supabase.from('divisions').insert({ ...values, organization_id: organizationId })

  const { data: after, error } = await query.select('*').single()

  if (error || !after) return { error: divisionError(error) }

  await writeForgeAudit({
    actorUserId: context.user.id,
    organizationId,
    action: id ? 'personnel.division_updated' : 'personnel.division_created',
    entityType: 'division',
    entityId: after.id,
    beforeValue: before,
    afterValue: after
  })

  refresh()

  return { id: after.id, message: id ? 'Division updated.' : 'Division created.' }
}

export const setDivisionActive = async ({ id, active }: { id: string; active: boolean }) => {
  const context = await requireTenantPermission('personnel.configure')
  const organizationId = context.activeOrganization.id
  const supabase = createServiceRoleClient() as any

  const { data: after, error } = await supabase
    .from('divisions')
    .update({ is_active: active, updated_at: new Date().toISOString() })
    .eq('id', id)
    .eq('organization_id', organizationId)
    .select('*')
    .maybeSingle()

  if (error) return { error: divisionError(error) }
  if (!after) return { error: 'Division not found.' }

  await writeForgeAudit({
    actorUserId: context.user.id,
    organizationId,
    action: active ? 'personnel.division_reactivated' : 'personnel.division_deactivated',
    entityType: 'division',
    entityId: id,
    afterValue: { is_active: active }
  })

  refresh()

  return { message: active ? 'Division reactivated.' : 'Division deactivated. Existing assignments are kept.' }
}

export const saveDepartment = async (input: DepartmentInput) => {
  const context = await requireTenantPermission('personnel.configure')
  const organizationId = context.activeOrganization.id
  const parsed = departmentSchema.safeParse(input)

  if (!parsed.success) return { error: parsed.error.issues[0]?.message || 'Check the department fields.' }

  const { id, ...values } = parsed.data
  const supabase = createServiceRoleClient() as any

  let before: any = null

  if (id) {
    const { data } = await supabase.from('forge_departments').select('*').eq('id', id).eq('organization_id', organizationId).maybeSingle()

    if (!data) return { error: 'Department not found.' }
    before = data
  }

  const query = id
    ? supabase.from('forge_departments').update({ ...values, updated_by: context.user.id }).eq('id', id).eq('organization_id', organizationId)
    : supabase.from('forge_departments').insert({ ...values, organization_id: organizationId, created_by: context.user.id, updated_by: context.user.id })

  const { data: after, error } = await query.select('*').single()

  if (error || !after) return { error: duplicateMessage('Department', error || {}) }

  await writeForgeAudit({
    actorUserId: context.user.id,
    organizationId,
    action: id ? 'personnel.department_updated' : 'personnel.department_created',
    entityType: 'department',
    entityId: after.id,
    beforeValue: before,
    afterValue: after
  })

  refresh()
  
return { id: after.id, message: id ? 'Department updated.' : 'Department created.' }
}

export const setDepartmentActive = async ({ id, active }: { id: string; active: boolean }) => {
  const context = await requireTenantPermission('personnel.configure')
  const organizationId = context.activeOrganization.id
  const supabase = createServiceRoleClient() as any

  const { data: after, error } = await supabase
    .from('forge_departments')
    .update({ is_active: active, updated_by: context.user.id })
    .eq('id', id)
    .eq('organization_id', organizationId)
    .select('*')
    .maybeSingle()

  if (error) return { error: duplicateMessage('Department', error) }
  if (!after) return { error: 'Department not found.' }

  await writeForgeAudit({
    actorUserId: context.user.id,
    organizationId,
    action: active ? 'personnel.department_reactivated' : 'personnel.department_deactivated',
    entityType: 'department',
    entityId: id,
    afterValue: { is_active: active }
  })

  refresh()
  
return { message: active ? 'Department reactivated.' : 'Department deactivated. Existing assignments are kept.' }
}

export const savePosition = async (input: PositionInput) => {
  const context = await requireTenantPermission('personnel.configure')
  const organizationId = context.activeOrganization.id
  const parsed = positionSchema.safeParse(input)

  if (!parsed.success) return { error: parsed.error.issues[0]?.message || 'Check the position fields.' }

  const { id, ...values } = parsed.data
  const supabase = createServiceRoleClient() as any

  let before: any = null

  if (id) {
    const { data } = await supabase.from('forge_positions').select('*').eq('id', id).eq('organization_id', organizationId).maybeSingle()

    if (!data) return { error: 'Position not found.' }
    before = data
  }

  const query = id
    ? supabase.from('forge_positions').update({ ...values, updated_by: context.user.id }).eq('id', id).eq('organization_id', organizationId)
    : supabase.from('forge_positions').insert({ ...values, organization_id: organizationId, created_by: context.user.id, updated_by: context.user.id })

  const { data: after, error } = await query.select('*').single()

  if (error || !after) return { error: duplicateMessage('Position', error || {}) }

  await writeForgeAudit({
    actorUserId: context.user.id,
    organizationId,
    action: id ? 'personnel.position_updated' : 'personnel.position_created',
    entityType: 'position',
    entityId: after.id,
    beforeValue: before,
    afterValue: after
  })

  refresh()
  
return { id: after.id, message: id ? 'Position updated.' : 'Position created.' }
}

export const setPositionActive = async ({ id, active }: { id: string; active: boolean }) => {
  const context = await requireTenantPermission('personnel.configure')
  const organizationId = context.activeOrganization.id
  const supabase = createServiceRoleClient() as any

  const { data: after, error } = await supabase
    .from('forge_positions')
    .update({ is_active: active, updated_by: context.user.id })
    .eq('id', id)
    .eq('organization_id', organizationId)
    .select('*')
    .maybeSingle()

  if (error) return { error: duplicateMessage('Position', error) }
  if (!after) return { error: 'Position not found.' }

  await writeForgeAudit({
    actorUserId: context.user.id,
    organizationId,
    action: active ? 'personnel.position_reactivated' : 'personnel.position_deactivated',
    entityType: 'position',
    entityId: id,
    afterValue: { is_active: active }
  })

  refresh()
  
return { message: active ? 'Position reactivated.' : 'Position deactivated. Existing assignments are kept.' }
}
