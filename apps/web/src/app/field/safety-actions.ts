'use server'

import { revalidatePath } from 'next/cache'
import { createServiceRoleClient } from '@repo/supabase/server'

import { writeForgeAudit } from '@/lib/forgeAudit'
import { fieldSession, type FieldSession } from '@/lib/forgeField'
import { fieldGrant, loadFieldJsaRun, loadFieldLotoProcedure, loadFieldPermit } from '@/lib/forgeFieldSafety'
import { fieldJsaRunActions, fieldPermitActions, plainDbError, signatureImageOk } from '@/lib/forgeFieldSafetyRules'
import { performJsaExecutionTransition } from '@/lib/forgeJsaWorkflowSync'
import { notifyPermitSuspended } from '@/lib/forgePermitNotify'

/**
 * Field slice F4: the Field app's own writes for LOTO, JSAs and permits. Everything else the Field screens do
 * (lockouts, gas tests, entry log, approve / issue / close) calls the desktop modules' server actions unchanged.
 *
 * Each action loads the record through the same loader as its Field page, so it is refused for anyone the page would
 * refuse, then calls the database function, which re-checks the state and the signer.
 */

type Result = { ok?: true; error?: string; message?: string }

const db = () => createServiceRoleClient() as any

const NO_SIGNATURE = 'Sign in the box first.'

const session = async (): Promise<FieldSession | { error: string }> => {
  const current = await fieldSession()

  if (!current) return { error: 'Sign in again to continue.' }
  if (!current.allowed) return { error: 'You do not have access to the Field app.' }

  return current
}

const clean = (value: unknown, max = 2000) => (typeof value === 'string' ? value.trim().slice(0, max) : '')

// ---------------------------------------------------------------------------------------------------------------------
// LOTO
// ---------------------------------------------------------------------------------------------------------------------

/** Read and sign an approved LOTO procedure. One signature per person per revision. */
export const signLotoProcedure = async (procedureId: string, signature: string): Promise<Result> => {
  const current = await session()

  if ('error' in current) return current
  if (!signatureImageOk(signature)) return { error: NO_SIGNATURE }

  const grant = fieldGrant(current, 'loto.view')

  if (!grant || !current.view.moduleRoutes.has('/loto')) return { error: 'You do not have permission to do that.' }

  const loaded = await loadFieldLotoProcedure(current, grant, procedureId)

  if (!loaded) return { error: 'Procedure not found.' }

  const { data, error } = await db().rpc('forge_field_acknowledge_loto', {
    p_organization_id: current.organizationId,
    p_procedure_id: loaded.procedure.id,
    p_actor_user_id: current.userId,
    p_signature: signature
  })

  if (error) return { error: plainDbError(error) }

  await writeForgeAudit({
    actorUserId: current.userId,
    organizationId: current.organizationId,
    action: 'loto.procedure_signed',
    entityType: 'loto_procedure',
    entityId: loaded.procedure.id,
    afterValue: { acknowledgement_id: data, procedure_number: loaded.procedure.procedure_number, revision: loaded.procedure.revision_number, source: 'field' }
  })

  revalidatePath('/field/loto/' + loaded.procedure.id)

  return { ok: true, message: 'Signed. Your acknowledgment of this procedure is recorded.' }
}

// ---------------------------------------------------------------------------------------------------------------------
// JSAs
// ---------------------------------------------------------------------------------------------------------------------

const loadRun = async (executionId: string) => {
  const current = await session()

  if ('error' in current) return current
  if (!current.view.moduleRoutes.has('/jsas')) return { error: 'You do not have permission to do that.' }

  const loaded = await loadFieldJsaRun(current, executionId)

  if (!loaded) return { error: 'JSA run not found.' }

  return { current, loaded }
}

/** Sign the JSA as a crew member: the crew acknowledgment, with a drawn signature (jsa_jha.acknowledge). */
export const signJsaRun = async (executionId: string, signature: string): Promise<Result> => {
  if (!signatureImageOk(signature)) return { error: NO_SIGNATURE }

  const result = await loadRun(executionId)

  if ('error' in result) return result

  const { current, loaded } = result

  if (!fieldGrant(current, 'jsa_jha.acknowledge')) return { error: 'You do not have permission to sign JSAs.' }

  if (!fieldJsaRunActions({ status: loaded.run.status, participant: loaded.participant, canExecute: loaded.canExecute }).sign) {
    return { error: loaded.participant ? 'This JSA can no longer be signed.' : 'You are not on the crew for this JSA.' }
  }

  const { data, error } = await db().rpc('forge_field_acknowledge_jsa', {
    p_organization_id: current.organizationId,
    p_execution_id: loaded.run.id,
    p_actor_user_id: current.userId,
    p_signature: signature
  })

  if (error) return { error: plainDbError(error) }

  await writeForgeAudit({
    actorUserId: current.userId,
    organizationId: current.organizationId,
    action: 'jsa.crew_signed',
    entityType: 'jsa_execution',
    entityId: loaded.run.id,
    afterValue: { acknowledgement_id: data, jsa_id: loaded.run.jsa_id, execution_number: loaded.run.execution_number, source: 'field' }
  })

  revalidatePath('/field/jsa')
  revalidatePath('/field/jsa/' + loaded.run.id)
  revalidatePath('/field/work')
  revalidatePath('/jsas/' + loaded.run.jsa_id + '/executions/' + loaded.run.id)

  return { ok: true, message: 'Signed. You are cleared to work under this JSA.' }
}

/**
 * Stop work under a JSA. Anyone on the crew may stop the job (stop-work authority), as may the person running it
 * (jsa_jha.execute in scope). The run's own transition function records who and why.
 */
