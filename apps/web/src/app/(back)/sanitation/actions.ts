'use server'

import { revalidatePath } from 'next/cache'
import { createServiceRoleClient } from '@repo/supabase/server'

import { writeForgeAudit } from '@/lib/forgeAudit'
import { createCapaForSource } from '@/lib/forgeCapaCreate'
import {
  companyWide,
  covers,
  loadArea,
  loadFinding,
  loadInspection,
  loadTemplate,
  loadZone,
  rightsAt,
  sanitationRpc
} from '@/lib/forgeSanitation'
import type { Finding } from '@/lib/forgeSanitation'
import { loadAirRequest, loadSchedule, loadTask, noticeNewTasks } from '@/lib/forgeSanitationCleaning'
import { loadConcern, loadPestDevice, loadSample, loadSpill } from '@/lib/forgeSanitationField'
import { notifySanitationManagers, queueSanitationNotice } from '@/lib/forgeSanitationNotify'
import {
  AIR_CHECKS,
  airMissing,
  AREA_TYPES,
  CHEMICAL_PURPOSES,
  CONCERN_TYPES,
  concernMoves,
  spillMoveRight,
  spillMoves,
  FREQUENCIES,
  canCancelTask,
  canStartTask,
  VERIFICATION_METHODS,
  CAPA_DUE_DAYS,
  capaSeverity,
  cleanSections,
  findingMoves,
  findingNeedsCapa,
  isUuid,
  pick,
  SEVERITY_LABELS,
  TEMPLATE_CATEGORIES,
  text,
  uuidOrNull
} from '@/lib/forgeSanitationRules'
import type { FindingStatus, SanitationNotice, Severity, SpillMove } from '@/lib/forgeSanitationRules'
import { sanitationSession } from '@/lib/forgeSanitationServer'
import type { SanitationSession } from '@/lib/forgeSanitationServer'

/**
 * Port slice 30a: Sanitation actions. Every action finds the signed-in person's rights again and checks them against
 * the record's location, whatever the page showed. Writes go through the database workflow functions, whose errors
 * are plain language and shown as-is. Critical and major findings open a corrective action, and dust over the action
 * level and critical findings notify the location's sanitation managers.
 */

type Result = { error?: string; message?: string; id?: string; warning?: string }

const NO_RIGHT = 'You do not have permission to do that here.'
const NOT_FOUND = "That record wasn't found, or you can't change it."

const actor = (who: SanitationSession) => ({ p_organization_id: who.organizationId, p_actor_user_id: who.userId })

const audit = (who: SanitationSession, action: string, entityType: string, entityId: string, afterValue: Record<string, unknown> | null) =>
  writeForgeAudit({ actorUserId: who.userId, organizationId: who.organizationId, action, entityType, entityId, afterValue })

const refresh = () => revalidatePath('/sanitation', 'layout')

// ---------------------------------------------------------------------------
// Corrective actions and notices
// ---------------------------------------------------------------------------

/** Opens (or finds) the corrective action for a critical or major finding and links it. Returns an error message or null. */
const openCapa = async (who: SanitationSession, finding: Pick<Finding, 'id' | 'finding_number' | 'title' | 'description' | 'severity' | 'location_id' | 'regulation_refs'>) => {
  if (!findingNeedsCapa(finding.severity)) return null
  const days = CAPA_DUE_DAYS[finding.severity as 'critical' | 'major']

  const created = await createCapaForSource({
    organizationId: who.organizationId,
    actorUserId: who.userId,
    source: { type: 'sanitation_finding', id: finding.id, reference: finding.finding_number, linkResourceType: 'sanitation_finding', linkResourceId: finding.id },
    values: {
      title: `Sanitation ${finding.finding_number}: ${finding.title}`.slice(0, 200),
      description:
        [
          `${SEVERITY_LABELS[finding.severity as Severity]} sanitation finding ${finding.finding_number}.`,
          finding.description || '',
          finding.regulation_refs?.length ? 'Reference: ' + finding.regulation_refs.join(', ') : ''
        ]
          .filter(Boolean)
          .join('\n\n')
          .slice(0, 4000) + '\n\nCorrect the finding and close it out with evidence.',
      action_type: 'corrective',
      severity: capaSeverity(finding.severity),
      location_id: finding.location_id,
      division_id: null,
      due_at: new Date(Date.now() + days * 86400000).toISOString()
    },
    createdMessage: `Corrective Action created from sanitation finding ${finding.finding_number}`
  })

  if ('error' in created) return 'The corrective action could not be opened: ' + created.error
  const linked = await sanitationRpc('forge_sanitation_link_capa', { ...actor(who), p_finding_id: finding.id, p_capa_id: created.id })

  return linked.error
}

const NOT_NOTIFIED = 'The sanitation managers could not be notified. Tell them yourself.'
const NOT_FOLLOWED_UP = 'The finding was saved but could not be read back, so check its corrective action and tell the sanitation managers yourself.'

/** Returns a warning when the notice could not be sent. */
const notifyManagers = async (who: SanitationSession, locationId: string, eventType: SanitationNotice, resource: { type: string; id: string }, notice: { title: string; body: string; link: string }) => {
  const sent = await notifySanitationManagers({ organizationId: who.organizationId, locationId, eventType, resource, notice, actorUserId: who.userId })

  return sent.ok ? undefined : NOT_NOTIFIED
}

/** Corrective actions for new findings, and a notice for critical ones. Returns a warning if any of them failed. */
const followUpFindings = async (who: SanitationSession, ids: string[], source: string) => {
  const problems: string[] = []

  for (const id of ids) {
    const finding = await loadFinding(who.organizationId, id)

    if (!finding) {
      problems.push(NOT_FOLLOWED_UP)
      continue
    }

    const problem = await openCapa(who, finding)

    if (problem) problems.push(`${finding.finding_number}: ${problem}`)

    if (finding.severity === 'critical') {
      const unsent = await notifyManagers(who, finding.location_id, 'critical_finding', { type: 'sanitation_finding', id: finding.id }, {
        title: `Critical sanitation finding ${finding.finding_number}`,
        body: `${finding.title}${finding.stop_work ? ' Stop work and hold product until it is corrected.' : ''} (${source})`,
        link: `/sanitation/findings/${finding.id}`
      })

      if (unsent) problems.push(`${finding.finding_number}: ${unsent}`)
    }
  }

  return problems.length ? problems.join(' ') : undefined
}

// ---------------------------------------------------------------------------
// Setup
// ---------------------------------------------------------------------------

export type ProfileValues = {
  facility_types: string[]
  frameworks: string[]
  dust_threshold_in: string
  dust_unit: string
  independent_verification: boolean
  notes: string
}

export const saveProfile = async (locationId: string, values: ProfileValues): Promise<Result> => {
  const who = await sanitationSession()

  if (!who || !isUuid(locationId) || !covers(who.rights.manage, locationId)) return { error: NO_RIGHT }
  const threshold = Number(values.dust_threshold_in)

  if (!Number.isFinite(threshold) || threshold <= 0 || threshold > 12) return { error: 'The dust action level must be more than 0 and at most 12 inches.' }

  const data = {
    facility_types: (values.facility_types || []).map(String).slice(0, 30),
    frameworks: (values.frameworks || []).map(String).slice(0, 30),
    dust_threshold_in: threshold,
    dust_unit: values.dust_unit === 'mm' ? 'mm' : 'in',
    independent_verification: Boolean(values.independent_verification),
    notes: text(values.notes, 2000)
  }

  const result = await sanitationRpc('forge_sanitation_profile_save', { ...actor(who), p_location_id: locationId, p_data: data }, 'Unable to save the profile.')

  if (result.error) return { error: result.error }
  await audit(who, 'sanitation_profile.saved', 'forge_sanitation_profiles', locationId, data)
  refresh()

  return { message: 'Facility profile saved.' }
}

export const addStandardZones = async (locationId: string): Promise<Result> => {
  const who = await sanitationSession()

  if (!who || !isUuid(locationId) || !covers(who.rights.manage, locationId)) return { error: NO_RIGHT }
  const result = await sanitationRpc('forge_sanitation_standard_zones', { ...actor(who), p_location_id: locationId }, 'Unable to add the zones.')

  if (result.error) return { error: result.error }
  await audit(who, 'sanitation_zone.standard_added', 'locations', locationId, { added: result.data })
  refresh()

  return { message: result.data ? `${result.data} standard zone${result.data === 1 ? '' : 's'} added.` : 'This location already has the standard zones.' }
}

export type ZoneValues = { location_id: string; code: string; name: string; description: string; sort_order: string; is_food_contact: boolean }

