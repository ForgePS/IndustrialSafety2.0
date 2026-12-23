'use server'

import { redirect } from 'next/navigation'
import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { createServiceRoleClient } from '@repo/supabase/server'

import { writeForgeAudit } from '@/lib/forgeAudit'
import { companyWideGrant } from '@/lib/forgeImportAccess'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

const textOrNull = (label: string, max: number) =>
  z
    .string()
    .trim()
    .max(max, `${label} can be up to ${max} characters.`)
    .transform(value => value || null)

// The same lengths as a Locations import.
const locationSchema = z.object({
  id: z.string().uuid().optional(),
  name: z.string().trim().min(1, 'Location name is required.').max(150, 'Location name can be up to 150 characters.'),
  code: textOrNull('Code', 32),
  division_id: z.union([z.literal('').transform(() => null), z.string().uuid('Invalid division.')]),
  address_line_1: textOrNull('Address', 300),
  address_line_2: textOrNull('Address line 2', 300),
  city: textOrNull('City', 100),
  state_region: textOrNull('State or region', 100),
  postal_code: textOrNull('Postal code', 20),
  country_code: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{2}$/, 'Country should be a two-letter code, for example US.')
})

export type LocationInput = z.input<typeof locationSchema>

/** Locations belong to the whole company, so the permission has to be company-wide, as for a Locations import. */
const locationManager = async () => {
  const context = await requireTenantPermission('tenant.settings.manage')

  if (!companyWideGrant(context.access, 'tenant.settings.manage')) redirect('/dashboard')

  return context
}

const refresh = () => {
  revalidatePath('/company/locations')
  revalidatePath('/personnel/structure')
  revalidatePath('/personnel')
}

/** Location names and codes are unique in the company, inactive ones included (compared without regard to case). */
const locationProblem = async (supabase: any, organizationId: string, values: { name: string; code: string | null }, id?: string) => {
  const { data, error } = await supabase.from('locations').select('id, name, code, is_active').eq('organization_id', organizationId)

  if (error) return 'Unable to check the existing locations.'
  const same = (a: string | null, b: string | null) => Boolean(a && b) && a!.trim().toLowerCase() === b!.trim().toLowerCase()
  const others = ((data || []) as { id: string; name: string; code: string | null; is_active: boolean }[]).filter(item => item.id !== id)
  const named = others.find(item => same(item.name, values.name))

  if (named) return named.is_active ? 'A location with this name already exists.' : 'An inactive location already has this name. Reactivate it instead.'

  return others.some(item => same(item.code, values.code)) ? 'Another location already uses this code.' : null
}

const locationError = (error: { code?: string; message?: string } | null) =>
  error?.code === '23505' ? 'Another location already uses this name or code.' : error?.message || 'Unable to save the location.'

export const saveLocation = async (input: LocationInput): Promise<{ error?: string; message?: string }> => {
  const context = await locationManager()
  const organizationId = context.activeOrganization!.id
  const parsed = locationSchema.safeParse(input)

  if (!parsed.success) return { error: parsed.error.issues[0]?.message || 'Check the location fields.' }

  const { id, ...values } = parsed.data
  const supabase = createServiceRoleClient() as any

  let before: any = null

  if (id) {
    const { data } = await supabase.from('locations').select('*').eq('id', id).eq('organization_id', organizationId).maybeSingle()

    if (!data) return { error: 'Location not found.' }
    before = data
  }

  if (values.division_id && values.division_id !== before?.division_id) {
    const { data } = await supabase.from('divisions').select('id').eq('id', values.division_id).eq('organization_id', organizationId).eq('is_active', true).maybeSingle()

    if (!data) return { error: 'The division is not an active division of this company.' }
  }

  const problem = await locationProblem(supabase, organizationId, values, id)

  if (problem) return { error: problem }

  const query = id
    ? supabase.from('locations').update({ ...values, updated_at: new Date().toISOString() }).eq('id', id).eq('organization_id', organizationId)
    : supabase.from('locations').insert({ ...values, organization_id: organizationId })

  const { data: after, error } = await query.select('*').single()

  if (error || !after) return { error: locationError(error) }

  await writeForgeAudit({
    actorUserId: context.user!.id,
    organizationId,
    action: id ? 'location.updated' : 'location.created',
    entityType: 'location',
    entityId: after.id,
    beforeValue: before,
    afterValue: after
  })

  refresh()

  return { message: id ? 'Location updated.' : 'Location added.' }
}

export const setLocationActive = async ({ id, active }: { id: string; active: boolean }): Promise<{ error?: string; message?: string }> => {
  const context = await locationManager()

  if (!z.string().uuid().safeParse(id).success || typeof active !== 'boolean') return { error: 'Location not found.' }

  const organizationId = context.activeOrganization!.id
  const supabase = createServiceRoleClient() as any

  const { data: after, error } = await supabase
    .from('locations')
    .update({ is_active: active, updated_at: new Date().toISOString() })
    .eq('id', id)
    .eq('organization_id', organizationId)
    .select('id')
    .maybeSingle()

  if (error) return { error: locationError(error) }
  if (!after) return { error: 'Location not found.' }

  await writeForgeAudit({
    actorUserId: context.user!.id,
    organizationId,
    action: active ? 'location.reactivated' : 'location.deactivated',
    entityType: 'location',
    entityId: id,
    afterValue: { is_active: active }
  })

  refresh()

  return { message: active ? 'Location reactivated.' : 'Location deactivated. Records that use it keep it.' }
}
