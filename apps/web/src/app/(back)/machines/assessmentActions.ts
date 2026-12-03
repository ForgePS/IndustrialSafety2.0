'use server'

import { revalidatePath } from 'next/cache'
import { createServiceRoleClient } from '@repo/supabase/server'

import type { CapaValues } from './shared'
import { cleanCapaValues, dateOrNull, text } from './shared'
import { writeForgeAudit } from '@/lib/forgeAudit'
import { createCapaForSource } from '@/lib/forgeCapaCreate'
import { tenantPermissionOrNull } from '@/lib/forgeLotoServer'
import { HAZARD_COLUMNS, MACHINE_KEYS, loadAssessment, loadMachine, machineRights, machineRpc, rightsAt } from '@/lib/forgeMachineAccess'
import type { HazardRow } from '@/lib/forgeMachineRules'
import { ASSESSMENT_HAZARDS, hazardRowProblems, isUuid, RISK_LABELS, riskLevel } from '@/lib/forgeMachineRules'

/**
 * Port slice 21: guarding risk assessment actions (ANSI B11.0). Drafts are saved, completed and canceled only through
 * the database workflow (forge_machine_assessment_save / _transition), which checks everything again; a corrective
 * action opened for a hazard row is linked with forge_machine_link_capa. machines.assess (or machines.manage) at the
 * machine's location.
 */

type Result = { error?: string; message?: string; id?: string }

const db = () => createServiceRoleClient() as any

const NO_RIGHT = 'You do not have permission to assess this machine.'

const signedIn = async () => {
  for (const key of Object.values(MACHINE_KEYS)) {
    const context = await tenantPermissionOrNull(key)

    if (!context) continue
    const organizationId = context.activeOrganization.id as string
    const userId = context.user.id as string

    return { organizationId, userId, rights: await machineRights(organizationId, userId, context.access) }
  }

  return null
}

type Who = NonNullable<Awaited<ReturnType<typeof signedIn>>>

/** The person and the machine, if they may assess it. */
const withMachine = async (machineId: string) => {
  const who = await signedIn()

  if (!who) return { error: 'You do not have permission to do that.' }
  const machine = await loadMachine(who.organizationId, who.rights, machineId)

  if (!machine) return { error: "That machine wasn't found, or you can't change it." }
  const at = rightsAt(who.rights, machine.asset.location_id)

  if (!at.assess && !at.manage) return { error: NO_RIGHT }

  return { ...who, machine }
}

const withAssessment = async (assessmentId: string) => {
  const who = await signedIn()

  if (!who) return { error: 'You do not have permission to do that.' }
  const assessment = await loadAssessment(who.organizationId, assessmentId)

  if (!assessment) return { error: 'Assessment not found.' }
  const loaded = await withMachine(assessment.machine_id)

  if ('error' in loaded) return { error: loaded.error as string }

  return { ...loaded, assessment }
}

const audit = (who: Who, action: string, entityId: string, afterValue: Record<string, unknown> | null, reason: string | null = null) =>
  writeForgeAudit({ actorUserId: who.userId, organizationId: who.organizationId, action, entityType: 'forge_machine_assessment', entityId, beforeValue: null, afterValue, reason }).catch(() => {})

const refresh = () => revalidatePath('/machines', 'layout')

const level = (value: unknown) => {
  const number = Number(value)

  return Number.isInteger(number) && number >= 1 && number <= 4 ? number : null
}

export type AssessmentValues = { assessed_on?: string; assessor_personnel_id?: string; team?: string; scope?: string; summary?: string }

/** Create a draft (no `assessmentId`, with `machineId`) or change one, replacing its hazard rows. */
export const saveAssessment = async ({ machineId, assessmentId, values, hazards }: { machineId?: string | null; assessmentId?: string | null; values: AssessmentValues; hazards: HazardRow[] }): Promise<Result> => {
  const loaded = assessmentId ? await withAssessment(assessmentId) : await withMachine(String(machineId || ''))

  if ('error' in loaded) return { error: loaded.error }
  const existing = 'assessment' in loaded ? (loaded.assessment as { id: string; status: string }) : null

  if (existing && existing.status !== 'draft') return { error: 'Only a draft assessment can be changed. Start a new assessment to review it.' }

  const rows = (Array.isArray(hazards) ? hazards : []).slice(0, 100)
  const problems = hazardRowProblems(rows)

  if (problems.length) return { error: problems[0] }
  if (rows.some(row => row.hazard && !(row.hazard in ASSESSMENT_HAZARDS))) return { error: 'Choose each hazard from the list.' }

  const cleanRows = rows.map(row => ({
    id: row.id && isUuid(row.id) ? row.id : null,
    task: text(row.task, 200),
    hazard: row.hazard || 'other',
    description: text(row.description, 1000),
    severity: level(row.severity),
    probability: level(row.probability),
    safeguard_ids: [...new Set((row.safeguard_ids || []).filter(isUuid))],
    controls: text(row.controls, 2000),
    residual_severity: level(row.residual_severity),
    residual_probability: level(row.residual_probability),
    recommended_action: text(row.recommended_action, 2000),
    pl_severity: row.pl_severity === 'S1' || row.pl_severity === 'S2' ? row.pl_severity : null,
    pl_frequency: row.pl_frequency === 'F1' || row.pl_frequency === 'F2' ? row.pl_frequency : null,
    pl_avoidance: row.pl_avoidance === 'P1' || row.pl_avoidance === 'P2' ? row.pl_avoidance : null
  }))

  if (cleanRows.some(row => !row.severity || !row.probability)) return { error: 'Rate each hazard 1 to 4 for severity and probability.' }

  const data = {
    assessed_on: dateOrNull(values?.assessed_on),
    assessor_personnel_id: values?.assessor_personnel_id && isUuid(values.assessor_personnel_id) ? values.assessor_personnel_id : null,
    team: text(values?.team, 1000),
    scope: text(values?.scope, 4000),
    summary: text(values?.summary, 4000)
  }

  const result = await machineRpc<string>('forge_machine_assessment_save', {
    p_organization_id: loaded.organizationId,
    p_actor_user_id: loaded.userId,
    p_assessment_id: existing ? existing.id : null,
    p_machine_id: loaded.machine.id,
    p_data: data,
    p_hazards: cleanRows
  })

  if (result.error || !result.data) return { error: result.error || 'Unable to save the assessment.' }
  await audit(loaded, 'assessment' in loaded ? 'machine_assessment.saved' : 'machine_assessment.started', result.data, { ...data, hazards: cleanRows.length })
  refresh()

  return { id: result.data, message: 'assessment' in loaded ? 'Assessment saved.' : 'Assessment started.' }
}