export const stopJsaWork = async (executionId: string, reason: string): Promise<Result> => {
  const why = clean(reason)

  if (!why) return { error: 'Say why the work is being stopped.' }

  const result = await loadRun(executionId)

  if ('error' in result) return result

  const { current, loaded } = result

  if (!fieldJsaRunActions({ status: loaded.run.status, participant: loaded.participant, canExecute: loaded.canExecute }).stopWork) {
    return { error: loaded.run.status === 'active' ? 'Only the crew or the person running the JSA can stop this work.' : 'Work can only be stopped while it is under way.' }
  }

  const { data: row } = await db().from('forge_jsa_executions').select('row_version').eq('id', loaded.run.id).maybeSingle()

  const transition = await performJsaExecutionTransition({
    organizationId: current.organizationId,
    executionId: loaded.run.id,
    fromStatus: 'active',
    toStatus: 'stopped',
    actorUserId: current.userId,
    comment: why,
    patch: { stop_reason: why, stop_requires_revision: false },
    metadata: { source: 'field', crew_member: Boolean(loaded.participant) },
    expectedRowVersion: Number(row?.row_version || 1)
  })

  if (!transition.ok) return { error: transition.error }

  await writeForgeAudit({
    actorUserId: current.userId,
    organizationId: current.organizationId,
    action: 'jsa.work_stopped',
    entityType: 'jsa_execution',
    entityId: loaded.run.id,
    afterValue: { status: 'stopped', jsa_id: loaded.run.jsa_id, source: 'field' },
    reason: why
  })

  revalidatePath('/field/jsa')
  revalidatePath('/field/jsa/' + loaded.run.id)
  revalidatePath('/jsas/' + loaded.run.jsa_id + '/executions/' + loaded.run.id)

  return { ok: true, message: 'Work stopped. Make the area safe and tell your supervisor.' }
}

// ---------------------------------------------------------------------------------------------------------------------
// Permits
// ---------------------------------------------------------------------------------------------------------------------

const loadPermitForField = async (permitId: string) => {
  const current = await session()

  if ('error' in current) return current
  if (!current.view.moduleRoutes.has('/permits')) return { error: 'You do not have permission to do that.' }

  const loaded = await loadFieldPermit(current, permitId)

  if (!loaded) return { error: 'Permit not found.' }

  const actions = fieldPermitActions(
    loaded.permit,
    loaded.rightsHere,
    current.userId,
    loaded.bundle.settings,
    { onPermit: loaded.me.rows.length > 0, signed: Boolean(loaded.signedAt) },
    loaded.bundle.inside.length
  )

  return { current, loaded, actions }
}

const refreshPermit = (permitId: string) => {
  revalidatePath('/field/permits')
  revalidatePath('/field/permits/' + permitId)
  revalidatePath('/permits')
}

/** Sign a permit you are named on (approved, active or suspended, before its end time). */
export const signPermit = async (permitId: string, signature: string): Promise<Result> => {
  if (!signatureImageOk(signature)) return { error: NO_SIGNATURE }

  const result = await loadPermitForField(permitId)

  if ('error' in result) return result

  const { current, loaded, actions } = result

  if (!actions.sign) return { error: loaded.me.rows.length ? 'This permit can no longer be signed.' : 'Only people named on the permit can sign it.' }

  const { data, error } = await db().rpc('forge_permit_acknowledge', {
    p_organization_id: current.organizationId,
    p_permit_id: loaded.permit.id,
    p_actor_user_id: current.userId,
    p_signature: signature
  })

  if (error) return { error: plainDbError(error) }

  await writeForgeAudit({
    actorUserId: current.userId,
    organizationId: current.organizationId,
    action: 'permit.signed',
    entityType: 'forge_permit',
    entityId: loaded.permit.id,
    afterValue: { permit_number: loaded.permit.permit_number, acknowledgement_id: data, roles: loaded.me.roles, source: 'field' }
  })

  refreshPermit(loaded.permit.id)

  return { ok: true, message: `Signed. You are on ${loaded.permit.permit_number} as ${loaded.me.roles.map(role => role.replace(/_/g, ' ')).join(', ')}.` }
}

/**
 * Stop work on an active permit. Anyone named on it may (S18's stop-work rule), as may those who could suspend it on
 * desktop. The permit's suspend function records the reason and notifies the requester and approvers.
 */
export const stopPermitWork = async (permitId: string, reason: string): Promise<Result> => {
  const why = clean(reason)

  if (!why) return { error: 'Say why the work is being stopped.' }

  const result = await loadPermitForField(permitId)

  if ('error' in result) return result

  const { current, loaded, actions } = result

  if (!actions.stopWork) return { error: loaded.permit.status === 'active' ? 'Only people on the permit can stop its work.' : 'Only an active permit can be stopped.' }

  const { error } = await db().rpc('forge_permit_suspend', {
    p_organization_id: current.organizationId,
    p_permit_id: loaded.permit.id,
    p_actor_user_id: current.userId,
    p_reason: why
  })

  if (error) return { error: plainDbError(error) }

  await writeForgeAudit({
    actorUserId: current.userId,
    organizationId: current.organizationId,
    action: 'permit.suspended',
    entityType: 'forge_permit',
    entityId: loaded.permit.id,
    afterValue: { permit_number: loaded.permit.permit_number, from_status: 'active', source: 'field', on_permit: loaded.me.roles },
    reason: why
  })

  await notifyPermitSuspended({ organizationId: current.organizationId, permitId: loaded.permit.id, actorUserId: current.userId, gasFailed: false })

  refreshPermit(loaded.permit.id)

  return { ok: true, message: `${loaded.permit.permit_number} suspended. Work must stop.` }
}
