'use server'

import { revalidatePath } from 'next/cache'
import { createServiceRoleClient } from '@repo/supabase/server'

import { writeForgeAudit } from '@/lib/forgeAudit'
import type { CraneRights } from '@/lib/forgeCraneAccess'
import { CRANE_KEYS, covers, craneRights, craneRpc, loadCrane, loadLiftPlan, loadQualification, loadRigging, rightsAt, riggingRightsAt } from '@/lib/forgeCraneAccess'
import { isUuid } from '@/lib/forgeCraneRules'
import { tenantPermissionOrNull } from '@/lib/forgeLotoServer'

/**
 * Port slice 20: incidents linked to a crane, a rigging item, a lift plan or a crew qualification
 * (forge_crane_incident_links, written here with the service role; a database guard keeps every reference in one
 * company and exactly one subject column is set). Cranes and rigging need cranes.manage at the subject's location; lift
 * plans and qualifications accept cranes.manage, cranes.approve or cranes.qualify there.
 */

export type IncidentSubjectColumn = 'crane_id' | 'rigging_item_id' | 'lift_plan_id' | 'qualification_id'

export type IncidentSubject = { column: IncidentSubjectColumn; id: string }

type Result = { error?: string; message?: string; id?: string }

const db = () => createServiceRoleClient() as any

const COLUMNS: IncidentSubjectColumn[] = ['crane_id', 'rigging_item_id', 'lift_plan_id', 'qualification_id']

const NOT_FOUND = "That wasn't found, or you can't change it."

const signedIn = async () => {
  for (const key of Object.values(CRANE_KEYS)) {
    const context = await tenantPermissionOrNull(key)

    if (!context) continue
    const organizationId = context.activeOrganization.id as string
    const userId = context.user.id as string

    return { organizationId, userId, rights: await craneRights(organizationId, userId, context.access) }
  }

  return null
}

type Who = NonNullable<Awaited<ReturnType<typeof signedIn>>>

/** The grants that may link incidents to this kind of subject. */
const linkGrants = (rights: CraneRights, column: IncidentSubjectColumn) =>
  (column === 'crane_id' || column === 'rigging_item_id' ? [rights.manage] : [rights.manage, rights.approve, rights.qualify]).filter(Boolean)

/** The subject, checked against the person's rights at its location. Null when missing or not theirs to change. */
const loadSubject = async (who: Who, subject: IncidentSubject | null | undefined) => {
  if (!subject || !COLUMNS.includes(subject.column) || !isUuid(subject.id)) return null

  if (subject.column === 'crane_id') {
    const crane = await loadCrane(who.organizationId, who.rights, subject.id)

    if (!crane || !rightsAt(who.rights, crane.asset.location_id).manage) return null

    return { column: subject.column, id: crane.id, locationId: crane.asset.location_id, label: crane.asset.name }
  }

  if (subject.column === 'rigging_item_id') {
    const item = await loadRigging(who.organizationId, who.rights, subject.id)

    if (!item || !riggingRightsAt(who.rights, item.location_id).manage) return null

    return { column: subject.column, id: item.id, locationId: item.location_id, label: item.tag_number }
  }

  if (subject.column === 'lift_plan_id') {
    const plan = await loadLiftPlan(who.organizationId, who.rights, subject.id)

    if (!plan) return null
    const at = rightsAt(who.rights, plan.location_id)

    if (!at.manage && !at.approve && !at.qualify) return null

    return { column: subject.column, id: plan.id as string, locationId: (plan.location_id as string) || null, label: (plan.plan_number as string) || 'Lift plan' }
  }

  const qualification = await loadQualification(who.organizationId, who.rights, subject.id)

  if (!qualification) return null
  const at = rightsAt(who.rights, qualification.person.locationId)

  if (!at.manage && !at.approve && !at.qualify) return null

  return { column: subject.column, id: qualification.id, locationId: qualification.person.locationId, label: qualification.person.name }
}

const logParams = (column: IncidentSubjectColumn, id: string) => ({
  p_crane_id: column === 'crane_id' ? id : null,
  p_rigging_item_id: column === 'rigging_item_id' ? id : null,
  p_qualification_id: column === 'qualification_id' ? id : null,
  p_lift_plan_id: column === 'lift_plan_id' ? id : null
})