export const saveZone = async (zoneId: string | null, values: ZoneValues): Promise<Result> => {
  const who = await sanitationSession()

  if (!who) return { error: NO_RIGHT }
  let locationId = uuidOrNull(values.location_id)

  if (zoneId) {
    const zone = isUuid(zoneId) ? await loadZone(who.organizationId, zoneId) : null

    if (!zone || zone.archived_at) return { error: NOT_FOUND }
    locationId = zone.location_id
  }

  if (!covers(who.rights.manage, locationId)) return { error: "You can't manage sanitation at that location." }

  const data = {
    location_id: locationId,
    code: text(values.code, 30),
    name: text(values.name, 200),
    description: text(values.description, 2000),
    sort_order: Number.parseInt(values.sort_order, 10) || 0,
    is_food_contact: Boolean(values.is_food_contact)
  }

  const result = await sanitationRpc('forge_sanitation_zone_save', { ...actor(who), p_zone_id: zoneId, p_data: data }, 'Unable to save the zone.')

  if (result.error) return { error: result.error }
  await audit(who, zoneId ? 'sanitation_zone.updated' : 'sanitation_zone.created', 'forge_sanitation_zones', result.data, data)
  refresh()

  return { id: result.data, message: 'Zone saved.' }
}

export const archiveZone = async (zoneId: string): Promise<Result> => {
  const who = await sanitationSession()
  const zone = who && isUuid(zoneId) ? await loadZone(who.organizationId, zoneId) : null

  if (!who || !zone || !covers(who.rights.manage, zone.location_id)) return { error: NOT_FOUND }
  const result = await sanitationRpc('forge_sanitation_zone_archive', { ...actor(who), p_zone_id: zoneId }, 'Unable to archive the zone.')

  if (result.error) return { error: result.error }
  await audit(who, 'sanitation_zone.archived', 'forge_sanitation_zones', zoneId, null)
  refresh()

  return { message: 'Zone archived.' }
}

export type AreaValues = {
  location_id: string
  zone_id: string
  name: string
  area_type: string
  building: string
  floor_area: string
  is_priority: boolean
  priority_reason: string
  notes: string
}

export const saveArea = async (areaId: string | null, values: AreaValues): Promise<Result> => {
  const who = await sanitationSession()

  if (!who) return { error: NO_RIGHT }
  let locationId = uuidOrNull(values.location_id)

  if (areaId) {
    const area = isUuid(areaId) ? await loadArea(who.organizationId, areaId) : null

    if (!area || area.archived_at) return { error: NOT_FOUND }
    locationId = area.location_id
  }

  if (!covers(who.rights.manage, locationId)) return { error: "You can't manage sanitation at that location." }

  const data = {
    location_id: locationId,
    zone_id: uuidOrNull(values.zone_id),
    name: text(values.name, 200),
    area_type: pick(values.area_type, Object.keys(AREA_TYPES), 'area'),
    building: text(values.building, 200),
    floor_area: text(values.floor_area, 200),
    is_priority: Boolean(values.is_priority),
    priority_reason: text(values.priority_reason, 300),
    notes: text(values.notes, 2000)
  }

  const result = await sanitationRpc('forge_sanitation_area_save', { ...actor(who), p_area_id: areaId, p_data: data }, 'Unable to save the area.')

  if (result.error) return { error: result.error }
  await audit(who, areaId ? 'sanitation_area.updated' : 'sanitation_area.created', 'forge_sanitation_areas', result.data, data)
  refresh()

  return { id: result.data, message: 'Area saved.' }
}

export const archiveArea = async (areaId: string): Promise<Result> => {
  const who = await sanitationSession()
  const area = who && isUuid(areaId) ? await loadArea(who.organizationId, areaId) : null

  if (!who || !area || !covers(who.rights.manage, area.location_id)) return { error: NOT_FOUND }
  const result = await sanitationRpc('forge_sanitation_area_archive', { ...actor(who), p_area_id: areaId }, 'Unable to archive the area.')

  if (result.error) return { error: result.error }
  await audit(who, 'sanitation_area.archived', 'forge_sanitation_areas', areaId, null)
  refresh()

  return { message: 'Area archived.' }
}

export type TemplateValues = { code: string; name: string; category: string; description: string; sections: unknown; copied_from_id?: string }

export const saveTemplate = async (templateId: string | null, values: TemplateValues): Promise<Result> => {
  const who = await sanitationSession()

  if (!who || !companyWide(who.rights.manage)) return { error: 'Only company-wide sanitation managers can change checklists.' }

  if (templateId) {
    const template = isUuid(templateId) ? await loadTemplate(who.organizationId, templateId) : null

    if (!template || template.archived_at) return { error: NOT_FOUND }
    if (!template.organization_id) return { error: 'Built-in checklists can’t be changed. Copy one to change it.' }
  }

  const data = {
    code: text(values.code, 40),
    name: text(values.name, 200),
    category: pick(values.category, Object.keys(TEMPLATE_CATEGORIES), 'custom'),
    description: text(values.description, 2000),
    sections: cleanSections(values.sections),
    copied_from_id: uuidOrNull(values.copied_from_id)
  }

  const result = await sanitationRpc('forge_sanitation_template_save', { ...actor(who), p_template_id: templateId, p_data: data }, 'Unable to save the checklist.')

  if (result.error) return { error: result.error }
  await audit(who, templateId ? 'sanitation_template.updated' : 'sanitation_template.created', 'forge_sanitation_templates', result.data, { name: data.name, category: data.category })
  refresh()

  return { id: result.data, message: 'Checklist saved.' }
}

export const archiveTemplate = async (templateId: string): Promise<Result> => {
  const who = await sanitationSession()

  if (!who || !companyWide(who.rights.manage) || !isUuid(templateId)) return { error: NO_RIGHT }
  const result = await sanitationRpc('forge_sanitation_template_archive', { ...actor(who), p_template_id: templateId }, 'Unable to archive the checklist.')

  if (result.error) return { error: result.error }
  await audit(who, 'sanitation_template.archived', 'forge_sanitation_templates', templateId, null)
  refresh()

  return { message: 'Checklist archived.' }
}

// ---------------------------------------------------------------------------
// Inspections
// ---------------------------------------------------------------------------

export type StartValues = {
  location_id: string
  area_id: string
  template_id: string
  title: string
  shift: string
  product_line: string
  production_order: string
  offline_client_id: string
}

export const startInspection = async (values: StartValues): Promise<Result> => {
  const who = await sanitationSession()

  if (!who) return { error: NO_RIGHT }
  let locationId = uuidOrNull(values.location_id)
  const areaId = uuidOrNull(values.area_id)

  if (areaId) {
    const area = await loadArea(who.organizationId, areaId)

    if (!area || area.archived_at) return { error: 'That area wasn’t found.' }
    locationId = area.location_id
  }

  if (!covers(who.rights.inspect, locationId)) return { error: "You can't inspect sanitation at that location." }

  const data = {
    location_id: locationId,
    area_id: areaId,
    template_id: uuidOrNull(values.template_id),
    title: text(values.title, 300),
    shift: text(values.shift, 60),
    product_line: text(values.product_line, 200),
    production_order: text(values.production_order, 120),
    offline_client_id: text(values.offline_client_id, 120)
  }

  const result = await sanitationRpc('forge_sanitation_inspection_start', { ...actor(who), p_data: data }, 'Unable to start the inspection.')

  if (result.error) return { error: result.error }
  await audit(who, 'sanitation_inspection.started', 'forge_sanitation_inspections', result.data, data)
  refresh()

  return { id: result.data, message: 'Inspection started.' }
}

const inspectionFor = async (who: SanitationSession, inspectionId: string) => {
  const inspection = isUuid(inspectionId) ? await loadInspection(who.organizationId, inspectionId) : null

  return inspection && rightsAt(who.rights, inspection.location_id).inspect ? inspection : null
}

export type Answers = Record<string, { answer?: string; notes?: string; photos?: string[] }>

/** Autosave: answers for the questions sent; photos are kept unless a question's photos are sent. */
export const saveAnswers = async (inspectionId: string, responses: Answers): Promise<Result> => {
  const who = await sanitationSession()
  const inspection = who ? await inspectionFor(who, inspectionId) : null

  if (!who || !inspection) return { error: NOT_FOUND }
  const result = await sanitationRpc('forge_sanitation_inspection_save', { ...actor(who), p_inspection_id: inspectionId, p_responses: responses || {} }, 'Unable to save the answers.')

  return result.error ? { error: result.error } : { message: 'Saved.' }
}

export type Signature = { kind: 'drawn' | 'typed'; name: string; value?: string | null }

