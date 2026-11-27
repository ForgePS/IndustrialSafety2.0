'use server'

import { revalidatePath } from 'next/cache'
import { createServiceRoleClient } from '@repo/supabase/server'

import { writeForgeAudit } from '@/lib/forgeAudit'
import { companyTimeZone, covers, craneRights, craneRpc, loadCraneSettings, loadQualification } from '@/lib/forgeCraneAccess'
import { notifyQualificationStatus } from '@/lib/forgeCraneNotify'
import type { QualificationAction } from '@/lib/forgeCraneRules'
import { isCraneType, isUuid, qualificationActions, qualificationProblems, todayIn } from '@/lib/forgeCraneRules'
import { tenantPermissionOrNull } from '@/lib/forgeLotoServer'

/**
 * Port slice 20: crew qualifications (qualify, renew) and status changes (suspend, reinstate, revoke). Every action
 * checks cranes.qualify, then the person's location against the grant, then calls the database workflow function,
 * which re-checks the rules and writes the history row. Its errors are plain language and shown as-is.
 */

type Result = { error?: string; message?: string; id?: string }

const db = () => createServiceRoleClient() as any

const KEYS = ['cranes.qualify', 'cranes.manage', 'cranes.approve', 'cranes.plan', 'cranes.inspect', 'cranes.view']

const NO_RIGHT = 'You do not have permission to qualify crane crews for this person.'

/** The signed-in user and their crane rights, if they hold any cranes permission. */
const signedIn = async () => {
  for (const key of KEYS) {
    const context = await tenantPermissionOrNull(key)

    if (!context) continue
    const organizationId = context.activeOrganization.id as string
    const userId = context.user.id as string

    return { organizationId, userId, rights: await craneRights(organizationId, userId, context.access) }
  }

  return null
}

type Who = NonNullable<Awaited<ReturnType<typeof signedIn>>>

const audit = (who: Who, action: string, id: string, afterValue: Record<string, unknown>, beforeValue: Record<string, unknown> | null = null, reason: string | null = null) =>
  writeForgeAudit({ actorUserId: who.userId, organizationId: who.organizationId, action: `crane_qualification.${action}`, entityType: 'forge_crane_qualification', entityId: id, beforeValue, afterValue, reason }).catch(
    () => {}
  )

const refresh = (id?: string, personnelId?: string) => {
  revalidatePath('/cranes', 'layout')
  if (id) revalidatePath(`/cranes/crew/${id}`)
  if (personnelId) revalidatePath(`/personnel/${personnelId}`)
  revalidatePath('/dashboard')
}

const text = (value: unknown, max: number) => (typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null)

const date = (value: unknown) => (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null)

export type QualifyInput = {
  personnelId?: string
  role?: string
  craneTypes?: string[]
  basis?: string
  certifyingBody?: string
  certificateNumber?: string
  issuedOn?: string
  expiresOn?: string
  evaluatedOn?: string
  evaluatorPersonnelId?: string
  evaluatorName?: string
  notes?: string
  restrictions?: string
}

const ROLE_WORDS: Record<string, string> = { operator: 'crane operator', rigger: 'rigger', signal_person: 'signal person' }