/** Complete (the database checks every problem first) or cancel (with a reason) a draft. */
export const transitionAssessment = async (assessmentId: string, action: 'complete' | 'cancel', note?: string): Promise<Result> => {
  const loaded = await withAssessment(assessmentId)

  if ('error' in loaded) return { error: loaded.error }
  if (action !== 'complete' && action !== 'cancel') return { error: 'Unknown action.' }
  if (action === 'cancel' && !text(note, 1000)) return { error: 'Say why the assessment is canceled.' }

  const result = await machineRpc<{ status: string; next_review_on: string | null }>('forge_machine_assessment_transition', {
    p_organization_id: loaded.organizationId,
    p_assessment_id: loaded.assessment.id,
    p_actor_user_id: loaded.userId,
    p_action: action,
    p_note: text(note, 1000)
  })

  if (result.error) return { error: result.error }
  await audit(loaded, action === 'complete' ? 'machine_assessment.completed' : 'machine_assessment.canceled', loaded.assessment.id, result.data || null, text(note, 1000))
  refresh()
  revalidatePath('/assets/' + loaded.machine.asset_id)

  return { id: loaded.assessment.id, message: action === 'complete' ? 'Assessment completed.' : 'Assessment canceled.' }
}

/** Open a corrective action for a saved hazard row (once) and link it. Works on drafts and completed assessments. */
export const openHazardCapa = async (hazardId: string, values: CapaValues): Promise<Result> => {
  const who = await signedIn()

  if (!who) return { error: 'You do not have permission to do that.' }
  if (!isUuid(hazardId)) return { error: 'Hazard not found.' }
  const { data: hazard } = await db().from('forge_machine_assessment_hazards').select(HAZARD_COLUMNS).eq('organization_id', who.organizationId).eq('id', hazardId).maybeSingle()

  if (!hazard) return { error: 'Hazard not found. Save the assessment first.' }
  if (hazard.capa_id) return { error: 'This hazard already has a corrective action.' }
  const loaded = await withAssessment(hazard.assessment_id)

  if ('error' in loaded) return { error: loaded.error }
  if (loaded.assessment.status === 'canceled' || loaded.assessment.status === 'superseded') return { error: 'This assessment is closed.' }
  const clean = await cleanCapaValues(loaded.organizationId, values)

  if ('error' in clean) return { error: clean.error }
  const { machine, assessment } = loaded
  const residual = riskLevel(hazard.residual_severity, hazard.residual_probability)

  const created = await createCapaForSource({
    organizationId: loaded.organizationId,
    actorUserId: loaded.userId,
    source: { type: 'machine_hazard', id: hazard.id, reference: assessment.assessment_number, linkResourceType: 'machine', linkResourceId: machine.id },
    values: {
      title: clean.title,
      description:
        (clean.description ? clean.description + '\n\n' : '') +
        `From guarding risk assessment ${assessment.assessment_number} of machine ${machine.asset.asset_number} ${machine.asset.name}: ${hazard.task} (${ASSESSMENT_HAZARDS[hazard.hazard] || hazard.hazard}). ` +
        `Risk that remains: ${residual ? RISK_LABELS[residual] : 'not rated'}.` +
        (hazard.recommended_action ? ` Recommended: ${String(hazard.recommended_action).slice(0, 500)}` : ''),
      action_type: 'corrective',
      severity: clean.severity,
      location_id: machine.asset.location_id,
      division_id: null,
      due_at: new Date(clean.dueOn + 'T12:00:00Z').toISOString(),
      assigned_personnel_id: clean.owner
    },
    createdMessage: `Corrective Action created from guarding risk assessment ${assessment.assessment_number}`
  })

  if ('error' in created) return { error: 'Unable to open the corrective action: ' + created.error }

  const linked = await machineRpc('forge_machine_link_capa', { p_organization_id: loaded.organizationId, p_actor_user_id: loaded.userId, p_subject: 'hazard', p_subject_id: hazard.id, p_capa_id: created.id })

  if (linked.error) return { error: linked.error }
  await audit(loaded, 'machine_assessment.capa_opened', assessment.id, { hazard_id: hazard.id, capa_id: created.id })
  refresh()

  return { id: created.id, message: `Corrective Action ${created.actionNumber} opened.` }
}