export const completeInspection = async (inspectionId: string, payload: { responses: Answers; signature: Signature | null; notes: string }): Promise<Result> => {
  const who = await sanitationSession()
  const inspection = who ? await inspectionFor(who, inspectionId) : null

  if (!who || !inspection) return { error: NOT_FOUND }

  const data = {
    responses: payload.responses || {},
    signature: payload.signature
      ? { kind: payload.signature.kind === 'drawn' ? 'drawn' : 'typed', name: text(payload.signature.name, 200), value: payload.signature.kind === 'drawn' ? payload.signature.value : null }
      : null,
    notes: text(payload.notes, 4000)
  }

  const result = await sanitationRpc('forge_sanitation_inspection_complete', { ...actor(who), p_inspection_id: inspectionId, p_data: data }, 'Unable to complete the inspection.')

  if (result.error) return { error: result.error }
  const outcome = result.data as { score: number; compliance_status: string; findings: { id: string }[] }

  await audit(who, 'sanitation_inspection.completed', 'forge_sanitation_inspections', inspectionId, {
    score: outcome.score,
    compliance_status: outcome.compliance_status,
    findings: outcome.findings.length
  })
  const warning = await followUpFindings(who, outcome.findings.map(f => f.id), `inspection ${inspection.inspection_number}`)

  refresh()

  return {
    id: inspectionId,
    message: `Inspection completed: score ${outcome.score}%${outcome.findings.length ? `, ${outcome.findings.length} finding${outcome.findings.length === 1 ? '' : 's'}` : ''}.`,
    warning
  }
}

export const discardInspection = async (inspectionId: string, reason: string): Promise<Result> => {
  const who = await sanitationSession()
  const inspection = who ? await inspectionFor(who, inspectionId) : null

  if (!who || !inspection) return { error: NOT_FOUND }
  const result = await sanitationRpc('forge_sanitation_inspection_discard', { ...actor(who), p_inspection_id: inspectionId, p_reason: text(reason, 500) }, 'Unable to discard the inspection.')

  if (result.error) return { error: result.error }
  await audit(who, 'sanitation_inspection.discarded', 'forge_sanitation_inspections', inspectionId, { reason: text(reason, 500) })
  refresh()

  return { message: 'Inspection discarded.' }
}

// ---------------------------------------------------------------------------
// Findings
// ---------------------------------------------------------------------------

export type FindingValues = {
  location_id: string
  area_id: string
  category: string
  title: string
  description: string
  severity: string
  regulation: string
  stop_work: boolean
  product_hold: boolean
}

export const createFinding = async (values: FindingValues): Promise<Result> => {
  const who = await sanitationSession()

  if (!who) return { error: NO_RIGHT }
  let locationId = uuidOrNull(values.location_id)
  const areaId = uuidOrNull(values.area_id)

  if (areaId) {
    const area = await loadArea(who.organizationId, areaId)

    if (!area || area.archived_at) return { error: 'That area wasn’t found.' }
    locationId = area.location_id
  }

  if (!covers(who.rights.inspect, locationId)) return { error: "You can't record sanitation findings at that location." }

  const data = {
    location_id: locationId,
    area_id: areaId,
    category: text(values.category, 40),
    title: text(values.title, 300),
    description: text(values.description, 4000),
    severity: pick(values.severity, ['critical', 'major', 'minor', 'observation'], 'minor'),
    regulation: text(values.regulation, 200),
    stop_work: Boolean(values.stop_work),
    product_hold: Boolean(values.product_hold)
  }

  const result = await sanitationRpc('forge_sanitation_finding_create', { ...actor(who), p_data: data }, 'Unable to record the finding.')

  if (result.error) return { error: result.error }
  const created = result.data as { id: string; finding_number: string }

  await audit(who, 'sanitation_finding.created', 'forge_sanitation_findings', created.id, data)
  const warning = await followUpFindings(who, [created.id], 'recorded by hand')

  refresh()

  return { id: created.id, message: `Finding ${created.finding_number} recorded.`, warning }
}

export const moveFinding = async (findingId: string, to: string, note: string): Promise<Result> => {
  const who = await sanitationSession()
  const finding = who && isUuid(findingId) ? await loadFinding(who.organizationId, findingId) : null

  if (!who || !finding || !rightsAt(who.rights, finding.location_id).inspect) return { error: NOT_FOUND }
  if (!findingMoves(finding.status).includes(to as FindingStatus)) return { error: 'That change isn’t possible from here.' }

  const result = await sanitationRpc(
    'forge_sanitation_finding_status',
    { ...actor(who), p_finding_id: findingId, p_status: to, p_note: text(note, 2000) },
    'Unable to update the finding.'
  )

  if (result.error) return { error: result.error }
  await audit(who, 'sanitation_finding.' + to, 'forge_sanitation_findings', findingId, { status: to, note: text(note, 2000) })
  refresh()

  return { message: to === 'closed' ? 'Finding closed.' : to === 'open' ? 'Finding reopened.' : 'Finding started.' }
}

/** Opens the corrective action again if it couldn't be opened when the finding was recorded. */
export const openFindingCapa = async (findingId: string): Promise<Result> => {
  const who = await sanitationSession()
  const finding = who && isUuid(findingId) ? await loadFinding(who.organizationId, findingId) : null

  if (!who || !finding || !rightsAt(who.rights, finding.location_id).inspect) return { error: NOT_FOUND }
  if (!findingNeedsCapa(finding.severity)) return { error: 'Only critical and major findings open a corrective action.' }
  if (finding.capa_id) return { message: 'This finding already has a corrective action.' }
  const problem = await openCapa(who, finding)

  if (problem) return { error: problem }
  refresh()

  return { message: 'Corrective action opened.' }
}

// ---------------------------------------------------------------------------
// Dust
// ---------------------------------------------------------------------------

export type DustValues = {
  location_id: string
  area_id: string
  inspection_id: string
  surface: string
  measurement_point: string
  depth: string
  unit: string
  method: string
  is_priority: boolean
  measured_at: string
  comments: string
  photos: string[]
}

export const recordDust = async (values: DustValues): Promise<Result & { exceeds?: boolean }> => {
  const who = await sanitationSession()

  if (!who) return { error: NO_RIGHT }
  let locationId = uuidOrNull(values.location_id)
  const areaId = uuidOrNull(values.area_id)

  if (areaId) {
    const area = await loadArea(who.organizationId, areaId)

    if (!area || area.archived_at) return { error: 'That area wasn’t found.' }
    locationId = area.location_id
  }

  if (!covers(who.rights.inspect, locationId)) return { error: "You can't record dust at that location." }
  const depth = Number(String(values.depth ?? '').trim())

  if (String(values.depth ?? '').trim() === '' || !Number.isFinite(depth) || depth < 0) return { error: 'Enter the dust depth as a number of 0 or more.' }
  const measuredAt = values.measured_at ? new Date(values.measured_at) : null

  const data = {
    location_id: locationId,
    area_id: areaId,
    inspection_id: uuidOrNull(values.inspection_id),
    surface: text(values.surface, 200),
    measurement_point: text(values.measurement_point, 300),
    depth,
    unit: values.unit === 'mm' ? 'mm' : 'in',
    method: text(values.method, 120),
    is_priority: Boolean(values.is_priority),
    measured_at: measuredAt && !Number.isNaN(measuredAt.getTime()) ? measuredAt.toISOString() : null,
    comments: text(values.comments, 2000),
    photos: (values.photos || []).filter(path => typeof path === 'string' && path.startsWith(`${who.organizationId}/dust/${who.userId}/`)).slice(0, 10)
  }

  const result = await sanitationRpc('forge_sanitation_dust_record', { ...actor(who), p_data: data }, 'Unable to record the measurement.')

  if (result.error) return { error: result.error }
  const saved = result.data as { id: string; measurement_number: string; exceeds: boolean; finding_id: string | null; finding_number: string | null; depth_in: number; threshold_in: number }

  await audit(who, 'sanitation_dust.recorded', 'forge_sanitation_dust', saved.id, { ...data, exceeds: saved.exceeds })
  let warning: string | undefined

  if (saved.exceeds && saved.finding_id) {
    const finding = await loadFinding(who.organizationId, saved.finding_id)

    if (finding) {
      const problem = await openCapa(who, finding)

      const unsent = await notifyManagers(who, finding.location_id, 'dust_alert', { type: 'sanitation_dust', id: saved.id }, {
        title: `Dust over the action level: ${saved.measurement_number}`,
        body: `${finding.description || ''} Finding ${finding.finding_number} and a corrective action were opened. Clean the area and measure again.`,
        link: `/sanitation/findings/${finding.id}`
      })

      warning = [problem, unsent].filter(Boolean).join(' ') || undefined
    } else warning = NOT_FOLLOWED_UP
  }

  refresh()

  return {
    id: saved.id,
    exceeds: saved.exceeds,
    message: saved.exceeds
      ? `${saved.measurement_number} is over the action level. Finding ${saved.finding_number} was opened.`
      : `${saved.measurement_number} recorded.`,
    warning
  }
}

