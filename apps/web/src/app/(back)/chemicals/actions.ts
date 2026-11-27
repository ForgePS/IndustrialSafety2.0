'use server'

import { revalidatePath } from 'next/cache'
import { createServiceRoleClient } from '@repo/supabase/server'

import { writeForgeAudit } from '@/lib/forgeAudit'
import { createCapaForSource } from '@/lib/forgeCapaCreate'
import {
  CHEMICAL_KEYS,
  chemicalRights,
  chemicalRpc,
  companyWide,
  covers,
  loadChemical,
  loadContainer,
  loadExposure
} from '@/lib/forgeChemicalAccess'
import type { ReviewDecision } from '@/lib/forgeChemicalRules'
import {
  chemicalProblems,
  chemicalSettingsProblems,
  containerProblems,
  CONTAINER_TYPES,
  exposureProblems,
  EXPOSURE_UNITS,
  HAZARD_CLASSES,
  isUuid,
  LIMIT_TYPES,
  NFPA_SPECIALS,
  PHYSICAL_STATES,
  PICTOGRAMS,
  PPE_OPTIONS,
  reportingProblems,
  SIGNAL_WORDS,
  STORAGE_TYPES,
  todayIn,
  UNITS
} from '@/lib/forgeChemicalRules'
import { mayAddSds } from '@/lib/forgeChemicalServer'
import { tenantPermissionOrNull } from '@/lib/forgeLotoServer'
import type { CapaValues } from './shared'
import { cleanCapaValues, dateOrNull, list, text, uuidList } from './shared'

/**
 * Port slice 22: chemical catalog, review, SDS, container, exposure, corrective action and settings actions. Every
 * action finds the signed-in person's rights again and checks them (and the location, for containers and exposure
 * samples), whatever the page showed. Writes go through the database workflow functions, whose errors are plain
 * language and shown as-is.
 */

type Result = { error?: string; message?: string; id?: string }

const db = () => createServiceRoleClient() as any

const NO_RIGHT = 'You do not have permission to do that.'
const NOT_FOUND = "That chemical wasn't found."
const NO_COMPANY = 'Only someone who manages chemical safety for the whole company can change these settings.'

/** The signed-in person and their chemical rights, or null. */
const signedIn = async () => {
  for (const key of Object.values(CHEMICAL_KEYS)) {
    const context = await tenantPermissionOrNull(key)

    if (!context) continue
    const organizationId = context.activeOrganization.id as string
    const userId = context.user.id as string
    const rights = await chemicalRights(organizationId, userId, context.access)

    return { organizationId, userId, rights }
  }

  return null
}

type Who = NonNullable<Awaited<ReturnType<typeof signedIn>>>

const audit = (who: Who, action: string, entityType: string, entityId: string, afterValue: Record<string, unknown> | null, beforeValue: Record<string, unknown> | null = null) =>
  writeForgeAudit({ actorUserId: who.userId, organizationId: who.organizationId, action, entityType, entityId, beforeValue, afterValue, reason: null }).catch(() => {})

const refresh = () => revalidatePath('/chemicals', 'layout')

const friendly = (message: string) => (/violates check constraint/.test(message) ? 'Some values are out of range. Check the form and try again.' : message)

const today = async (organizationId: string) => {
  const { data } = await db().from('organizations').select('timezone').eq('id', organizationId).maybeSingle()

  return todayIn((data?.timezone as string) || 'America/Chicago')
}

const loadSettingsRow = async (organizationId: string) => {
  const { data } = await db().from('forge_chemical_settings').select('*').eq('organization_id', organizationId).maybeSingle()

  return data
}

// ---------------------------------------------------------------------------
// Catalog
// ---------------------------------------------------------------------------

export type ChemicalValues = {
  product_name?: string
  manufacturer?: string
  manufacturer_phone?: string
  emergency_phone?: string
  product_code?: string
  synonyms?: string
  intended_use?: string
  physical_state?: string
  signal_word?: string
  pictograms?: string[]
  hazard_classes?: string[]
  flammable_category?: string
  flash_point_f?: string
  corrosive_kind?: string
  hazard_statements?: string
  precautionary_statements?: string
  first_aid?: string
  ppe_required?: string[]
  glove_type?: string
  respirator_type?: string
  nfpa_health?: string
  nfpa_flammability?: string
  nfpa_instability?: string
  nfpa_special?: string
  request_reason?: string
  density_lb_per_gal?: string
  specific_gravity?: string
  ehs?: boolean
  ehs_tpq_lb?: string
  required_course_ids?: string[]
}

