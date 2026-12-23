import { createServiceRoleClient } from '@repo/supabase/server'

import type { EffectivePermission } from '@/lib/forgeEffectiveAccess'
import { fetchAllRows, inChunks } from '@/lib/forgeFetchAll'
import { byColumns, newestFirst, selectAllPages, selectInChunks } from '@/lib/forgeInChunks'
import type { ChemicalSettings, StorageProblem } from '@/lib/forgeChemicalRules'
import { isUuid, normalizeChemicalSettings } from '@/lib/forgeChemicalRules'
import { getTenantScopeAssignments } from '@/lib/forgeScope'
import { storage } from '@/lib/platform/storage'

/**
 * Port slice 22: server-side access to chemical safety. Everything goes through the service role with the checks made
 * here. The catalog (chemicals, ingredients, SDS) is company-wide and visible to anyone with a chemical permission;
 * containers, their history and exposure samples are scoped by location. Every write goes through the database
 * workflow functions (rpc forge_chemical_*), except the company settings.
 */

const db = () => createServiceRoleClient() as any

type Access = { effective: EffectivePermission[] }

export type Grant = { locations: string[] | null }

export const CHEMICAL_KEYS = {
  view: 'chemicals.view',
  request: 'chemicals.request',
  inventory: 'chemicals.inventory',
  approve: 'chemicals.approve',
  manage: 'chemicals.manage'
} as const

export const SDS_BUCKET = 'forge-chemical-sds' as const

type RightName = keyof typeof CHEMICAL_KEYS

const grantOf = (access: Access, key: string) => access.effective.find(item => item.permissionKey === key && item.allowed) || null

/** What the person can do with chemicals, with the locations behind each grant (null = everywhere). */
export const chemicalRights = async (organizationId: string, userId: string, access: Access) => {
  let assigned: string[] | undefined

  const locationsFor = async (grant: EffectivePermission | null): Promise<Grant | null> => {
    if (!grant) return null
    if (grant.scope === 'organization') return { locations: null }
    if (!assigned) assigned = ((await getTenantScopeAssignments({ organizationId, userId })).locationIds || []) as string[]

    return { locations: assigned }
  }

  const entries = await Promise.all(Object.entries(CHEMICAL_KEYS).map(async ([name, key]) => [name, await locationsFor(grantOf(access, key))] as const))

  return { userId, organizationId, ...(Object.fromEntries(entries) as Record<RightName, Grant | null>) }
}

export type ChemicalRights = Awaited<ReturnType<typeof chemicalRights>>

/** Whether a grant reaches a location. A null location is reached only by a company-wide grant. */
export const covers = (grant: Grant | null, locationId: string | null | undefined) =>
  Boolean(grant) && (grant!.locations === null || (Boolean(locationId) && grant!.locations!.includes(locationId as string)))

export const companyWide = (grant: Grant | null) => Boolean(grant) && grant!.locations === null

/** The flags for one location (view is implied by any of the others). */
export const rightsAt = (rights: ChemicalRights, locationId: string | null | undefined) => {
  const flags = Object.fromEntries((Object.keys(CHEMICAL_KEYS) as RightName[]).map(name => [name, covers(rights[name], locationId)])) as Record<RightName, boolean>

  return { ...flags, view: (Object.keys(CHEMICAL_KEYS) as RightName[]).some(name => flags[name]) }
}

/** The widest of the person's grants, for listing inventory. */
export const viewGrant = (rights: ChemicalRights): Grant | null => {
  const grants = (Object.keys(CHEMICAL_KEYS) as RightName[]).map(name => rights[name]).filter(Boolean) as Grant[]

  if (!grants.length) return null
  if (grants.some(grant => grant.locations === null)) return { locations: null }

  return { locations: [...new Set(grants.flatMap(grant => grant.locations || []))] }
}

/** The union of two grants (for "approve or manage"). */
export const eitherGrant = (...grants: (Grant | null)[]): Grant | null => {
  const present = grants.filter(Boolean) as Grant[]

  if (!present.length) return null
  if (present.some(grant => grant.locations === null)) return { locations: null }

  return { locations: [...new Set(present.flatMap(grant => grant.locations || []))] }
}