// ---------------------------------------------------------------------------
// Port slice 30b: sanitation chemicals
// ---------------------------------------------------------------------------

export type ChemicalValues = {
  chemical_id: string
  purpose: string
  concentration: string
  application_method: string
  contact_time: string
  food_contact_approved: boolean
  restricted_area_ids: string[]
  notes: string
}

/** Anyone who manages sanitation somewhere keeps the company's sanitation chemical list. */
export const saveChemical = async (id: string | null, values: ChemicalValues): Promise<Result> => {
  const who = await sanitationSession()

  if (!who || !who.rights.manage) return { error: NO_RIGHT }
  if (id && !isUuid(id)) return { error: NOT_FOUND }

  const data = {
    chemical_id: uuidOrNull(values.chemical_id),
    purpose: pick(values.purpose, Object.keys(CHEMICAL_PURPOSES), 'cleaner'),
    concentration: text(values.concentration, 120),
    application_method: text(values.application_method, 200),
    contact_time: text(values.contact_time, 120),
    food_contact_approved: Boolean(values.food_contact_approved),
    restricted_area_ids: (values.restricted_area_ids || []).filter(isUuid).slice(0, 200),
    notes: text(values.notes, 2000)
  }

  if (!id && !data.chemical_id) return { error: 'Choose a chemical from the Chemical Safety list.' }
  const result = await sanitationRpc('forge_sanitation_chemical_save', { ...actor(who), p_id: id, p_data: data }, 'Unable to save the chemical.')

  if (result.error) return { error: result.error }
  await audit(who, id ? 'sanitation_chemical.updated' : 'sanitation_chemical.added', 'forge_sanitation_chemicals', result.data as string, data)
  refresh()

  return { id: result.data as string, message: id ? 'Chemical updated.' : 'Chemical added for sanitation use.' }
}

export const archiveChemical = async (id: string): Promise<Result> => {
  const who = await sanitationSession()

  if (!who || !who.rights.manage) return { error: NO_RIGHT }
  if (!isUuid(id)) return { error: NOT_FOUND }
  const result = await sanitationRpc('forge_sanitation_chemical_archive', { ...actor(who), p_id: id }, 'Unable to remove the chemical.')

  if (result.error) return { error: result.error }
  await audit(who, 'sanitation_chemical.archived', 'forge_sanitation_chemicals', id, null)
  refresh()

  return { message: 'Removed from sanitation use.' }
}

// ---------------------------------------------------------------------------
// Port slice 30b: master sanitation schedule
// ---------------------------------------------------------------------------

export type ScheduleValues = {
  location_id: string
  zone_id: string
  area_id: string
  asset_id: string
  loto_procedure_id: string
  title: string
  procedure: string
  frequency: string
  cleaning_method: string
  assigned_personnel_id: string
  estimated_minutes: string
  requires_shutdown: boolean
  requires_loto: boolean
  confined_space: boolean
  ppe: string
  tools: string
  chemical_ids: string[]
  food_contact: boolean
  allergen_concern: boolean
  dust_hazard: boolean
  verification_required: boolean
  verification_method: string
  next_due_at: string
  status: string
}

const list = (value: string) =>
  String(value || '')
    .split(/[,\n]/)
    .map(item => item.trim())
    .filter(Boolean)
    .slice(0, 30)

export const saveSchedule = async (id: string | null, values: ScheduleValues): Promise<Result> => {
  const who = await sanitationSession()

  if (!who) return { error: NO_RIGHT }
  let locationId = uuidOrNull(values.location_id)

  if (id) {
    const current = isUuid(id) ? await loadSchedule(who.organizationId, id) : null

    if (!current || current.archived_at) return { error: NOT_FOUND }
    locationId = current.location_id
  } else if (uuidOrNull(values.area_id)) {
    const area = await loadArea(who.organizationId, values.area_id)

    if (!area || area.archived_at) return { error: 'That area wasn’t found.' }
    locationId = area.location_id
  }

  if (!covers(who.rights.manage, locationId)) return { error: NO_RIGHT }
  const minutes = String(values.estimated_minutes || '').trim()
  const nextDue = values.next_due_at ? new Date(values.next_due_at) : null

  if (minutes && !/^\d+$/.test(minutes)) return { error: 'Enter the estimated time as a whole number of minutes.' }

  const data = {
    location_id: locationId,
    zone_id: uuidOrNull(values.zone_id),
    area_id: uuidOrNull(values.area_id),
    asset_id: uuidOrNull(values.asset_id),
    loto_procedure_id: uuidOrNull(values.loto_procedure_id),
    title: text(values.title, 300),
    procedure: text(values.procedure, 8000),
    frequency: pick(values.frequency, Object.keys(FREQUENCIES), 'daily'),
    cleaning_method: text(values.cleaning_method, 200),
    assigned_personnel_id: uuidOrNull(values.assigned_personnel_id),
    estimated_minutes: minutes || null,
    requires_shutdown: Boolean(values.requires_shutdown),
    requires_loto: Boolean(values.requires_loto),
    confined_space: Boolean(values.confined_space),
    ppe: list(values.ppe),
    tools: list(values.tools),
    chemical_ids: (values.chemical_ids || []).filter(isUuid).slice(0, 20),
    food_contact: Boolean(values.food_contact),
    allergen_concern: Boolean(values.allergen_concern),
    dust_hazard: Boolean(values.dust_hazard),
    verification_required: Boolean(values.verification_required),
    verification_method: pick(values.verification_method, Object.keys(VERIFICATION_METHODS), 'visual'),
    next_due_at: nextDue && !Number.isNaN(nextDue.getTime()) ? nextDue.toISOString() : null,
    status: values.status === 'paused' ? 'paused' : 'active'
  }

  const result = await sanitationRpc('forge_sanitation_schedule_save', { ...actor(who), p_id: id, p_data: data }, 'Unable to save the schedule entry.')

  if (result.error) return { error: result.error }
  await audit(who, id ? 'sanitation_schedule.updated' : 'sanitation_schedule.created', 'forge_sanitation_schedules', result.data as string, data)
  refresh()

  return { id: result.data as string, message: id ? 'Schedule entry saved.' : 'Added to the master sanitation schedule.' }
}

export const archiveSchedule = async (id: string): Promise<Result> => {
  const who = await sanitationSession()
  const current = who && isUuid(id) ? await loadSchedule(who.organizationId, id) : null

  if (!who || !current || current.archived_at) return { error: NOT_FOUND }
  if (!covers(who.rights.manage, current.location_id)) return { error: NO_RIGHT }
  const result = await sanitationRpc('forge_sanitation_schedule_archive', { ...actor(who), p_id: id }, 'Unable to archive the schedule entry.')

  if (result.error) return { error: result.error }
  await audit(who, 'sanitation_schedule.archived', 'forge_sanitation_schedules', id, null)
  refresh()

  return { message: 'Taken off the schedule. Tasks not yet started were cancelled.' }
}

/** Makes the due cleaning tasks now, at the locations the person manages (the hourly run does the same everywhere). */
export const generateDueTasks = async (): Promise<Result> => {
  const who = await sanitationSession()

  if (!who || !who.rights.manage) return { error: NO_RIGHT }

  const result = await sanitationRpc(
    'forge_sanitation_generate_due',
    { ...actor(who), p_location_ids: who.rights.manage.locations, p_now: new Date().toISOString() },
    'Unable to make the due tasks.'
  )

  if (result.error) return { error: result.error }
  const tasks = (result.data || []) as Parameters<typeof noticeNewTasks>[0]

  await noticeNewTasks(tasks, who.userId)
  refresh()

  return { message: tasks.length ? `${tasks.length} cleaning task${tasks.length === 1 ? '' : 's'} made.` : 'Nothing new is due.' }
}

// ---------------------------------------------------------------------------
// Port slice 30b: cleaning tasks
// ---------------------------------------------------------------------------

export type TaskValues = {
  schedule_id: string
  location_id: string
  area_id: string
  title: string
  procedure: string
  due_at: string
  assigned_personnel_id: string
  requires_loto: boolean
  food_contact: boolean
  verification_required: boolean
  verification_method: string
}