export type ComponentValues = {
  name?: string
  cas_number?: string
  percent_min?: string
  percent_max?: string
  osha_pel?: string
  acgih_tlv?: string
  carcinogen?: boolean
}

const nfpa = (value: unknown) => (['0', '1', '2', '3', '4'].includes(String(value ?? '')) ? String(value) : '')

const numberText = (value: unknown) => {
  const raw = String(value ?? '').trim()

  return raw && Number.isFinite(Number(raw)) ? raw : ''
}

/** Clean the browser's values into the shape forge_chemical_save takes. */
const cleanChemical = (values: ChemicalValues, components: ComponentValues[]) => {
  const data = {
    product_name: text(values.product_name, 300) || '',
    manufacturer: text(values.manufacturer, 300) || '',
    manufacturer_phone: text(values.manufacturer_phone, 60) || '',
    emergency_phone: text(values.emergency_phone, 60) || '',
    product_code: text(values.product_code, 120) || '',
    synonyms: text(values.synonyms, 1000) || '',
    intended_use: text(values.intended_use, 1000) || '',
    physical_state: values.physical_state && values.physical_state in PHYSICAL_STATES ? values.physical_state : 'liquid',
    signal_word: values.signal_word && values.signal_word in SIGNAL_WORDS ? values.signal_word : 'none',
    pictograms: list(values.pictograms, PICTOGRAMS),
    hazard_classes: list(values.hazard_classes, HAZARD_CLASSES),
    flammable_category: ['1', '2', '3', '4'].includes(String(values.flammable_category ?? '')) ? String(values.flammable_category) : '',
    flash_point_f: numberText(values.flash_point_f),
    corrosive_kind: values.corrosive_kind === 'acid' || values.corrosive_kind === 'base' ? values.corrosive_kind : '',
    hazard_statements: text(values.hazard_statements, 6000) || '',
    precautionary_statements: text(values.precautionary_statements, 6000) || '',
    first_aid: text(values.first_aid, 6000) || '',
    ppe_required: list(values.ppe_required, PPE_OPTIONS),
    glove_type: text(values.glove_type, 300) || '',
    respirator_type: text(values.respirator_type, 300) || '',
    nfpa_health: nfpa(values.nfpa_health),
    nfpa_flammability: nfpa(values.nfpa_flammability),
    nfpa_instability: nfpa(values.nfpa_instability),
    nfpa_special: values.nfpa_special && values.nfpa_special in NFPA_SPECIALS ? values.nfpa_special : '',
    request_reason: text(values.request_reason, 2000) || '',
    density_lb_per_gal: numberText(values.density_lb_per_gal),
    specific_gravity: numberText(values.specific_gravity),
    ehs: values.ehs === true,
    ehs_tpq_lb: numberText(values.ehs_tpq_lb),
    required_course_ids: uuidList(values.required_course_ids).slice(0, 20)
  }

  const rows = (Array.isArray(components) ? components : []).slice(0, 100).map(row => ({
    name: text(row?.name, 300) || '',
    cas_number: text(row?.cas_number, 20) || '',
    percent_min: numberText(row?.percent_min),
    percent_max: numberText(row?.percent_max),
    osha_pel: text(row?.osha_pel, 200) || '',
    acgih_tlv: text(row?.acgih_tlv, 200) || '',
    carcinogen: row?.carcinogen === true
  }))

  const problems = [...chemicalProblems(data, rows), ...reportingProblems(data)]

  return problems.length ? { error: problems[0] } : { data, rows }
}

/** Request (or, with manage, add) a new chemical. */
export const createChemical = async (values: ChemicalValues, components: ComponentValues[]): Promise<Result> => {
  const who = await signedIn()

  if (!who || (!who.rights.request && !who.rights.manage)) return { error: NO_RIGHT }
  const clean = cleanChemical(values, components)

  if ('error' in clean) return { error: clean.error }
  if (!who.rights.manage && !clean.data.request_reason) return { error: 'Say why the chemical is needed and where it will be used.' }

  const saved = await chemicalRpc<string>('forge_chemical_save', {
    p_organization_id: who.organizationId,
    p_actor_user_id: who.userId,
    p_chemical_id: null,
    p_data: clean.data,
    p_components: clean.rows
  })

  if (saved.error) return { error: friendly(saved.error) }
  await audit(who, 'chemical.created', 'forge_chemical', saved.data as string, { product_name: clean.data.product_name })
  refresh()

  return { id: saved.data as string, message: 'Chemical saved.' }
}