const NO_ROWS = '00000000-0000-0000-0000-000000000000'

/** Apply a grant's location list to a query on a column holding a location id. */
export const inScope = (query: any, grant: Grant, column = 'location_id') =>
  grant.locations === null ? query : query.in(column, grant.locations.length ? grant.locations : [NO_ROWS])

/** Locations a grant reaches, from the company's list. */
export const locationsIn = (grant: Grant | null, locations: { id: string; name: string }[]) => (grant ? locations.filter(location => covers(grant, location.id)) : [])

// ---------------------------------------------------------------------------
// Company lookups
// ---------------------------------------------------------------------------

export const companyTimeZone = async (organizationId: string) => {
  const { data } = await db().from('organizations').select('timezone').eq('id', organizationId).maybeSingle()

  return (data?.timezone as string) || 'America/Chicago'
}

export const loadChemicalSettings = async (organizationId: string): Promise<ChemicalSettings> => {
  const { data } = await db().from('forge_chemical_settings').select('*').eq('organization_id', organizationId).maybeSingle()

  return normalizeChemicalSettings(data)
}

/** The company's HazCom course (forge_chemical_settings.hazcom_course_id), or null. */
export const loadHazcomCourseId = async (organizationId: string) => {
  const { data } = await db().from('forge_chemical_settings').select('hazcom_course_id').eq('organization_id', organizationId).maybeSingle()

  return (data?.hazcom_course_id as string) || null
}

/** Active training courses, for a chemical's required training and the HazCom course. */
export const trainingCourseChoices = async (organizationId: string) => {
  const { data } = await db().from('forge_training_courses').select('id, title, course_code, is_active').eq('organization_id', organizationId).order('title')

  return ((data || []) as any[]).map(row => ({ id: row.id as string, title: row.title as string, code: (row.course_code as string) || null, active: Boolean(row.is_active) }))
}

export const companyLocations = async (organizationId: string) => {
  const { data } = await db().from('locations').select('id, name').eq('organization_id', organizationId).eq('is_active', true).order('name')

  return (data || []) as { id: string; name: string }[]
}

export const locationNames = async (organizationId: string) => {
  const { data } = await db().from('locations').select('id, name').eq('organization_id', organizationId)

  return new Map<string, string>(((data || []) as any[]).map(row => [row.id, row.name]))
}

/** Active personnel, for choosing who was sampled and corrective action owners. */
export const companyPersonnel = async (organizationId: string) => {
  const data = await fetchAllRows(
    () =>
      db()
        .from('forge_personnel')
        .select('id, first_name, last_name, employee_number, employment_status, location_id')
        .eq('organization_id', organizationId)
        .is('archived_at', null)
        .order('last_name')
        .order('id'),
    'Unable to load personnel'
  )

  return data
    .filter((row: any) => !row.employment_status || row.employment_status === 'active')
    .map((row: any) => ({ id: row.id as string, name: `${row.first_name} ${row.last_name}`.trim(), employeeNumber: (row.employee_number as string) || null, locationId: row.location_id as string | null }))
}

export const personnelNames = async (organizationId: string, ids: (string | null | undefined)[]) => {
  const unique = [...new Set(ids.filter(Boolean) as string[])]
  const names = new Map<string, string>()

  for (const chunk of inChunks(unique)) {
    const { data } = await db().from('forge_personnel').select('id, first_name, last_name').eq('organization_id', organizationId).in('id', chunk)

    for (const row of (data || []) as any[]) names.set(row.id, `${row.first_name} ${row.last_name}`.trim())
  }

  return names
}

export const userNameMap = async (ids: (string | null | undefined)[]) => {
  const unique = [...new Set(ids.filter(Boolean) as string[])]
  const names = new Map<string, string>()

  for (const chunk of inChunks(unique)) {
    const { data } = await db().from('users').select('user_id, name, email').in('user_id', chunk)

    for (const row of (data || []) as any[]) names.set(row.user_id, row.name || row.email || 'Unknown user')
  }

  return names
}