/** A one-off task, or one from a schedule entry ahead of its time. */
export const createTask = async (values: TaskValues): Promise<Result> => {
  const who = await sanitationSession()

  if (!who) return { error: NO_RIGHT }
  let locationId = uuidOrNull(values.location_id)
  const scheduleId = uuidOrNull(values.schedule_id)

  if (scheduleId) {
    const schedule = await loadSchedule(who.organizationId, scheduleId)

    if (!schedule || schedule.archived_at) return { error: NOT_FOUND }
    locationId = schedule.location_id
  } else if (uuidOrNull(values.area_id)) {
    const area = await loadArea(who.organizationId, values.area_id)

    if (!area || area.archived_at) return { error: 'That area wasn’t found.' }
    locationId = area.location_id
  }

  if (!covers(who.rights.manage, locationId)) return { error: NO_RIGHT }
  const due = values.due_at ? new Date(values.due_at) : null

  const data = {
    schedule_id: scheduleId,
    location_id: locationId,
    area_id: uuidOrNull(values.area_id),
    title: text(values.title, 300),
    procedure: text(values.procedure, 8000),
    due_at: due && !Number.isNaN(due.getTime()) ? due.toISOString() : null,
    assigned_personnel_id: uuidOrNull(values.assigned_personnel_id),
    requires_loto: Boolean(values.requires_loto),
    food_contact: Boolean(values.food_contact),
    verification_required: values.verification_required !== false,
    verification_method: pick(values.verification_method, Object.keys(VERIFICATION_METHODS), 'visual')
  }

  const result = await sanitationRpc('forge_sanitation_task_create', { ...actor(who), p_data: data }, 'Unable to create the task.')

  if (result.error) return { error: result.error }
  const task = await loadTask(who.organizationId, result.data as string)

  await audit(who, 'sanitation_task.created', 'forge_sanitation_tasks', result.data as string, data)
  if (task) await noticeNewTasks([{ ...task, organization_id: who.organizationId }], who.userId)
  refresh()

  return { id: result.data as string, message: `Cleaning task ${task?.task_number || ''} created.` }
}

const taskFor = async (who: SanitationSession, id: string) => (isUuid(id) ? await loadTask(who.organizationId, id) : null)

export const startCleaning = async (id: string, lotoConfirmed: boolean): Promise<Result> => {
  const who = await sanitationSession()
  const task = who ? await taskFor(who, id) : null

  if (!who || !task) return { error: NOT_FOUND }
  if (!rightsAt(who.rights, task.location_id).clean) return { error: NO_RIGHT }
  if (!canStartTask(task.status)) return { error: 'This task can’t be started now.' }
  const result = await sanitationRpc('forge_sanitation_task_start', { ...actor(who), p_task_id: id, p_loto_confirmed: Boolean(lotoConfirmed) }, 'Unable to start the task.')

  if (result.error) return { error: result.error }
  await audit(who, 'sanitation_task.started', 'forge_sanitation_tasks', id, { loto_confirmed: Boolean(lotoConfirmed) })
  refresh()

  return { message: task.status === 'reclean_required' ? 'Reclean started.' : 'Cleaning started.' }
}

export type CompleteValues = {
  chemicals_used: { id: string; concentration: string }[]
  before_photos: string[]
  after_photos: string[]
  issues_found: string
  notes: string
  signature: Signature
}

export const completeCleaning = async (id: string, values: CompleteValues): Promise<Result> => {
  const who = await sanitationSession()
  const task = who ? await taskFor(who, id) : null

  if (!who || !task) return { error: NOT_FOUND }
  if (!rightsAt(who.rights, task.location_id).clean) return { error: NO_RIGHT }
  const prefix = `${who.organizationId}/tasks/${task.id}/`
  const photos = (paths: string[]) => (paths || []).filter(path => typeof path === 'string' && path.startsWith(prefix) && !path.includes('..')).slice(0, 10)

  const data = {
    chemicals_used: (values.chemicals_used || []).filter(item => isUuid(item?.id)).slice(0, 20).map(item => ({ id: item.id, concentration: text(item.concentration, 120) })),
    before_photos: photos(values.before_photos),
    after_photos: photos(values.after_photos),
    issues_found: text(values.issues_found, 4000),
    notes: text(values.notes, 4000),
    signature: values.signature
  }

  const result = await sanitationRpc('forge_sanitation_task_complete', { ...actor(who), p_task_id: id, p_data: data }, 'Unable to complete the task.')

  if (result.error) return { error: result.error }
  await audit(who, 'sanitation_task.completed', 'forge_sanitation_tasks', id, { ...data, signature: { kind: values.signature?.kind, name: values.signature?.name } })
  refresh()

  return { message: result.data === 'closed' ? 'Cleaning done and closed.' : 'Cleaning done. It now waits for verification.' }
}

export const cancelCleaning = async (id: string, reason: string): Promise<Result> => {
  const who = await sanitationSession()
  const task = who ? await taskFor(who, id) : null

  if (!who || !task) return { error: NOT_FOUND }
  if (!rightsAt(who.rights, task.location_id).manage) return { error: NO_RIGHT }
  if (!canCancelTask(task.status)) return { error: 'Only a task not yet completed can be cancelled.' }
  const result = await sanitationRpc('forge_sanitation_task_cancel', { ...actor(who), p_task_id: id, p_reason: text(reason, 500) }, 'Unable to cancel the task.')

  if (result.error) return { error: result.error }
  await audit(who, 'sanitation_task.cancelled', 'forge_sanitation_tasks', id, { reason: text(reason, 500) })
  refresh()

  return { message: 'Task cancelled.' }
}

export const assignCleaning = async (id: string, personnelId: string, dueAt: string): Promise<Result> => {
  const who = await sanitationSession()
  const task = who ? await taskFor(who, id) : null

  if (!who || !task) return { error: NOT_FOUND }
  if (!rightsAt(who.rights, task.location_id).manage) return { error: NO_RIGHT }
  const due = dueAt ? new Date(dueAt) : null

  const result = await sanitationRpc(
    'forge_sanitation_task_assign',
    { ...actor(who), p_task_id: id, p_personnel_id: uuidOrNull(personnelId), p_due_at: due && !Number.isNaN(due.getTime()) ? due.toISOString() : null },
    'Unable to change the assignment.'
  )

  if (result.error) return { error: result.error }
  await audit(who, 'sanitation_task.assigned', 'forge_sanitation_tasks', id, { personnel_id: uuidOrNull(personnelId), due_at: dueAt || null })
  if (uuidOrNull(personnelId) && personnelId !== task.assigned_personnel_id)
    await noticeNewTasks([{ ...task, organization_id: who.organizationId, assigned_personnel_id: personnelId }], who.userId)
  refresh()

  return { message: 'Assignment saved.' }
}

export type VerifyValues = {
  method: string
  result: string
  atp_rlu: string
  notes: string
  photos: string[]
  signature: Signature
  finding_severity: string
}

export const verifyCleaning = async (id: string, values: VerifyValues): Promise<Result> => {
  const who = await sanitationSession()
  const task = who ? await taskFor(who, id) : null

  if (!who || !task) return { error: NOT_FOUND }
  if (!rightsAt(who.rights, task.location_id).verify) return { error: NO_RIGHT }
  const rlu = String(values.atp_rlu || '').trim()

  if (rlu && !(Number(rlu) >= 0)) return { error: 'Enter the ATP reading as a number of 0 or more.' }
  const prefix = `${who.organizationId}/tasks/${task.id}/`
  const severity = values.result === 'fail' && ['critical', 'major', 'minor', 'observation'].includes(values.finding_severity) ? values.finding_severity : null

  const data = {
    method: pick(values.method, Object.keys(VERIFICATION_METHODS), 'visual'),
    result: values.result === 'pass' ? 'pass' : values.result === 'fail' ? 'fail' : null,
    atp_rlu: rlu || null,
    notes: text(values.notes, 4000),
    photos: (values.photos || []).filter(path => typeof path === 'string' && path.startsWith(prefix) && !path.includes('..')).slice(0, 10),
    signature: values.signature,
    finding: severity ? { severity } : null
  }

  const result = await sanitationRpc('forge_sanitation_verify', { ...actor(who), p_task_id: id, p_data: data }, 'Unable to record the verification.')

  if (result.error) return { error: result.error }
  const saved = result.data as { id: string; status: string; finding_id: string | null; finding_number: string | null; completed_by: string | null; task_number: string }

  await audit(who, 'sanitation_task.verified', 'forge_sanitation_tasks', id, { ...data, signature: { kind: values.signature?.kind, name: values.signature?.name } })
  const warning = saved.finding_id ? await followUpFindings(who, [saved.finding_id], `verification of ${saved.task_number}`) : undefined

  if (saved.status === 'reclean_required' && saved.completed_by && saved.completed_by !== who.userId)
    await queueSanitationNotice({
      organizationId: who.organizationId,
      eventType: 'reclean_required',
      resource: { type: 'sanitation_task', id },
      notice: { title: `Reclean needed: ${saved.task_number}`, body: `${task.title} failed verification: ${data.notes || ''}`, link: `/sanitation/tasks/${id}` },
      recipients: [saved.completed_by],
      actorUserId: who.userId
    })
  refresh()

  return {
    message: saved.status === 'verified' ? 'Verified.' : `Sent back for a reclean${saved.finding_number ? `; finding ${saved.finding_number} recorded` : ''}.`,
    warning
  }
}