/** Edit a chemical: company-wide managers, or the requester while it is still requested. */
export const updateChemical = async (chemicalId: string, values: ChemicalValues, components: ComponentValues[]): Promise<Result> => {
  const who = await signedIn()

  if (!who) return { error: NO_RIGHT }
  const chemical = await loadChemical(who.organizationId, chemicalId)

  if (!chemical) return { error: NOT_FOUND }
  const ownRequest = chemical.status === 'requested' && chemical.requested_by === who.userId && Boolean(who.rights.request)

  if (!companyWide(who.rights.manage) && !ownRequest) return { error: NO_RIGHT }
  const clean = cleanChemical(values, components)

  if ('error' in clean) return { error: clean.error }

  const saved = await chemicalRpc('forge_chemical_save', {
    p_organization_id: who.organizationId,
    p_actor_user_id: who.userId,
    p_chemical_id: chemical.id,
    p_data: clean.data,
    p_components: clean.rows
  })

  if (saved.error) return { error: friendly(saved.error) }
  await audit(who, 'chemical.updated', 'forge_chemical', chemical.id, { product_name: clean.data.product_name }, { product_name: chemical.product_name })
  refresh()

  return { id: chemical.id, message: 'Chemical saved.' }
}

/**
 * Approve, restrict or reject. A company-wide approver may do any of them; an approver for some locations may reject,
 * or approve with the chemical restricted to their own locations.
 */
export const reviewChemical = async (
  chemicalId: string,
  input: { decision?: string; note?: string; conditions?: string; allowedLocationIds?: string[] }
): Promise<Result> => {
  const who = await signedIn()

  if (!who || !who.rights.approve) return { error: NO_RIGHT }
  const chemical = await loadChemical(who.organizationId, chemicalId)

  if (!chemical) return { error: NOT_FOUND }
  const decision = (['approve', 'restrict', 'reject'].includes(String(input?.decision)) ? input.decision : '') as ReviewDecision | ''

  if (!decision) return { error: 'Choose approve, restrict or reject.' }
  const locations = uuidList(input.allowedLocationIds)

  if (!companyWide(who.rights.approve)) {
    if (decision === 'approve') return { error: 'You approve chemicals for your own locations only. Approve it with restrictions to those locations.' }

    if (decision === 'restrict' && (!locations.length || !locations.every(id => covers(who.rights.approve, id)))) {
      return { error: 'Choose the locations it is approved for (only locations you approve chemicals for).' }
    }
  }

  const reviewed = await chemicalRpc('forge_chemical_review', {
    p_organization_id: who.organizationId,
    p_actor_user_id: who.userId,
    p_chemical_id: chemical.id,
    p_decision: decision,
    p_note: text(input.note, 2000),
    p_conditions: decision === 'restrict' ? text(input.conditions, 2000) : null,
    p_allowed_location_ids: decision === 'restrict' ? locations : []
  })

  if (reviewed.error) return { error: reviewed.error }
  await audit(who, `chemical.${decision}`, 'forge_chemical', chemical.id, { decision, note: text(input.note, 2000), allowed_location_ids: locations }, { status: chemical.status })
  refresh()

  return { message: decision === 'approve' ? 'Chemical approved.' : decision === 'restrict' ? 'Chemical approved with restrictions.' : 'Chemical rejected.' }
}

export const discontinueChemical = async (chemicalId: string, note: string): Promise<Result> => {
  const who = await signedIn()

  if (!who || !companyWide(who.rights.manage)) return { error: NO_RIGHT }
  const chemical = await loadChemical(who.organizationId, chemicalId)

  if (!chemical) return { error: NOT_FOUND }
  const done = await chemicalRpc('forge_chemical_discontinue', { p_organization_id: who.organizationId, p_actor_user_id: who.userId, p_chemical_id: chemical.id, p_note: text(note, 2000) })

  if (done.error) return { error: done.error }
  await audit(who, 'chemical.discontinued', 'forge_chemical', chemical.id, { note: text(note, 2000) }, { status: chemical.status })
  refresh()

  return { message: 'Chemical discontinued.' }
}

// ---------------------------------------------------------------------------
// SDS
// ---------------------------------------------------------------------------