/** Qualify a person in a role, or renew their qualification (re-qualifies a suspended or revoked one). */
export const qualifyCrew = async (input: QualifyInput): Promise<Result> => {
  const who = await signedIn()

  if (!who || !who.rights.qualify) return { error: 'You do not have permission to qualify crane crews.' }

  const personnelId = String(input.personnelId || '')

  if (!isUuid(personnelId)) return { error: 'Choose the person.' }

  const supabase = db()

  const { data: person } = await supabase
    .from('forge_personnel')
    .select('id, first_name, last_name, location_id')
    .eq('organization_id', who.organizationId)
    .eq('id', personnelId)
    .is('archived_at', null)
    .maybeSingle()

  if (!person) return { error: 'That person is not in this company.' }
  if (!covers(who.rights.qualify, person.location_id)) return { error: NO_RIGHT }

  const role = String(input.role || '')
  const basis = String(input.basis || '')
  const evaluatorPersonnelId = isUuid(input.evaluatorPersonnelId) ? input.evaluatorPersonnelId : null
  let evaluatorName = text(input.evaluatorName, 200)

  if (evaluatorPersonnelId) {
    const { data: evaluator } = await supabase.from('forge_personnel').select('first_name, last_name').eq('organization_id', who.organizationId).eq('id', evaluatorPersonnelId).maybeSingle()

    if (!evaluator) return { error: 'The evaluator is not in this company.' }
    evaluatorName = `${evaluator.first_name} ${evaluator.last_name}`.trim()
  }

  const types = role === 'operator' ? [...new Set((Array.isArray(input.craneTypes) ? input.craneTypes : []).filter(value => typeof value === 'string'))] : []
  const certification = basis === 'certification'

  const values = {
    personnel_id: personnelId,
    role,
    crane_types: types,
    basis,
    certifying_body: certification ? text(input.certifyingBody, 200) : null,
    certificate_number: certification ? text(input.certificateNumber, 100) : null,
    issued_on: certification ? date(input.issuedOn) : null,
    expires_on: date(input.expiresOn),
    evaluated_on: date(input.evaluatedOn),
    evaluator_name: evaluatorName,
    evaluator_personnel_id: evaluatorPersonnelId
  }

  const [settings, timeZone] = await Promise.all([loadCraneSettings(who.organizationId), companyTimeZone(who.organizationId)])
  const problems = qualificationProblems(values, settings, todayIn(timeZone))

  if (problems.length) return { error: problems.join(' ') }
  if (!types.every(isCraneType)) return { error: 'Unknown crane type.' }

  const { data: before } = await supabase
    .from('forge_crane_qualifications')
    .select('id, status, crane_types, basis, expires_on')
    .eq('organization_id', who.organizationId)
    .eq('personnel_id', personnelId)
    .eq('role', role)
    .maybeSingle()

  const { data: id, error } = await craneRpc<string>('forge_crane_qualify', {
    p_organization_id: who.organizationId,
    p_actor_user_id: who.userId,
    p_personnel_id: personnelId,
    p_role: role,
    p_crane_types: role === 'operator' ? types : null,
    p_basis: basis,
    p_certifying_body: values.certifying_body,
    p_certificate_number: values.certificate_number,
    p_issued_on: values.issued_on,
    p_expires_on: values.expires_on,
    p_evaluated_on: values.evaluated_on,
    p_evaluator_name: values.evaluator_name,
    p_evaluator_personnel_id: evaluatorPersonnelId,
    p_notes: text(input.notes, 4000),
    p_restrictions: text(input.restrictions, 1000)
  })

  if (error || !id) return { error: error || 'Something went wrong.' }

  const { data: after } = await supabase.from('forge_crane_qualifications').select('status, crane_types, basis, expires_on').eq('id', id).maybeSingle()

  await audit(who, before ? 'renewed' : 'qualified', id, { personnel_id: personnelId, role, ...(after || {}) }, before || null)
  refresh(id, personnelId)

  const name = `${person.first_name} ${person.last_name}`.trim()

  return { id, message: before ? `${name}'s ${ROLE_WORDS[role]} qualification is renewed.` : `${name} is qualified as a ${ROLE_WORDS[role]}.` }
}

const ACTION_MESSAGES: Record<QualificationAction, string> = {
  suspend: 'Qualification suspended.',
  reinstate: 'Qualification reinstated.',
  revoke: 'Qualification revoked.'
}

/** Suspend, reinstate or revoke (a reason is needed to suspend or revoke). */
export const setQualificationStatus = async (qualificationId: string, action: string, reason?: string): Promise<Result> => {
  const who = await signedIn()

  if (!who || !who.rights.qualify) return { error: 'You do not have permission to change crane crew qualifications.' }

  const qualification = await loadQualification(who.organizationId, who.rights, qualificationId)

  if (!qualification) return { error: 'Qualification not found.' }
  if (!covers(who.rights.qualify, qualification.person.locationId)) return { error: NO_RIGHT }
  if (!(['suspend', 'reinstate', 'revoke'] as string[]).includes(action)) return { error: 'Unknown action.' }
  if (!qualificationActions(qualification).includes(action as QualificationAction)) return { error: "That can't be done to this qualification now. Reload the page." }

  const why = text(reason, 1000)

  if (action !== 'reinstate' && !why) return { error: 'Give a reason.' }

  const { error } = await craneRpc('forge_crane_set_qualification_status', {
    p_organization_id: who.organizationId,
    p_qualification_id: qualification.id,
    p_actor_user_id: who.userId,
    p_action: action,
    p_reason: why
  })

  if (error) return { error }

  await audit(who, action, qualification.id, { status: action }, { status: qualification.status }, why)
  await notifyQualificationStatus({ organizationId: who.organizationId, qualificationId: qualification.id, actorUserId: who.userId, action })
  refresh(qualification.id, qualification.personnel_id)

  return { message: ACTION_MESSAGES[action as QualificationAction] }
}