// ---------------------------------------------------------------------------
// Port slice 30b: compressed-air cleaning requests
// ---------------------------------------------------------------------------

export type AirValues = {
  location_id: string
  area_id: string
  area_description: string
  reason: string
  planned_at: string
} & Record<(typeof AIR_CHECKS)[number]['key'], boolean>

export const requestAir = async (values: AirValues): Promise<Result> => {
  const who = await sanitationSession()

  if (!who) return { error: NO_RIGHT }
  let locationId = uuidOrNull(values.location_id)

  if (uuidOrNull(values.area_id)) {
    const area = await loadArea(who.organizationId, values.area_id)

    if (!area || area.archived_at) return { error: 'That area wasn’t found.' }
    locationId = area.location_id
  }

  if (!covers(who.rights.clean, locationId) && !covers(who.rights.manage, locationId)) return { error: NO_RIGHT }
  const planned = values.planned_at ? new Date(values.planned_at) : null

  const data = {
    location_id: locationId,
    area_id: uuidOrNull(values.area_id),
    area_description: text(values.area_description, 500),
    reason: text(values.reason, 4000),
    planned_at: planned && !Number.isNaN(planned.getTime()) ? planned.toISOString() : null,
    ...Object.fromEntries(AIR_CHECKS.map(check => [check.key, Boolean(values[check.key])]))
  }

  const result = await sanitationRpc('forge_sanitation_air_request', { ...actor(who), p_data: data }, 'Unable to send the request.')

  if (result.error) return { error: result.error }
  const saved = result.data as { id: string; request_number: string; location_id: string }

  await audit(who, 'sanitation_air.requested', 'forge_sanitation_air_requests', saved.id, data)
  await notifyManagers(who, saved.location_id, 'air_requested', { type: 'sanitation_air_request', id: saved.id }, {
    title: `Compressed-air cleaning request ${saved.request_number}`,
    body: `${data.area_description || 'An area'} needs approval before compressed air is used.`,
    link: `/sanitation/air/${saved.id}`
  })
  refresh()

  return { id: saved.id, message: `Request ${saved.request_number} sent for approval.` }
}

export type AirMove = 'approve' | 'deny' | 'complete' | 'verify' | 'cancel'

export const moveAir = async (id: string, action: AirMove, values: { note: string } & Partial<AirValues>): Promise<Result> => {
  const who = await sanitationSession()
  const request = who && isUuid(id) ? await loadAirRequest(who.organizationId, id) : null

  if (!who || !request) return { error: NOT_FOUND }
  const rights = rightsAt(who.rights, request.location_id)

  const allowed =
    action === 'complete' ? rights.clean || rights.manage : action === 'verify' ? rights.verify || rights.manage : action === 'cancel' ? rights.manage || request.requested_by === who.userId : rights.manage

  if (!allowed) return { error: NO_RIGHT }
  const checks = Object.fromEntries(AIR_CHECKS.map(check => [check.key, Boolean(values[check.key]) || request[check.key]]))

  if (action === 'approve' && airMissing(checks).length) return { error: 'Confirm before approving: ' + airMissing(checks).join('; ') + '.' }
  const data = { note: text(values.note, 2000), ...checks }
  const result = await sanitationRpc('forge_sanitation_air_move', { ...actor(who), p_id: id, p_action: action, p_data: data }, 'Unable to update the request.')

  if (result.error) return { error: result.error }
  await audit(who, 'sanitation_air.' + action, 'forge_sanitation_air_requests', id, data)

  if ((action === 'approve' || action === 'deny') && request.requested_by && request.requested_by !== who.userId)
    await queueSanitationNotice({
      organizationId: who.organizationId,
      eventType: action === 'approve' ? 'air_approved' : 'air_denied',
      resource: { type: 'sanitation_air_request', id },
      notice: {
        title: `Compressed-air request ${request.request_number} ${action === 'approve' ? 'approved' : 'denied'}`,
        body: action === 'approve' ? 'Keep ignition sources controlled while blowing down.' : `Reason: ${data.note || ''}`,
        link: `/sanitation/air/${id}`
      },
      recipients: [request.requested_by],
      actorUserId: who.userId
    })
  refresh()

  return { message: { approve: 'Approved.', deny: 'Denied.', complete: 'Marked done; the area now needs checking.', verify: 'Area checked.', cancel: 'Cancelled.' }[action] }
}

// ---------------------------------------------------------------------------
// Port slice 30c: spills, concern reports, pest devices and checks, environmental samples
// ---------------------------------------------------------------------------

/** Anyone with a sanitation right beyond viewing at the location can report a spill or a concern. */
const canReport = (who: SanitationSession, locationId: string | null) =>
  covers(who.rights.inspect, locationId) || covers(who.rights.clean, locationId) || covers(who.rights.verify, locationId) || covers(who.rights.manage, locationId)

const ownPhotos = (who: SanitationSession, photos: unknown) =>
  (Array.isArray(photos) ? photos : []).filter(path => typeof path === 'string' && path.startsWith(`${who.organizationId}/reports/${who.userId}/`)).slice(0, 10) as string[]

/** The location for a report: the area's, when one is chosen. Returns an error message instead when the area is gone. */
const placeOf = async (who: SanitationSession, locationId: string, areaId: string) => {
  if (uuidOrNull(areaId)) {
    const area = await loadArea(who.organizationId, areaId)

    if (!area || area.archived_at) return { error: 'That area wasn’t found.' }

    return { locationId: area.location_id as string, areaId: area.id as string }
  }

  return { locationId: uuidOrNull(locationId), areaId: null }
}

const isoOrNull = (value: string | null | undefined) => {
  const date = value ? new Date(value) : null

  return date && !Number.isNaN(date.getTime()) ? date.toISOString() : null
}

export type SpillValues = {
  location_id: string
  area_id: string
  asset_id: string
  exact_location: string
  product: string
  estimated_quantity: string
  cause: string
  slip_fall_hazard: boolean
  dust_hazard: boolean
  contamination_concern: boolean
  pest_concern: boolean
  production_impact: string
  photos: string[]
}

export const reportSpill = async (values: SpillValues): Promise<Result> => {
  const who = await sanitationSession()

  if (!who) return { error: NO_RIGHT }
  const place = await placeOf(who, values.location_id, values.area_id)

  if ('error' in place) return { error: place.error }
  if (!canReport(who, place.locationId)) return { error: "You can't report a spill at that location." }

  const data = {
    location_id: place.locationId,
    area_id: place.areaId,
    asset_id: uuidOrNull(values.asset_id),
    exact_location: text(values.exact_location, 500),
    product: text(values.product, 300),
    estimated_quantity: text(values.estimated_quantity, 120),
    cause: text(values.cause, 4000),
    slip_fall_hazard: Boolean(values.slip_fall_hazard),
    dust_hazard: Boolean(values.dust_hazard),
    contamination_concern: Boolean(values.contamination_concern),
    pest_concern: Boolean(values.pest_concern),
    production_impact: text(values.production_impact, 4000),
    photos: ownPhotos(who, values.photos)
  }

  const result = await sanitationRpc('forge_sanitation_spill_report', { ...actor(who), p_data: data }, 'Unable to report the spill.')

  if (result.error) return { error: result.error }
  const saved = result.data as { id: string; spill_number: string; location_id: string }

  await audit(who, 'sanitation_spill.reported', 'forge_sanitation_spills', saved.id, data)
  const hazards = [data.dust_hazard && 'combustible dust', data.contamination_concern && 'possible product contamination', data.slip_fall_hazard && 'slip hazard'].filter(Boolean)

  await notifyManagers(who, saved.location_id, 'spill_reported', { type: 'sanitation_spill', id: saved.id }, {
    title: `Spill ${saved.spill_number}: ${data.product}`,
    body: `${data.estimated_quantity ? data.estimated_quantity + ' ' : ''}reported${data.exact_location ? ' at ' + data.exact_location : ''}.${hazards.length ? ' Hazards: ' + hazards.join(', ') + '.' : ''}`,
    link: `/sanitation/spills/${saved.id}`
  })
  refresh()

  return { id: saved.id, message: `Spill ${saved.spill_number} reported.` }
}