/** Corrective action numbers and statuses by id. */
export const capaSummaries = async (organizationId: string, ids: (string | null | undefined)[]) => {
  const unique = [...new Set(ids.filter(Boolean) as string[])]
  const found = new Map<string, { id: string; action_number: string; status: string; title: string }>()

  for (const chunk of inChunks(unique)) {
    const { data } = await db().from('forge_corrective_actions').select('id, action_number, status, title').eq('organization_id', organizationId).in('id', chunk)

    for (const row of (data || []) as any[]) found.set(row.id, row)
  }

  return found
}

/** Document Control documents that can stand as an SDS (not archived or obsolete). */
export const sdsDocumentChoices = async (organizationId: string) => {
  const { data } = await selectAllPages((from, to) =>
    db()
      .from('forge_documents')
      .select('id, document_number, name, status')
      .eq('organization_id', organizationId)
      .is('archived_at', null)
      .neq('status', 'obsolete')
      .order('name')
      .order('id')
      .range(from, to)
  )

  // Every document: the picker filters them as you type (a real library holds thousands).
  return ((data || []) as any[]).map(row => ({ id: row.id as string, name: `${row.document_number ? row.document_number + ' ' : ''}${row.name}`.trim() }))
}

// ---------------------------------------------------------------------------
// Catalog
// ---------------------------------------------------------------------------

export const CHEMICAL_COLUMNS =
  'id, organization_id, chemical_number, product_name, manufacturer, manufacturer_phone, emergency_phone, product_code, synonyms, intended_use, physical_state, signal_word, pictograms, hazard_classes, flammable_category, flash_point_f, corrosive_kind, hazard_statements, precautionary_statements, first_aid, ppe_required, glove_type, respirator_type, nfpa_health, nfpa_flammability, nfpa_instability, nfpa_special, storage_groups, status, request_reason, requested_by, requested_at, reviewed_by, reviewed_at, review_note, conditions, allowed_location_ids, sds_reviewed_on, sds_review_due_on, discontinued_at, density_lb_per_gal, specific_gravity, ehs, ehs_tpq_lb, required_course_ids, created_by, updated_by, created_at, updated_at'

export type Chemical = {
  id: string
  organization_id: string
  chemical_number: string
  product_name: string
  manufacturer: string | null
  manufacturer_phone: string | null
  emergency_phone: string | null
  product_code: string | null
  synonyms: string | null
  intended_use: string | null
  physical_state: string
  signal_word: string
  pictograms: string[]
  hazard_classes: string[]
  flammable_category: number | null
  flash_point_f: number | null
  corrosive_kind: string | null
  hazard_statements: string | null
  precautionary_statements: string | null
  first_aid: string | null
  ppe_required: string[]
  glove_type: string | null
  respirator_type: string | null
  nfpa_health: number | null
  nfpa_flammability: number | null
  nfpa_instability: number | null
  nfpa_special: string | null
  storage_groups: string[]
  status: string
  request_reason: string | null
  requested_by: string | null
  requested_at: string | null
  reviewed_by: string | null
  reviewed_at: string | null
  review_note: string | null
  conditions: string | null
  allowed_location_ids: string[]
  sds_reviewed_on: string | null
  sds_review_due_on: string | null
  discontinued_at: string | null
  density_lb_per_gal: number | null
  specific_gravity: number | null
  ehs: boolean
  ehs_tpq_lb: number | null
  required_course_ids: string[]
  created_by: string | null
  created_at: string
  updated_at: string
}

const numOrNull = (value: unknown) => (value === null || value === undefined ? null : Number(value))

export const toChemical = (row: any): Chemical => ({
  ...row,
  pictograms: row.pictograms || [],
  hazard_classes: row.hazard_classes || [],
  ppe_required: row.ppe_required || [],
  storage_groups: row.storage_groups || [],
  allowed_location_ids: row.allowed_location_ids || [],
  flash_point_f: numOrNull(row.flash_point_f),
  flammable_category: numOrNull(row.flammable_category),
  density_lb_per_gal: numOrNull(row.density_lb_per_gal),
  specific_gravity: numOrNull(row.specific_gravity),
  ehs: Boolean(row.ehs),
  ehs_tpq_lb: numOrNull(row.ehs_tpq_lb),
  required_course_ids: row.required_course_ids || []
})