/** Add an SDS revision held in Document Control or at a link (an upload goes through the /sds route). */
export const addSdsReference = async (
  chemicalId: string,
  input: { revisionDate?: string; language?: string; url?: string; documentId?: string; notes?: string }
): Promise<Result> => {
  const who = await signedIn()

  if (!who) return { error: NO_RIGHT }
  const chemical = await loadChemical(who.organizationId, chemicalId)

  if (!chemical) return { error: NOT_FOUND }
  if (!mayAddSds(who.rights, who.userId, chemical)) return { error: NO_RIGHT }
  const url = text(input.url, 2000)
  const documentId = input.documentId && isUuid(input.documentId) ? input.documentId : null

  const added = await chemicalRpc<string>('forge_chemical_add_sds', {
    p_organization_id: who.organizationId,
    p_actor_user_id: who.userId,
    p_chemical_id: chemical.id,
    p_data: {
      revision_date: dateOrNull(input.revisionDate) || '',
      language: (text(input.language, 10) || 'en').toLowerCase(),
      url: url || '',
      document_id: documentId || '',
      notes: text(input.notes, 2000) || ''
    }
  })

  if (added.error) return { error: added.error }
  await audit(who, 'chemical.sds_added', 'forge_chemical', chemical.id, { sds_id: added.data, url, document_id: documentId })
  refresh()

  return { id: added.data as string, message: 'Safety data sheet added.' }
}

export const confirmSdsCurrent = async (chemicalId: string, note: string): Promise<Result> => {
  const who = await signedIn()

  if (!who || !(who.rights.inventory || who.rights.approve || who.rights.manage)) return { error: NO_RIGHT }
  const chemical = await loadChemical(who.organizationId, chemicalId)

  if (!chemical) return { error: NOT_FOUND }
  const done = await chemicalRpc<string>('forge_chemical_confirm_sds', { p_organization_id: who.organizationId, p_actor_user_id: who.userId, p_chemical_id: chemical.id, p_note: text(note, 2000) })

  if (done.error) return { error: done.error }
  await audit(who, 'chemical.sds_confirmed', 'forge_chemical', chemical.id, { next_review: done.data })
  refresh()

  return { message: 'SDS confirmed current.' }
}

// ---------------------------------------------------------------------------
// Containers
// ---------------------------------------------------------------------------

export type ContainerValues = {
  chemical_id?: string
  location_id?: string
  area?: string
  storage_type?: string
  container_type?: string
  container_count?: string
  size?: string
  unit?: string
  lot_number?: string
  received_on?: string
  expires_on?: string
  secondary_container?: boolean
  labeled?: boolean
  notes?: string
}

const mayKeepInventory = (who: Who, locationId: string | null | undefined) => covers(who.rights.inventory, locationId) || covers(who.rights.manage, locationId)

export const saveContainer = async (containerId: string | null, values: ContainerValues): Promise<Result> => {
  const who = await signedIn()

  if (!who) return { error: NO_RIGHT }
  const existing = containerId ? await loadContainer(who.organizationId, containerId) : null

  if (containerId && !existing) return { error: "That container wasn't found." }
  if (existing && !mayKeepInventory(who, existing.location_id)) return { error: NO_RIGHT }

  const locationId = values.location_id && isUuid(values.location_id) ? values.location_id : null

  if (!mayKeepInventory(who, locationId)) return { error: 'You do not keep the chemical inventory at that location.' }
  const chemical = await loadChemical(who.organizationId, existing?.chemical_id || String(values.chemical_id || ''))
  const settings = await loadSettingsRow(who.organizationId)

  const data = {
    chemical_id: chemical?.id || '',
    location_id: locationId || '',
    area: text(values.area, 200) || '',
    storage_type: values.storage_type && values.storage_type in STORAGE_TYPES ? values.storage_type : 'shelf',
    container_type: values.container_type && values.container_type in CONTAINER_TYPES ? values.container_type : 'bottle',
    container_count: String(values.container_count ?? '').trim() || '1',
    size: String(values.size ?? '').trim(),
    unit: values.unit && values.unit in UNITS ? values.unit : '',
    lot_number: text(values.lot_number, 120) || '',
    received_on: dateOrNull(values.received_on) || '',
    expires_on: dateOrNull(values.expires_on) || '',
    secondary_container: values.secondary_container === true,
    labeled: values.secondary_container === true ? values.labeled !== false : true,
    notes: text(values.notes, 2000) || ''
  }

  const problems = containerProblems(data, chemical, settings?.require_approval ?? true, await today(who.organizationId))

  if (problems.length) return { error: problems[0] }

  const saved = await chemicalRpc<string>('forge_chemical_container_save', { p_organization_id: who.organizationId, p_actor_user_id: who.userId, p_container_id: existing?.id || null, p_data: data })

  if (saved.error) return { error: friendly(saved.error) }
  await audit(who, existing ? 'chemical_container.updated' : 'chemical_container.added', 'forge_chemical_container', saved.data as string, data, existing ? { ...existing } : null)
  refresh()

  return { id: saved.data as string, message: existing ? 'Container saved.' : 'Container added.' }
}