export const moveSpill = async (id: string, move: SpillMove, note: string): Promise<Result> => {
  const who = await sanitationSession()
  const spill = who && isUuid(id) ? await loadSpill(who.organizationId, id) : null

  if (!who || !spill) return { error: NOT_FOUND }
  if (!spillMoves(spill.status).includes(move)) return { error: 'That step isn’t available for this spill.' }
  const right = spillMoveRight(move)
  const rights = rightsAt(who.rights, spill.location_id)

  if (!(right === 'clean' ? rights.clean || rights.verify || rights.manage : rights.verify || rights.manage)) return { error: NO_RIGHT }
  const result = await sanitationRpc('forge_sanitation_spill_move', { ...actor(who), p_id: id, p_action: move, p_note: text(note, 2000) }, 'Unable to update the spill.')

  if (result.error) return { error: result.error }
  await audit(who, 'sanitation_spill.' + move, 'forge_sanitation_spills', id, { note: text(note, 2000) })
  refresh()

  return { message: { start: 'Clean-up started.', cleaned: 'Marked cleaned; it now needs verifying.', verify: 'Clean-up verified.', close: 'Spill closed.' }[move] }
}

export const spillFinding = async (id: string, severity: string): Promise<Result> => {
  const who = await sanitationSession()
  const spill = who && isUuid(id) ? await loadSpill(who.organizationId, id) : null

  if (!who || !spill) return { error: NOT_FOUND }
  if (!rightsAt(who.rights, spill.location_id).inspect) return { error: NO_RIGHT }
  const level = pick(severity, Object.keys(SEVERITY_LABELS), 'major')
  const result = await sanitationRpc('forge_sanitation_spill_finding', { ...actor(who), p_id: id, p_severity: level }, 'Unable to record the finding.')

  if (result.error) return { error: result.error }
  const saved = result.data as { id: string; finding_number: string }

  await audit(who, 'sanitation_spill.finding', 'forge_sanitation_spills', id, { finding_id: saved.id, severity: level })
  const warning = await followUpFindings(who, [saved.id], `spill ${spill.spill_number}`)

  refresh()

  return { id: saved.id, message: `Finding ${saved.finding_number} recorded.`, warning }
}

export type ConcernValues = { location_id: string; area_id: string; concern_type: string; description: string; photos: string[] }

export const reportConcern = async (values: ConcernValues): Promise<Result> => {
  const who = await sanitationSession()

  if (!who) return { error: NO_RIGHT }
  const place = await placeOf(who, values.location_id, values.area_id)

  if ('error' in place) return { error: place.error }
  if (!canReport(who, place.locationId)) return { error: "You can't report a concern at that location." }

  const data = {
    location_id: place.locationId,
    area_id: place.areaId,
    concern_type: pick(values.concern_type, Object.keys(CONCERN_TYPES), 'other'),
    description: text(values.description, 4000),
    photos: ownPhotos(who, values.photos)
  }

  const result = await sanitationRpc('forge_sanitation_concern_report', { ...actor(who), p_data: data }, 'Unable to report the concern.')

  if (result.error) return { error: result.error }
  const saved = result.data as { id: string; concern_number: string; location_id: string }

  await audit(who, 'sanitation_concern.reported', 'forge_sanitation_concerns', saved.id, data)
  await notifyManagers(who, saved.location_id, 'concern_reported', { type: 'sanitation_concern', id: saved.id }, {
    title: `Sanitation concern ${saved.concern_number}: ${CONCERN_TYPES[data.concern_type as keyof typeof CONCERN_TYPES]}`,
    body: (data.description || '').slice(0, 300),
    link: `/sanitation/concerns/${saved.id}`
  })
  refresh()

  return { id: saved.id, message: `Concern ${saved.concern_number} reported. Thank you.` }
}

export const moveConcern = async (id: string, action: 'review' | 'resolve' | 'dismiss' | 'convert', note: string, severity: string): Promise<Result> => {
  const who = await sanitationSession()
  const concern = who && isUuid(id) ? await loadConcern(who.organizationId, id) : null

  if (!who || !concern) return { error: NOT_FOUND }
  if (!rightsAt(who.rights, concern.location_id).inspect) return { error: NO_RIGHT }
  if (!concernMoves(concern.status).includes(action)) return { error: 'This concern has already been dealt with.' }
  const level = action === 'convert' ? pick(severity, Object.keys(SEVERITY_LABELS), 'minor') : null

  const result = await sanitationRpc(
    'forge_sanitation_concern_move',
    { ...actor(who), p_id: id, p_action: action, p_note: text(note, 2000), p_severity: level },
    'Unable to update the concern.'
  )

  if (result.error) return { error: result.error }
  await audit(who, 'sanitation_concern.' + action, 'forge_sanitation_concerns', id, { note: text(note, 2000), severity: level })
  let warning: string | undefined
  const saved = result.data as { id?: string; finding_number?: string }

  if (action === 'convert' && saved?.id) warning = await followUpFindings(who, [saved.id], `concern ${concern.concern_number}`)

  if (action !== 'review' && concern.reported_by && concern.reported_by !== who.userId)
    await queueSanitationNotice({
      organizationId: who.organizationId,
      eventType: 'concern_closed',
      resource: { type: 'sanitation_concern', id },
      notice: {
        title: `Your sanitation concern ${concern.concern_number} was ${action === 'convert' ? 'recorded as a finding' : action === 'resolve' ? 'resolved' : 'reviewed and dismissed'}`,
        body: text(note, 2000) || '',
        link: `/sanitation/concerns/${id}`
      },
      recipients: [concern.reported_by],
      actorUserId: who.userId
    })
  refresh()

  return {
    id: saved?.id,
    message: { review: 'Marked in review.', resolve: 'Resolved.', dismiss: 'Dismissed.', convert: `Finding ${saved?.finding_number || ''} recorded.` }[action],
    warning
  }
}

export type PestDeviceValues = {
  location_id: string
  zone_id: string
  area_id: string
  device_number: string
  device_type: string
  target_pest: string
  placement: string
  vendor: string
  service_frequency: string
  next_check_at: string
  status: string
  notes: string
}

export const savePestDevice = async (id: string | null, values: PestDeviceValues): Promise<Result> => {
  const who = await sanitationSession()

  if (!who) return { error: NO_RIGHT }
  let locationId: string | null

  if (id) {
    const device = isUuid(id) ? await loadPestDevice(who.organizationId, id) : null

    if (!device || device.archived_at) return { error: NOT_FOUND }
    locationId = device.location_id
  } else {
    const place = await placeOf(who, values.location_id, values.area_id)

    if ('error' in place) return { error: place.error }
    locationId = place.locationId
  }

  if (!covers(who.rights.manage, locationId)) return { error: NO_RIGHT }

  const data = {
    location_id: locationId,
    zone_id: uuidOrNull(values.zone_id),
    area_id: uuidOrNull(values.area_id),
    device_number: text(values.device_number, 40),
    device_type: values.device_type,
    target_pest: values.target_pest,
    placement: text(values.placement, 300),
    vendor: text(values.vendor, 200),
    service_frequency: values.service_frequency,
    next_check_at: isoOrNull(values.next_check_at),
    status: values.status === 'inactive' ? 'inactive' : 'active',
    notes: text(values.notes, 2000)
  }

  const result = await sanitationRpc('forge_sanitation_pest_device_save', { ...actor(who), p_id: id, p_data: data }, 'Unable to save the device.')

  if (result.error) return { error: result.error }
  const savedId = result.data as string

  await audit(who, id ? 'sanitation_pest_device.updated' : 'sanitation_pest_device.created', 'forge_sanitation_pest_devices', savedId, data)
  refresh()

  return { id: savedId, message: id ? 'Device saved.' : 'Device added.' }
}

export const archivePestDevice = async (id: string): Promise<Result> => {
  const who = await sanitationSession()
  const device = who && isUuid(id) ? await loadPestDevice(who.organizationId, id) : null

  if (!who || !device) return { error: NOT_FOUND }
  if (!covers(who.rights.manage, device.location_id)) return { error: NO_RIGHT }
  const result = await sanitationRpc('forge_sanitation_pest_device_archive', { ...actor(who), p_id: id }, 'Unable to remove the device.')

  if (result.error) return { error: result.error }
  await audit(who, 'sanitation_pest_device.archived', 'forge_sanitation_pest_devices', id, null)
  refresh()

  return { message: `Device ${device.device_number} removed.` }
}

export type PestCheckValues = {
  device_id: string
  location_id: string
  area_id: string
  activity_level: string
  pest_category: string
  species: string
  number_observed: string
  evidence: string
  droppings: boolean
  nesting: boolean
  entry_point: string
  product_exposure: boolean
  service_performed: string
  observed_at: string
  photos: string[]
}