/** The whole catalog (company-wide). */
export const listChemicals = async (organizationId: string) => {
  const rows = await fetchAllRows(() => db().from('forge_chemicals').select(CHEMICAL_COLUMNS).eq('organization_id', organizationId).order('product_name').order('id'), 'Unable to load chemicals')

  return (rows as any[]).map(toChemical)
}

/** Chemicals waiting for approval (for the dashboard). */
export const countChemicalRequests = async (organizationId: string) => {
  const { count } = await db().from('forge_chemicals').select('id', { count: 'exact', head: true }).eq('organization_id', organizationId).eq('status', 'requested')

  return count || 0
}

export const loadChemical = async (organizationId: string, chemicalId: string) => {
  if (!isUuid(chemicalId)) return null
  const { data } = await db().from('forge_chemicals').select(CHEMICAL_COLUMNS).eq('organization_id', organizationId).eq('id', chemicalId).maybeSingle()

  return data ? toChemical(data) : null
}

export type Component = {
  id: string
  name: string
  cas_number: string | null
  percent_min: number | null
  percent_max: number | null
  osha_pel: string | null
  acgih_tlv: string | null
  carcinogen: boolean
  sort_order: number
}

export const loadComponents = async (organizationId: string, chemicalId: string) => {
  const { data } = await db()
    .from('forge_chemical_components')
    .select('id, name, cas_number, percent_min, percent_max, osha_pel, acgih_tlv, carcinogen, sort_order')
    .eq('organization_id', organizationId)
    .eq('chemical_id', chemicalId)
    .order('sort_order')

  return ((data || []) as any[]).map(row => ({ ...row, percent_min: numOrNull(row.percent_min), percent_max: numOrNull(row.percent_max) })) as Component[]
}

/** Ingredients for many chemicals, by chemical id. */
export const componentsByChemical = async (organizationId: string, chemicalIds: string[]) => {
  const map = new Map<string, Component[]>()
  const { data } = await selectInChunks(chemicalIds.filter(isUuid), chunk =>
    db()
      .from('forge_chemical_components')
      .select('id, chemical_id, name, cas_number, percent_min, percent_max, osha_pel, acgih_tlv, carcinogen, sort_order')
      .eq('organization_id', organizationId)
      .in('chemical_id', chunk)
      .order('sort_order')
      .order('id')
  )

  for (const row of (data || []) as any[]) map.set(row.chemical_id, [...(map.get(row.chemical_id) || []), { ...row, percent_min: numOrNull(row.percent_min), percent_max: numOrNull(row.percent_max) }])

  return map
}

// ---------------------------------------------------------------------------
// SDS
// ---------------------------------------------------------------------------

export const SDS_COLUMNS = 'id, chemical_id, revision_date, language, storage_path, file_name, document_id, url, notes, is_current, superseded_at, uploaded_by, created_at'

export type Sds = {
  id: string
  chemical_id: string
  revision_date: string
  language: string
  storage_path: string | null
  file_name: string | null
  document_id: string | null
  url: string | null
  notes: string | null
  is_current: boolean
  superseded_at: string | null
  uploaded_by: string | null
  created_at: string
}

/** SDS revisions for some chemicals (current only unless asked), newest first. */
export const loadSds = async (organizationId: string, chemicalIds: string[], { currentOnly = false } = {}) => {
  const { data, error } = await selectInChunks<Sds>(
    chemicalIds.filter(isUuid),
    chunk => {
      let query = db().from('forge_chemical_sds').select(SDS_COLUMNS).eq('organization_id', organizationId).in('chemical_id', chunk)

      if (currentOnly) query = query.eq('is_current', true)

      return query.order('created_at', { ascending: false }).order('id')
    },
    newestFirst('created_at')
  )

  if (error) throw new Error(error.message)

  return data || []
}

/** The current SDS per chemical (English first, then any language). */
export const currentSdsByChemical = async (organizationId: string, chemicalIds: string[]) => {
  const map = new Map<string, Sds>()

  for (const row of await loadSds(organizationId, chemicalIds, { currentOnly: true })) {
    const existing = map.get(row.chemical_id)

    if (!existing || (row.language === 'en' && existing.language !== 'en')) map.set(row.chemical_id, row)
  }

  return map
}