export const countContainer = async (containerId: string, count: string | number, note: string): Promise<Result> => {
  const who = await signedIn()

  if (!who) return { error: NO_RIGHT }
  const container = await loadContainer(who.organizationId, containerId)

  if (!container) return { error: "That container wasn't found." }
  if (!mayKeepInventory(who, container.location_id)) return { error: NO_RIGHT }
  const raw = String(count ?? '').trim()
  const value = raw === '' ? NaN : Number(raw)

  if (!Number.isInteger(value)) return { error: 'Enter the number on hand (0 to 10,000).' }

  const done = await chemicalRpc('forge_chemical_container_count', { p_organization_id: who.organizationId, p_actor_user_id: who.userId, p_container_id: container.id, p_count: value, p_note: text(note, 2000) })

  if (done.error) return { error: done.error }
  await audit(who, 'chemical_container.counted', 'forge_chemical_container', container.id, { count: value }, { count: container.container_count })
  refresh()

  return { message: value === 0 ? 'Counted: the container is empty.' : 'Count recorded.' }
}

export const disposeContainer = async (containerId: string, note: string): Promise<Result> => {
  const who = await signedIn()

  if (!who) return { error: NO_RIGHT }
  const container = await loadContainer(who.organizationId, containerId)

  if (!container) return { error: "That container wasn't found." }
  if (!mayKeepInventory(who, container.location_id)) return { error: NO_RIGHT }

  const done = await chemicalRpc('forge_chemical_container_dispose', { p_organization_id: who.organizationId, p_actor_user_id: who.userId, p_container_id: container.id, p_note: text(note, 2000) })

  if (done.error) return { error: done.error }
  await audit(who, 'chemical_container.disposed', 'forge_chemical_container', container.id, { note: text(note, 2000) }, { status: container.status })
  refresh()

  return { message: 'Container disposed of.' }
}

// ---------------------------------------------------------------------------
// Exposure monitoring
// ---------------------------------------------------------------------------

export type ExposureValues = {
  chemical_id?: string
  component_name?: string
  sample_type?: string
  personnel_id?: string
  location_id?: string
  task?: string
  sampled_on?: string
  duration_minutes?: string
  limit_type?: string
  result?: string
  limit_value?: string
  unit?: string
  method?: string
  lab_name?: string
  notes?: string
}

const mayMonitor = (who: Who, locationId: string | null | undefined) => covers(who.rights.approve, locationId) || covers(who.rights.manage, locationId)

export const recordExposure = async (values: ExposureValues): Promise<Result> => {
  const who = await signedIn()

  if (!who || !(who.rights.approve || who.rights.manage)) return { error: NO_RIGHT }
  const locationId = values.location_id && isUuid(values.location_id) ? values.location_id : null

  if (!mayMonitor(who, locationId)) return { error: locationId ? 'You do not record exposure monitoring at that location.' : 'Choose the location where the sample was taken.' }

  const data = {
    chemical_id: values.chemical_id && isUuid(values.chemical_id) ? values.chemical_id : '',
    component_name: text(values.component_name, 300) || '',
    sample_type: values.sample_type === 'area' ? 'area' : 'personal',
    personnel_id: values.personnel_id && isUuid(values.personnel_id) ? values.personnel_id : '',
    location_id: locationId || '',
    task: text(values.task, 500) || '',
    sampled_on: dateOrNull(values.sampled_on) || '',
    duration_minutes: numberText(values.duration_minutes),
    limit_type: values.limit_type && values.limit_type in LIMIT_TYPES ? values.limit_type : '',
    result: numberText(values.result),
    limit_value: numberText(values.limit_value),
    unit: values.unit && values.unit in EXPOSURE_UNITS ? values.unit : '',
    method: text(values.method, 300) || '',
    lab_name: text(values.lab_name, 300) || '',
    notes: text(values.notes, 2000) || ''
  }

  const problems = exposureProblems(data, await today(who.organizationId))

  if (problems.length) return { error: problems[0] }

  const saved = await chemicalRpc<string>('forge_chemical_record_exposure', { p_organization_id: who.organizationId, p_actor_user_id: who.userId, p_data: data })

  if (saved.error) return { error: friendly(saved.error) }
  await audit(who, 'chemical_exposure.recorded', 'forge_chemical_exposure', saved.data as string, data)
  refresh()

  return { id: saved.data as string, message: 'Exposure sample recorded.' }
}

