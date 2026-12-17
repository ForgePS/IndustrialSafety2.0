'use server'

import { revalidatePath } from 'next/cache'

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
import { queueSanitationNotice, sanitationManagersAt } from '@/lib/forgeSanitationNotify'
import {
  AREA_TYPES,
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
import type { FindingStatus, Severity } from '@/lib/forgeSanitationRules'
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

const notifyManagers = async (who: SanitationSession, locationId: string, eventType: string, resource: { type: string; id: string }, notice: { title: string; body: string; link: string }) => {
  const recipients = (await sanitationManagersAt(who.organizationId, locationId)).filter(id => id !== who.userId)

  await queueSanitationNotice({ organizationId: who.organizationId, eventType, resource, notice, recipients, actorUserId: who.userId })
}

/** Corrective actions for new findings, and a notice for critical ones. Returns a warning if any CAPA failed. */
const followUpFindings = async (who: SanitationSession, ids: string[], source: string) => {
  const problems: string[] = []

  for (const id of ids) {
    const finding = await loadFinding(who.organizationId, id)

    if (!finding) continue
    const problem = await openCapa(who, finding)

    if (problem) problems.push(`${finding.finding_number}: ${problem}`)
    if (finding.severity === 'critical')
      await notifyManagers(who, finding.location_id, 'sanitation.critical_finding', { type: 'sanitation_finding', id: finding.id }, {
        title: `Critical sanitation finding ${finding.finding_number}`,
        body: `${finding.title}${finding.stop_work ? ' Stop work and hold product until it is corrected.' : ''} (${source})`,
        link: `/sanitation/findings/${finding.id}`
      })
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
      warning = (await openCapa(who, finding)) || undefined
      await notifyManagers(who, finding.location_id, 'sanitation.dust_alert', { type: 'sanitation_dust', id: saved.id }, {
        title: `Dust over the action level: ${saved.measurement_number}`,
        body: `${finding.description || ''} Finding ${finding.finding_number} and a corrective action were opened. Clean the area and measure again.`,
        link: `/sanitation/findings/${finding.id}`
      })
    }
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