export const loadSdsRow = async (organizationId: string, sdsId: string) => {
  if (!isUuid(sdsId)) return null
  const { data } = await db().from('forge_chemical_sds').select(SDS_COLUMNS).eq('organization_id', organizationId).eq('id', sdsId).maybeSingle()

  return (data as Sds) || null
}

/**
 * Where an SDS opens: a short-lived signed link to the uploaded file, the current file of the Document Control
 * document, or the manufacturer's link. Callers check access first. Null when the file is gone.
 */
export const sdsTarget = async (organizationId: string, sds: Sds): Promise<string | null> => {
  if (sds.url) return sds.url

  if (sds.storage_path) {
    const { url } = await storage().createSignedUrl(SDS_BUCKET, sds.storage_path, 300)

    return url
  }

  if (sds.document_id) {
    const { data: doc } = await db().from('forge_documents').select('id, current_version_id').eq('organization_id', organizationId).eq('id', sds.document_id).maybeSingle()

    let versionQuery = db().from('forge_document_versions').select('id, storage_bucket, storage_path, status').eq('organization_id', organizationId).eq('document_id', sds.document_id)

    versionQuery = doc?.current_version_id ? versionQuery.eq('id', doc.current_version_id) : versionQuery.order('version_number', { ascending: false }).limit(1)
    const { data: versions } = await versionQuery
    const version = Array.isArray(versions) ? versions[0] : versions

    if (!version?.storage_path) return null
    const { url } = await storage().createSignedUrl(version.storage_bucket, version.storage_path, 300)

    return url
  }

  return null
}

/** How an SDS is held, for display. */
export const sdsSourceLabel = (sds: Pick<Sds, 'storage_path' | 'document_id' | 'url' | 'file_name'>) =>
  sds.storage_path ? `File: ${sds.file_name || 'SDS'}` : sds.document_id ? 'Document Control document' : sds.url ? 'Manufacturer link' : 'Unknown'

// ---------------------------------------------------------------------------
// Containers
// ---------------------------------------------------------------------------

export const CONTAINER_COLUMNS =
  'id, organization_id, chemical_id, location_id, area, storage_type, container_type, container_count, size, unit, lot_number, received_on, expires_on, secondary_container, labeled, status, last_counted_on, disposed_on, notes, created_by, updated_by, created_at, updated_at'

export type Container = {
  id: string
  chemical_id: string
  location_id: string
  area: string
  storage_type: string
  container_type: string
  container_count: number
  size: number
  unit: string
  lot_number: string | null
  received_on: string | null
  expires_on: string | null
  secondary_container: boolean
  labeled: boolean
  status: string
  last_counted_on: string | null
  disposed_on: string | null
  notes: string | null
  created_at: string
  updated_at: string
}

const toContainer = (row: any): Container => ({ ...row, size: Number(row.size), container_count: Number(row.container_count) })

/** Containers in the grant's locations; in-use ones unless a status is given ('all' for every status). */
export const listContainers = async ({
  organizationId,
  grant,
  chemicalIds,
  locationId,
  status = 'in_use'
}: {
  organizationId: string
  grant: Grant | null
  chemicalIds?: string[]
  locationId?: string | null
  status?: string
}) => {
  if (!grant) return [] as Container[]

  const run = async (ids?: string[]) =>
    fetchAllRows(() => {
      let query = inScope(db().from('forge_chemical_containers').select(CONTAINER_COLUMNS).eq('organization_id', organizationId), grant)

      if (ids) query = query.in('chemical_id', ids)
      if (locationId) query = query.eq('location_id', locationId)
      if (status !== 'all') query = query.eq('status', status)

      return query.order('location_id').order('area').order('id')
    }, 'Unable to load containers')

  if (!chemicalIds) return ((await run()) as any[]).map(toContainer)
  const rows: Container[] = []

  for (const chunk of inChunks([...new Set(chemicalIds)])) rows.push(...((await run(chunk)) as any[]).map(toContainer))

  return rows
}

