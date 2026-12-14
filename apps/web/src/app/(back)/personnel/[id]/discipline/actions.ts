'use server'

import { revalidatePath } from 'next/cache'
import { createServiceRoleClient } from '@repo/supabase/server'

import { writeForgeAudit } from '@/lib/forgeAudit'
import { disciplineAccess, loadDisciplinaryAction, loadDisciplinePerson } from '@/lib/forgeDiscipline'
import { readDisciplineInput } from '@/lib/forgeDisciplineRules'
import { getEffectiveTenantAccess } from '@/lib/forgeEffectiveAccess'
import { getTenantContext } from '@/lib/forgeTenantContext'

/** Port slice 29: record, edit and rescind disciplinary actions (Manage Disciplinary Actions, within the person's scope). */

export type DisciplineResult = { ok: true; id: string } | { ok: false; error: string }

const isUuid = (value: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)

/** The signed-in person, when they may manage this person's disciplinary actions. */
const manager = async (personnelId: string) => {
  const context = await getTenantContext()

  if (!context.user || !context.activeOrganization || !isUuid(personnelId)) return null
  const organizationId = context.activeOrganization.id as string
  const userId = context.user.id as string

  const [access, person] = await Promise.all([
    getEffectiveTenantAccess({ organizationId, userId }),
    loadDisciplinePerson(organizationId, personnelId)
  ])

  if (!person || person.archived_at) return null
  const { canManage } = await disciplineAccess({ organizationId, userId, access, person })

  return canManage ? { organizationId, userId, person } : null
}

const DENIED = { ok: false as const, error: "You can't manage disciplinary actions for this person." }

const refresh = (personnelId: string, id?: string) => {
  revalidatePath('/personnel/' + personnelId)
  if (id) revalidatePath(`/personnel/${personnelId}/discipline/${id}`)
}

export const recordDisciplinaryAction = async (
  personnelId: string,
  values: Record<string, unknown>
): Promise<DisciplineResult> => {
  const who = await manager(personnelId)

  if (!who) return DENIED
  const input = readDisciplineInput(values)

  if (!input.ok) return input

  const { data, error } = await (createServiceRoleClient() as any)
    .from('forge_personnel_disciplinary_actions')
    .insert({ organization_id: who.organizationId, personnel_id: personnelId, ...input.value, created_by: who.userId })
    .select('*')
    .single()

  if (error) return { ok: false, error: 'The action could not be recorded.' }
  await writeForgeAudit({
    actorUserId: who.userId,
    organizationId: who.organizationId,
    action: 'personnel.discipline.create',
    entityType: 'disciplinary_action',
    entityId: data.id,
    afterValue: data
  })
  refresh(personnelId)

  return { ok: true, id: data.id }
}

export const updateDisciplinaryAction = async (
  personnelId: string,
  id: string,
  values: Record<string, unknown>
): Promise<DisciplineResult> => {
  const who = await manager(personnelId)

  if (!who || !isUuid(id)) return DENIED
  const existing = await loadDisciplinaryAction(who.organizationId, personnelId, id)

  if (!existing) return { ok: false, error: 'That action was not found.' }
  if (existing.status !== 'active') return { ok: false, error: "A rescinded action can't be edited." }
  const input = readDisciplineInput(values)

  if (!input.ok) return input

  const { data, error } = await (createServiceRoleClient() as any)
    .from('forge_personnel_disciplinary_actions')
    .update(input.value)
    .eq('id', id)
    .eq('organization_id', who.organizationId)
    .eq('status', 'active')
    .select('*')
    .maybeSingle()

  if (error || !data) return { ok: false, error: 'The action could not be saved.' }
  await writeForgeAudit({
    actorUserId: who.userId,
    organizationId: who.organizationId,
    action: 'personnel.discipline.update',
    entityType: 'disciplinary_action',
    entityId: id,
    beforeValue: existing,
    afterValue: data
  })
  refresh(personnelId, id)

  return { ok: true, id }
}

export const rescindDisciplinaryAction = async (
  personnelId: string,
  id: string,
  reason: string
): Promise<DisciplineResult> => {
  const who = await manager(personnelId)

  if (!who || !isUuid(id)) return DENIED
  const why = String(reason ?? '').trim()

  if (!why) return { ok: false, error: 'Enter the reason for rescinding.' }
  if (why.length > 4000) return { ok: false, error: 'Keep the reason under 4,000 characters.' }
  const existing = await loadDisciplinaryAction(who.organizationId, personnelId, id)

  if (!existing) return { ok: false, error: 'That action was not found.' }
  if (existing.status === 'rescinded') return { ok: true, id }

  const { data, error } = await (createServiceRoleClient() as any)
    .from('forge_personnel_disciplinary_actions')
    .update({
      status: 'rescinded',
      rescinded_at: new Date().toISOString(),
      rescinded_reason: why,
      rescinded_by: who.userId
    })
    .eq('id', id)
    .eq('organization_id', who.organizationId)
    .eq('status', 'active')
    .select('*')
    .maybeSingle()

  if (error) return { ok: false, error: 'The action could not be rescinded.' }
  if (!data) return { ok: true, id }
  await writeForgeAudit({
    actorUserId: who.userId,
    organizationId: who.organizationId,
    action: 'personnel.discipline.rescind',
    entityType: 'disciplinary_action',
    entityId: id,
    beforeValue: existing,
    afterValue: data,
    reason: why
  })
  refresh(personnelId, id)

  return { ok: true, id }
}