export const recordPestCheck = async (values: PestCheckValues): Promise<Result> => {
  const who = await sanitationSession()

  if (!who) return { error: NO_RIGHT }
  let locationId: string | null
  let areaId: string | null = null
  const deviceId = uuidOrNull(values.device_id)

  if (deviceId) {
    const device = await loadPestDevice(who.organizationId, deviceId)

    if (!device || device.archived_at) return { error: 'That pest device wasn’t found.' }
    locationId = device.location_id
  } else {
    const place = await placeOf(who, values.location_id, values.area_id)

    if ('error' in place) return { error: place.error }
    locationId = place.locationId
    areaId = place.areaId
  }

  if (!covers(who.rights.inspect, locationId)) return { error: "You can't record pest checks at that location." }
  const count = String(values.number_observed ?? '').trim()

  if (count !== '' && (!/^\d+$/.test(count) || Number(count) > 100000)) return { error: 'Enter the number seen as a whole number.' }

  const data = {
    device_id: deviceId,
    location_id: locationId,
    area_id: areaId,
    activity_level: values.activity_level,
    pest_category: values.activity_level === 'none' ? null : values.pest_category || null,
    species: text(values.species, 120),
    number_observed: count === '' ? null : Number(count),
    evidence: text(values.evidence, 4000),
    droppings: Boolean(values.droppings),
    nesting: Boolean(values.nesting),
    entry_point: text(values.entry_point, 300),
    product_exposure: Boolean(values.product_exposure),
    service_performed: text(values.service_performed, 2000),
    observed_at: isoOrNull(values.observed_at),
    photos: ownPhotos(who, values.photos)
  }

  const result = await sanitationRpc('forge_sanitation_pest_check', { ...actor(who), p_data: data }, 'Unable to record the check.')

  if (result.error) return { error: result.error }
  const saved = result.data as { id: string; finding_id: string | null; finding_number: string | null; severity: string | null }

  await audit(who, 'sanitation_pest_check.recorded', 'forge_sanitation_pest_checks', saved.id, { ...data, finding_id: saved.finding_id })
  const warning = saved.finding_id ? await followUpFindings(who, [saved.finding_id], 'pest check') : undefined

  refresh()

  return {
    id: saved.id,
    message: saved.finding_number
      ? `Check recorded. ${SEVERITY_LABELS[saved.severity as Severity]} finding ${saved.finding_number} was opened.`
      : 'Check recorded.',
    warning
  }
}

export type SampleValues = {
  location_id: string
  zone_id: string
  area_id: string
  sample_point: string
  sample_type: string
  test_name: string
  laboratory: string
  lot_batch: string
  collected_at: string
  notes: string
}

export const collectSample = async (values: SampleValues): Promise<Result> => {
  const who = await sanitationSession()

  if (!who) return { error: NO_RIGHT }
  const place = await placeOf(who, values.location_id, values.area_id)

  if ('error' in place) return { error: place.error }
  if (!covers(who.rights.inspect, place.locationId)) return { error: "You can't record samples at that location." }

  const data = {
    location_id: place.locationId,
    zone_id: uuidOrNull(values.zone_id),
    area_id: place.areaId,
    sample_point: text(values.sample_point, 300),
    sample_type: values.sample_type,
    test_name: text(values.test_name, 200),
    laboratory: text(values.laboratory, 200),
    lot_batch: text(values.lot_batch, 120),
    collected_at: isoOrNull(values.collected_at),
    notes: text(values.notes, 2000)
  }

  const result = await sanitationRpc('forge_sanitation_sample_collect', { ...actor(who), p_data: data }, 'Unable to record the sample.')

  if (result.error) return { error: result.error }
  const saved = result.data as { id: string; sample_number: string }

  await audit(who, 'sanitation_sample.collected', 'forge_sanitation_samples', saved.id, data)
  refresh()

  return { id: saved.id, message: `Sample ${saved.sample_number} recorded. Enter the result when it comes back.` }
}

export type SampleResultValues = { outcome: string; result: string; result_units: string; detection_limit: string; notes: string; severity: string; photos: string[] }

export const recordSampleResult = async (id: string, values: SampleResultValues): Promise<Result> => {
  const who = await sanitationSession()
  const sample = who && isUuid(id) ? await loadSample(who.organizationId, id) : null

  if (!who || !sample) return { error: NOT_FOUND }
  if (!rightsAt(who.rights, sample.location_id).inspect) return { error: NO_RIGHT }

  const data = {
    outcome: values.outcome,
    result: text(values.result, 200),
    result_units: text(values.result_units, 64),
    detection_limit: text(values.detection_limit, 64),
    notes: text(values.notes, 2000),
    severity: values.outcome === 'failed' && values.severity ? pick(values.severity, Object.keys(SEVERITY_LABELS), 'major') : null,
    photos: ownPhotos(who, values.photos)
  }

  const result = await sanitationRpc('forge_sanitation_sample_result', { ...actor(who), p_id: id, p_data: data }, 'Unable to record the result.')

  if (result.error) return { error: result.error }
  const saved = result.data as { status: string; finding_id: string | null; finding_number: string | null; severity: string | null }

  await audit(who, 'sanitation_sample.' + saved.status, 'forge_sanitation_samples', id, { ...data, finding_id: saved.finding_id })
  let warning = saved.finding_id ? await followUpFindings(who, [saved.finding_id], `sample ${sample.sample_number}`) : undefined

  // Critical findings already notify managers through followUpFindings.
  if (saved.status === 'failed' && saved.severity !== 'critical') {
    const unsent = await notifyManagers(who, sample.location_id, 'sample_failed', { type: 'sanitation_sample', id }, {
      title: `Environmental sample failed: ${sample.sample_number}`,
      body: `${sample.sample_point}: ${data.result}${data.result_units ? ' ' + data.result_units : ''}. Finding ${saved.finding_number} was opened.`,
      link: `/sanitation/samples/${id}`
    })

    warning = [warning, unsent].filter(Boolean).join(' ') || undefined
  }

  refresh()

  return {
    message:
      saved.status === 'failed'
        ? `Failed. ${SEVERITY_LABELS[saved.severity as Severity]} finding ${saved.finding_number} was opened.`
        : saved.status === 'passed'
          ? 'Passed.'
          : 'Sample cancelled.',
    warning
  }
}

/**
 * A QR sticker for a sanitation area or pest device (port slice 30c). Scanning opens the scan menu, whose sanitation
 * actions need a sign-in, so the code is signed-in only. Made by whoever manages sanitation at the location.
 */
export const createSanitationQr = async (targetType: 'sanitation_area' | 'pest_device', targetId: string): Promise<Result> => {
  const who = await sanitationSession()

  if (!who || !isUuid(targetId) || (targetType !== 'sanitation_area' && targetType !== 'pest_device')) return { error: NO_RIGHT }

  const target =
    targetType === 'sanitation_area'
      ? await loadArea(who.organizationId, targetId).then(area => (area && !area.archived_at ? { location_id: area.location_id as string, name: area.name as string } : null))
      : await loadPestDevice(who.organizationId, targetId).then(device =>
          device && !device.archived_at ? { location_id: device.location_id, name: `Pest device ${device.device_number}` } : null
        )

  if (!target) return { error: NOT_FOUND }
  if (!covers(who.rights.manage, target.location_id)) return { error: NO_RIGHT }
  const supabase = createServiceRoleClient() as any
  const { data: qrNumber, error: numberError } = await supabase.rpc('next_forge_qr_number', { p_organization_id: who.organizationId })

  if (numberError || !qrNumber) return { error: 'The QR code could not be numbered.' }

  const { data: qr, error } = await supabase
    .from('forge_qr_codes')
    .insert({
      organization_id: who.organizationId,
      qr_number: qrNumber,
      name: `Sanitation: ${target.name}`.slice(0, 200),
      status: 'active',
      target_type: targetType,
      target_id: targetId,
      default_action: 'scan_menu',
      access_mode: 'signed_in',
      action_config: { reportIssue: false, markOutOfService: false, returnToService: false, history: false, lotoView: false },
      created_by: who.userId,
      updated_by: who.userId
    })
    .select('id, qr_number')
    .single()

  if (error || !qr) return { error: 'The QR code could not be made.' }
  await supabase.from('forge_creator_audit_log').insert({
    actor_user_id: who.userId,
    organization_id: who.organizationId,
    action: 'qr.created',
    entity_type: 'managed_qr_code',
    entity_id: qr.id,
    before_value: null,
    after_value: { target_type: targetType, target_id: targetId, access_mode: 'signed_in' }
  })
  refresh()
  revalidatePath('/qr')

  return { id: qr.id, message: `QR code ${qr.qr_number} made.` }
}