export const loadContainer = async (organizationId: string, containerId: string) => {
  if (!isUuid(containerId)) return null
  const { data } = await db().from('forge_chemical_containers').select(CONTAINER_COLUMNS).eq('organization_id', organizationId).eq('id', containerId).maybeSingle()

  return data ? toContainer(data) : null
}

export const loadContainerLog = async (organizationId: string, containerId: string) => {
  const { data } = await db()
    .from('forge_chemical_inventory_log')
    .select('id, action, count_before, count_after, location_before, location_after, area_before, area_after, note, actor_user_id, created_at')
    .eq('organization_id', organizationId)
    .eq('container_id', containerId)
    .order('created_at', { ascending: false })
    .limit(500)

  return (data || []) as any[]
}

/** The database's storage problems (incompatible groups, flammable limits) by location and area. */
export const storageProblemsFromDb = async (organizationId: string, locationId?: string | null): Promise<StorageProblem[]> => {
  const { data, error } = await db().rpc('forge_chemical_storage_problems', { p_organization_id: organizationId, p_location_id: locationId || null, p_extra: null, p_skip_container: null })

  if (error) throw new Error(error.message)

  return (data || []) as StorageProblem[]
}

// ---------------------------------------------------------------------------
// Standing, exposures, activity
// ---------------------------------------------------------------------------

/** forge_chemical_standing, the database's list of what is wrong with a chemical now. */
export const chemicalStandingFromDb = async (organizationId: string, chemicalId: string) => {
  const { data, error } = await db().rpc('forge_chemical_standing', { p_organization_id: organizationId, p_chemical_id: chemicalId })

  if (error) throw new Error(error.message)

  return data as { problems: string[]; containers_in_use: number; sds_review_due_on: string | null }
}

export type TrainingGap = {
  location_id: string
  location_name: string
  course_id: string
  course_title: string
  personnel_id: string
  person_name: string
  stage: 'missing' | 'expired'
  hazcom: boolean
  chemical_ids: string[]
  chemical_names: string[]
}

/** forge_chemical_training_gaps: people at locations with a chemical in use who lack a required (or the HazCom) course. */
export const trainingGapsFromDb = async (organizationId: string, { chemicalId, locationId }: { chemicalId?: string | null; locationId?: string | null } = {}) => {
  // One row per location, course and person, so at a real company's size the result passes the 1,000-row cap (it
  // applies to function results too). Page on that unique key, then restore the function's order.
  const { data, error } = await selectAllPages<TrainingGap>((from, to) =>
    db()
      .rpc('forge_chemical_training_gaps', { p_organization_id: organizationId, p_chemical_id: chemicalId || null, p_location_id: locationId || null })
      .order('location_id')
      .order('course_id')
      .order('personnel_id')
      .range(from, to)
  )

  if (error) throw new Error(error.message)

  return (data || []).sort(byColumns<TrainingGap>('location_name', 'course_title', 'person_name'))
}

/** The listed extremely hazardous substances among these CAS numbers (forge_chemical_ehs_list). */
export const listedEhs = async (casNumbers: (string | null | undefined)[]) => {
  const cas = [...new Set(casNumbers.filter(Boolean))] as string[]

  if (!cas.length) return [] as { cas_number: string; name: string; tpq_lb: number }[]
  const { data } = await db().from('forge_chemical_ehs_list').select('cas_number, name, tpq_lb').in('cas_number', cas)

  return ((data || []) as any[]).map(row => ({ cas_number: row.cas_number as string, name: row.name as string, tpq_lb: Number(row.tpq_lb) }))
}

export type Tier2Row = {
  chemical_id: string
  chemical_number: string
  product_name: string
  manufacturer: string | null
  physical_state: string
  cas_numbers: string[]
  ehs: boolean
  ehs_cas: string[]
  tpq_lb: number | null
  threshold_lb: number
  max_lb: number
  avg_lb: number
  ehs_max_lb: number | null
  days_on_site: number
  max_code: string
  avg_code: string
  over_threshold: boolean
  hazard_categories: string[]
  storage: { area: string; storage_type: string; container_type: string }[]
  skipped: string[]
}