const log = (who: Who, column: IncidentSubjectColumn, id: string, action: string, message: string, metadata: Record<string, unknown>) =>
  craneRpc('forge_crane_log', {
    p_organization_id: who.organizationId,
    ...logParams(column, id),
    p_action: action,
    p_message: message.slice(0, 2000),
    p_actor_user_id: who.userId,
    p_actor_name: null,
    p_metadata: metadata
  })

const refresh = () => {
  revalidatePath('/cranes', 'layout')
  revalidatePath('/dashboard')
}

export const addCraneIncidentLink = async (input: { subject: IncidentSubject; incidentId?: string; note?: string }): Promise<Result> => {
  const who = await signedIn()

  if (!who) return { error: 'You do not have permission to link incidents.' }
  const subject = await loadSubject(who, input?.subject)

  if (!subject) return { error: NOT_FOUND }
  if (!isUuid(input.incidentId)) return { error: 'Pick an incident.' }

  const supabase = db()

  const { data: incident } = await supabase
    .from('forge_incidents')
    .select('id, incident_number, summary, location_id')
    .eq('organization_id', who.organizationId)
    .eq('id', input.incidentId)
    .maybeSingle()

  if (!incident) return { error: 'Incident not found.' }
  if (!linkGrants(who.rights, subject.column).some(grant => covers(grant, incident.location_id))) return { error: 'That incident is outside your locations.' }

  const { data: duplicate } = await supabase
    .from('forge_crane_incident_links')
    .select('id')
    .eq('organization_id', who.organizationId)
    .eq('incident_id', incident.id)
    .eq(subject.column, subject.id)
    .limit(1)

  if (duplicate?.length) return { error: 'That incident is already linked.' }

  const note = typeof input.note === 'string' && input.note.trim() ? input.note.trim().slice(0, 1000) : null

  const { data: link, error } = await supabase
    .from('forge_crane_incident_links')
    .insert({ organization_id: who.organizationId, incident_id: incident.id, [subject.column]: subject.id, note, created_by: who.userId })
    .select('id')
    .single()

  if (error || !link) return { error: /unique|duplicate/i.test(error?.message || '') ? 'That incident is already linked.' : error?.message || 'Something went wrong.' }

  await log(who, subject.column, subject.id, 'incident_linked', `Linked incident ${incident.incident_number}: ${incident.summary}`, { incident_id: incident.id, link_id: link.id })
  await writeForgeAudit({
    actorUserId: who.userId,
    organizationId: who.organizationId,
    action: 'crane.incident_linked',
    entityType: 'forge_crane_incident_link',
    entityId: link.id,
    afterValue: { incident_id: incident.id, [subject.column]: subject.id, note }
  }).catch(() => {})
  refresh()

  return { id: link.id, message: 'Incident linked.' }
}

export const removeCraneIncidentLink = async (linkId: string): Promise<Result> => {
  const who = await signedIn()

  if (!who || !isUuid(linkId)) return { error: NOT_FOUND }

  const supabase = db()

  const { data: link } = await supabase
    .from('forge_crane_incident_links')
    .select('id, incident_id, crane_id, rigging_item_id, lift_plan_id, qualification_id, note, forge_incidents(incident_number)')
    .eq('organization_id', who.organizationId)
    .eq('id', linkId)
    .maybeSingle()

  if (!link) return { error: NOT_FOUND }
  const column = COLUMNS.find(name => link[name])

  if (!column) return { error: NOT_FOUND }
  const subject = await loadSubject(who, { column, id: link[column] })

  if (!subject) return { error: NOT_FOUND }

  const { error } = await supabase.from('forge_crane_incident_links').delete().eq('organization_id', who.organizationId).eq('id', link.id)

  if (error) return { error: error.message }

  await log(who, column, subject.id, 'incident_unlinked', `Removed the link to incident ${link.forge_incidents?.incident_number || ''}`.trim(), { incident_id: link.incident_id })
  await writeForgeAudit({
    actorUserId: who.userId,
    organizationId: who.organizationId,
    action: 'crane.incident_unlinked',
    entityType: 'forge_crane_incident_link',
    entityId: link.id,
    beforeValue: { incident_id: link.incident_id, [column]: subject.id, note: link.note }
  }).catch(() => {})
  refresh()

  return { message: 'Link removed.' }
}