/** Open a corrective action for an exposure sample (once) and link it. */
export const openExposureCapa = async (exposureId: string, values: CapaValues): Promise<Result> => {
  const who = await signedIn()

  if (!who) return { error: NO_RIGHT }
  const exposure = await loadExposure(who.organizationId, exposureId)

  if (!exposure) return { error: "That exposure sample wasn't found." }
  if (!mayMonitor(who, exposure.location_id)) return { error: NO_RIGHT }
  if (exposure.capa_id) return { error: 'This sample already has a corrective action.' }
  const clean = await cleanCapaValues(who.organizationId, values)

  if ('error' in clean) return { error: clean.error }
  const chemical = await loadChemical(who.organizationId, exposure.chemical_id)
  const name = chemical ? `${chemical.chemical_number} ${chemical.product_name}` : 'a chemical'

  const created = await createCapaForSource({
    organizationId: who.organizationId,
    actorUserId: who.userId,
    source: { type: 'chemical_exposure', id: exposure.id, reference: chemical?.chemical_number || null, linkResourceType: 'chemical', linkResourceId: exposure.chemical_id },
    values: {
      title: clean.title,
      description:
        (clean.description ? clean.description + '\n\n' : '') +
        `From an exposure monitoring sample on ${exposure.sampled_on} for ${name}${exposure.component_name ? ` (${exposure.component_name})` : ''}: ${exposure.result} against a limit of ${exposure.limit_value} ${EXPOSURE_UNITS[exposure.unit] || exposure.unit} (${LIMIT_TYPES[exposure.limit_type] || exposure.limit_type}).`,
      action_type: 'corrective',
      severity: clean.severity,
      location_id: exposure.location_id,
      division_id: null,
      due_at: new Date(clean.dueOn + 'T12:00:00Z').toISOString(),
      assigned_personnel_id: clean.owner
    },
    createdMessage: `Corrective Action created from an exposure sample for ${name}`
  })

  if ('error' in created) return { error: 'Unable to open the corrective action: ' + created.error }

  const linked = await chemicalRpc('forge_chemical_link_capa', { p_organization_id: who.organizationId, p_actor_user_id: who.userId, p_exposure_id: exposure.id, p_capa_id: created.id })

  if (linked.error) return { error: linked.error }
  await audit(who, 'chemical_exposure.capa_opened', 'forge_chemical_exposure', exposure.id, { capa_id: created.id })
  refresh()

  return { id: created.id, message: `Corrective Action ${created.actionNumber} opened.` }
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

export const saveChemicalSettings = async (values: Record<string, unknown>): Promise<Result> => {
  const who = await signedIn()

  if (!who || !companyWide(who.rights.manage)) return { error: NO_COMPANY }

  const row = {
    require_approval: values.require_approval === true,
    require_sds_for_approval: values.require_sds_for_approval === true,
    block_storage_problems: values.block_storage_problems === true,
    sds_review_months: Number(values.sds_review_months),
    inventory_count_days: Number(values.inventory_count_days),
    expiry_notice_days: Number(values.expiry_notice_days)
  }

  const problems = chemicalSettingsProblems(row)

  if (problems.length) return { error: problems[0] }
  const hazcomCourseId = typeof values.hazcom_course_id === 'string' && isUuid(values.hazcom_course_id) ? values.hazcom_course_id : null

  if (hazcomCourseId) {
    const { data: course } = await db().from('forge_training_courses').select('id').eq('organization_id', who.organizationId).eq('id', hazcomCourseId).maybeSingle()

    if (!course) return { error: 'Choose a HazCom course from this company.' }
  }

  const before = await loadSettingsRow(who.organizationId)

  const { error } = await db()
    .from('forge_chemical_settings')
    .upsert({ ...row, hazcom_course_id: hazcomCourseId, organization_id: who.organizationId, updated_by: who.userId, updated_at: new Date().toISOString() }, { onConflict: 'organization_id' })

  if (error) return { error: friendly(error.message) }
  await audit(who, 'chemical_settings.updated', 'forge_chemical_settings', who.organizationId, row, before || null)
  refresh()

  return { message: 'Settings saved.' }
}