/** forge_chemical_tier2: maximum and average daily amounts at a facility for a reporting year. */
export const tier2FromDb = async (organizationId: string, locationId: string, year: number) => {
  // One row per chemical; a facility's report must list every one, so read past the 1,000-row cap (it applies to
  // function results too) in the function's own order, which ends in the unique chemical id.
  const { data, error } = await selectAllPages<any>((from, to) =>
    db()
      .rpc('forge_chemical_tier2', { p_organization_id: organizationId, p_location_id: locationId, p_year: year })
      .order('product_name')
      .order('chemical_id')
      .range(from, to)
  )

  if (error) throw new Error(error.message)

  return ((data || []) as any[]).map(row => ({
    ...row,
    tpq_lb: numOrNull(row.tpq_lb),
    threshold_lb: Number(row.threshold_lb),
    max_lb: Number(row.max_lb),
    avg_lb: Number(row.avg_lb),
    ehs_max_lb: numOrNull(row.ehs_max_lb),
    cas_numbers: row.cas_numbers || [],
    ehs_cas: row.ehs_cas || [],
    hazard_categories: row.hazard_categories || [],
    storage: row.storage || [],
    skipped: row.skipped || []
  })) as Tier2Row[]
}

export const EXPOSURE_COLUMNS =
  'id, chemical_id, component_name, personnel_id, location_id, task, sample_type, sampled_on, duration_minutes, limit_type, result, limit_value, unit, over_limit, action_level, method, lab_name, notes, capa_id, recorded_by, created_at'

export type Exposure = {
  id: string
  chemical_id: string
  component_name: string | null
  personnel_id: string | null
  location_id: string | null
  task: string | null
  sample_type: string
  sampled_on: string
  duration_minutes: number | null
  limit_type: string
  result: number
  limit_value: number
  unit: string
  over_limit: boolean
  action_level: boolean
  method: string | null
  lab_name: string | null
  notes: string | null
  capa_id: string | null
  recorded_by: string | null
  created_at: string
}

const toExposure = (row: any): Exposure => ({ ...row, result: Number(row.result), limit_value: Number(row.limit_value) })

/**
 * Exposure samples the grant reaches (a sample with no location only with a company-wide grant), newest first.
 */
export const listExposures = async ({ organizationId, grant, chemicalId, overOnly = false }: { organizationId: string; grant: Grant | null; chemicalId?: string; overOnly?: boolean }) => {
  if (!grant) return [] as Exposure[]

  const rows = await fetchAllRows(() => {
    let query = inScope(db().from('forge_chemical_exposures').select(EXPOSURE_COLUMNS).eq('organization_id', organizationId), grant)

    if (chemicalId) query = query.eq('chemical_id', chemicalId)
    if (overOnly) query = query.eq('over_limit', true)

    return query.order('sampled_on', { ascending: false }).order('created_at', { ascending: false }).order('id')
  }, 'Unable to load exposure samples')

  return (rows as any[]).map(toExposure)
}

export const loadExposure = async (organizationId: string, exposureId: string) => {
  if (!isUuid(exposureId)) return null
  const { data } = await db().from('forge_chemical_exposures').select(EXPOSURE_COLUMNS).eq('organization_id', organizationId).eq('id', exposureId).maybeSingle()

  return data ? toExposure(data) : null
}

export const loadActivity = async (organizationId: string, chemicalId: string) => {
  const { data } = await db()
    .from('forge_chemical_activity')
    .select('id, chemical_id, action, message, actor_user_id, metadata, created_at')
    .eq('organization_id', organizationId)
    .eq('chemical_id', chemicalId)
    .order('created_at', { ascending: false })
    .order('id')
    .limit(200)

  return (data || []) as any[]
}

/** Run a chemical safety workflow function and return its result, or the database's plain-language error. */
export const chemicalRpc = async <T = unknown>(name: string, params: Record<string, unknown>): Promise<{ data?: T; error?: string }> => {
  const { data, error } = await db().rpc(name, params)

  if (error) return { error: error.message || 'Something went wrong.' }

  return { data: data as T }
}
