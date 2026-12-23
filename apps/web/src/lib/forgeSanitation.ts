import { createServiceRoleClient } from '@repo/supabase/server'

import type { EffectivePermission } from '@/lib/forgeEffectiveAccess'
import { fetchAllRows, inChunks } from '@/lib/forgeFetchAll'
import { getTenantScopeAssignments } from '@/lib/forgeScope'
import type { Section } from '@/lib/forgeSanitationRules'
import { areaStatus, averageScore, cleanSections, DEFAULT_DUST_THRESHOLD_IN, friendly, isFailedStatus } from '@/lib/forgeSanitationRules'

/**
 * Port slice 30a: server-side access to Sanitation. Everything goes through the service role with the checks made
 * here. Zones, areas, profiles, inspections, findings and dust measurements belong to a company location, so every
 * right is checked against a location. Checklists are company-wide (plus the built-in ones every company can use):
 * anyone with a sanitation permission sees them, and company-wide managers change them. Every write goes through the
 * database workflow functions (rpc forge_sanitation_*).
 */

const db = () => createServiceRoleClient() as any

type Access = { effective: EffectivePermission[] }

export type Grant = { locations: string[] | null }

export const SANITATION_KEYS = {
  view: 'sanitation.view',
  inspect: 'sanitation.inspect',
  clean: 'sanitation.clean',
  verify: 'sanitation.verify',
  manage: 'sanitation.manage'
} as const

export const SANITATION_BUCKET = 'forge-sanitation' as const

type RightName = keyof typeof SANITATION_KEYS

const grantOf = (access: Access, key: string) => access.effective.find(item => item.permissionKey === key && item.allowed) || null

/** What the person can do in Sanitation, with the locations behind each grant (null = everywhere). With strict, a failed read throws. */
export const sanitationRights = async (organizationId: string, userId: string, access: Access, strict = false) => {
  let assigned: string[] | undefined

  const locationsFor = async (grant: EffectivePermission | null): Promise<Grant | null> => {
    if (!grant) return null
    if (grant.scope === 'organization') return { locations: null }
    if (!assigned) assigned = ((await getTenantScopeAssignments({ organizationId, userId, strict })).locationIds || []) as string[]

    return { locations: assigned }
  }

  const entries = await Promise.all(
    Object.entries(SANITATION_KEYS).map(async ([name, key]) => [name, await locationsFor(grantOf(access, key))] as const)
  )

  return { userId, organizationId, ...(Object.fromEntries(entries) as Record<RightName, Grant | null>) }
}

export type SanitationRights = Awaited<ReturnType<typeof sanitationRights>>

/** Whether a grant reaches a location. A null location is reached only by a company-wide grant. */
export const covers = (grant: Grant | null, locationId: string | null | undefined) =>
  Boolean(grant) && (grant!.locations === null || (Boolean(locationId) && grant!.locations!.includes(locationId as string)))

export const companyWide = (grant: Grant | null) => Boolean(grant) && grant!.locations === null

/** The flags for one location (view is implied by any of the others). */
export const rightsAt = (rights: SanitationRights, locationId: string | null | undefined) => {
  const flags = Object.fromEntries(
    (Object.keys(SANITATION_KEYS) as RightName[]).map(name => [name, covers(rights[name], locationId)])
  ) as Record<RightName, boolean>

  return { ...flags, view: (Object.keys(SANITATION_KEYS) as RightName[]).some(name => flags[name]) }
}

/** The widest of the person's grants, for listing. */
export const viewGrant = (rights: SanitationRights): Grant | null => {
  const grants = (Object.keys(SANITATION_KEYS) as RightName[]).map(name => rights[name]).filter(Boolean) as Grant[]

  if (!grants.length) return null
  if (grants.some(grant => grant.locations === null)) return { locations: null }

  return { locations: [...new Set(grants.flatMap(grant => grant.locations || []))] }
}

const NO_ROWS = '00000000-0000-0000-0000-000000000000'

/** Apply a grant's location list to a query on a column holding a location id. */
export const inScope = (query: any, grant: Grant, column = 'location_id') =>
  grant.locations === null ? query : query.in(column, grant.locations.length ? grant.locations : [NO_ROWS])

/** Locations a grant reaches, from the company's list. */
export const locationsIn = (grant: Grant | null, locations: { id: string; name: string }[]) =>
  grant ? locations.filter(location => covers(grant, location.id)) : []

/** Runs a workflow function; database errors are written for people and passed on. */
export const sanitationRpc = async (fn: string, args: Record<string, unknown>, fallback = 'Unable to save. Try again.') => {
  const { data, error } = await db().rpc(fn, args)

  return error ? { data: null, error: friendly(error, fallback) } : { data, error: null as string | null }
}

// ---------------------------------------------------------------------------
// Company lookups
// ---------------------------------------------------------------------------

export const companyLocations = async (organizationId: string) => {
  const { data } = await db().from('locations').select('id, name').eq('organization_id', organizationId).eq('is_active', true).order('name')

  return (data || []) as { id: string; name: string }[]
}

export const companyTimeZone = async (organizationId: string) => {
  const { data } = await db().from('organizations').select('timezone').eq('id', organizationId).maybeSingle()

  return (data?.timezone as string) || 'America/Chicago'
}

export const locationNames = async (organizationId: string) => {
  const { data } = await db().from('locations').select('id, name').eq('organization_id', organizationId)

  return new Map<string, string>(((data || []) as any[]).map(row => [row.id, row.name]))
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
  const found = new Map<string, { id: string; action_number: string; status: string; title: string; due_at: string | null }>()

  for (const chunk of inChunks(unique)) {
    const { data } = await db()
      .from('forge_corrective_actions')
      .select('id, action_number, status, title, due_at')
      .eq('organization_id', organizationId)
      .in('id', chunk)

    for (const row of (data || []) as any[]) found.set(row.id, row)
  }

  return found
}

// ---------------------------------------------------------------------------
// Setup: profiles, zones, areas, checklists
// ---------------------------------------------------------------------------

export type Profile = {
  location_id: string
  facility_types: string[]
  frameworks: string[]
  dust_threshold_in: number
  dust_unit: 'in' | 'mm'
  independent_verification: boolean
  notes: string | null
  updated_at: string | null
}

export const defaultProfile = (locationId: string): Profile => ({
  location_id: locationId,
  facility_types: [],
  frameworks: [],
  dust_threshold_in: DEFAULT_DUST_THRESHOLD_IN,
  dust_unit: 'in',
  independent_verification: true,
  notes: null,
  updated_at: null
})

/** Facility profiles by location (defaults for locations without one). */
export const profilesFor = async (organizationId: string, locationIds: string[]) => {
  const out = new Map<string, Profile>(locationIds.map(id => [id, defaultProfile(id)]))

  for (const chunk of inChunks(locationIds)) {
    const { data } = await db().from('forge_sanitation_profiles').select('*').eq('organization_id', organizationId).in('location_id', chunk)

    for (const row of (data || []) as any[]) out.set(row.location_id, { ...row, dust_threshold_in: Number(row.dust_threshold_in) })
  }

  return out
}

export type Zone = {
  id: string
  location_id: string
  code: string | null
  name: string
  description: string | null
  sort_order: number
  is_food_contact: boolean
  archived_at: string | null
}

export type Area = {
  id: string
  location_id: string
  zone_id: string | null
  name: string
  area_type: string
  building: string | null
  floor_area: string | null
  is_priority: boolean
  priority_reason: string | null
  notes: string | null
  archived_at: string | null
}

const ZONE_COLUMNS = 'id, location_id, code, name, description, sort_order, is_food_contact, archived_at'
const AREA_COLUMNS = 'id, location_id, zone_id, name, area_type, building, floor_area, is_priority, priority_reason, notes, archived_at'

export const listZones = async (organizationId: string, grant: Grant | null) => {
  if (!grant) return [] as Zone[]

  return (await fetchAllRows(
    () =>
      inScope(db().from('forge_sanitation_zones').select(ZONE_COLUMNS).eq('organization_id', organizationId).is('archived_at', null), grant)
        .order('sort_order')
        .order('name')
        .order('id'),
    'Unable to load zones'
  )) as Zone[]
}

export const listAreas = async (organizationId: string, grant: Grant | null, includeArchived = false) => {
  if (!grant) return [] as Area[]

  return (await fetchAllRows(() => {
    let query = inScope(db().from('forge_sanitation_areas').select(AREA_COLUMNS).eq('organization_id', organizationId), grant)

    if (!includeArchived) query = query.is('archived_at', null)

    return query.order('name').order('id')
  }, 'Unable to load areas')) as Area[]
}

export const loadZone = async (organizationId: string, zoneId: string) => {
  const { data } = await db().from('forge_sanitation_zones').select(ZONE_COLUMNS).eq('organization_id', organizationId).eq('id', zoneId).maybeSingle()

  return (data || null) as Zone | null
}

export const loadArea = async (organizationId: string, areaId: string) => {
  const { data } = await db().from('forge_sanitation_areas').select(AREA_COLUMNS).eq('organization_id', organizationId).eq('id', areaId).maybeSingle()

  return (data || null) as Area | null
}

export type Template = {
  id: string
  organization_id: string | null
  code: string | null
  name: string
  category: string
  description: string | null
  sections: Section[]
  version: number
  copied_from_id: string | null
  archived_at: string | null
  updated_at: string
}

const TEMPLATE_COLUMNS = 'id, organization_id, code, name, category, description, sections, version, copied_from_id, archived_at, updated_at, sort_order'

/** The built-in checklists and the company's own, built-in first. */
export const listTemplates = async (organizationId: string, includeArchived = false) => {
  let query = db().from('forge_sanitation_templates').select(TEMPLATE_COLUMNS).or(`organization_id.is.null,organization_id.eq.${organizationId}`)

  if (!includeArchived) query = query.is('archived_at', null)
  const { data } = await query.order('sort_order').order('name')

  return ((data || []) as any[])
    .map(row => ({ ...row, sections: cleanSections(row.sections) }))
    .sort((a, b) => Number(Boolean(a.organization_id)) - Number(Boolean(b.organization_id))) as Template[]
}

export const loadTemplate = async (organizationId: string, templateId: string) => {
  const { data } = await db()
    .from('forge_sanitation_templates')
    .select(TEMPLATE_COLUMNS)
    .eq('id', templateId)
    .or(`organization_id.is.null,organization_id.eq.${organizationId}`)
    .maybeSingle()

  return data ? ({ ...data, sections: cleanSections(data.sections) } as Template) : null
}

// ---------------------------------------------------------------------------
// Inspections, findings, dust
// ---------------------------------------------------------------------------

export type Inspection = {
  id: string
  inspection_number: string
  location_id: string
  area_id: string | null
  zone_id: string | null
  template_id: string | null
  template_name: string
  template_version: number
  category: string
  sections: Section[]
  title: string
  is_preop: boolean
  shift: string | null
  product_line: string | null
  production_order: string | null
  status: 'in_progress' | 'completed' | 'discarded'
  responses: Record<string, { answer?: string; notes?: string; photos?: string[] }>
  compliance_status: string | null
  score_percent: number | null
  severity_max: string | null
  failed_count: number
  inspector_user_id: string | null
  signature: { kind: string; name: string; value?: string | null; signed_at: string } | null
  notes: string | null
  started_at: string
  completed_at: string | null
  discarded_at: string | null
  discard_reason: string | null
}

const INSPECTION_LIST_COLUMNS =
  'id, inspection_number, location_id, area_id, template_name, category, title, is_preop, status, compliance_status, score_percent, severity_max, failed_count, inspector_user_id, started_at, completed_at'

export const listInspections = async ({
  organizationId,
  grant,
  status,
  areaId,
  since,
  limit = 500
}: {
  organizationId: string
  grant: Grant | null
  status?: string | null
  areaId?: string | null
  since?: string | null
  limit?: number
}) => {
  if (!grant) return [] as any[]
  let query = inScope(db().from('forge_sanitation_inspections').select(INSPECTION_LIST_COLUMNS).eq('organization_id', organizationId), grant)

  if (status) query = query.eq('status', status)
  else query = query.neq('status', 'discarded')
  if (areaId) query = query.eq('area_id', areaId)
  if (since) query = query.gte('started_at', since)
  const { data } = await query.order('started_at', { ascending: false }).limit(limit)

  return (data || []) as any[]
}

export const loadInspection = async (organizationId: string, inspectionId: string) => {
  const { data } = await db().from('forge_sanitation_inspections').select('*').eq('organization_id', organizationId).eq('id', inspectionId).maybeSingle()

  return data ? ({ ...data, sections: cleanSections(data.sections), score_percent: data.score_percent === null ? null : Number(data.score_percent) } as Inspection) : null
}

export type Finding = {
  id: string
  finding_number: string
  location_id: string
  area_id: string | null
  zone_id: string | null
  inspection_id: string | null
  dust_id: string | null
  question_key: string | null
  category: string
  title: string
  description: string | null
  severity: string
  status: string
  regulation_refs: string[]
  photos: string[]
  recurrence_count: number
  is_recurring: boolean
  stop_work: boolean
  product_hold: boolean
  capa_id: string | null
  reported_by: string | null
  close_note: string | null
  closed_at: string | null
  closed_by: string | null
  created_at: string
}

export const listFindings = async ({
  organizationId,
  grant,
  status,
  severity,
  areaId,
  inspectionId,
  limit = 1000
}: {
  organizationId: string
  grant: Grant | null
  status?: string | null
  severity?: string | null
  areaId?: string | null
  inspectionId?: string | null
  limit?: number
}) => {
  if (!grant) return [] as Finding[]
  let query = inScope(db().from('forge_sanitation_findings').select('*').eq('organization_id', organizationId), grant)

  if (status === 'unresolved') query = query.in('status', ['open', 'in_progress'])
  else if (status) query = query.eq('status', status)
  if (severity) query = query.eq('severity', severity)
  if (areaId) query = query.eq('area_id', areaId)
  if (inspectionId) query = query.eq('inspection_id', inspectionId)
  const { data } = await query.order('created_at', { ascending: false }).limit(limit)

  return (data || []) as Finding[]
}

export const loadFinding = async (organizationId: string, findingId: string) => {
  const { data } = await db().from('forge_sanitation_findings').select('*').eq('organization_id', organizationId).eq('id', findingId).maybeSingle()

  return (data || null) as Finding | null
}

export type Dust = {
  id: string
  measurement_number: string
  location_id: string
  area_id: string | null
  inspection_id: string | null
  finding_id: string | null
  surface: string | null
  measurement_point: string | null
  depth: number
  unit: 'in' | 'mm'
  depth_in: number
  method: string | null
  is_priority: boolean
  threshold_in: number
  exceeds: boolean
  measured_by: string | null
  measured_at: string
  photos: string[]
  comments: string | null
  remeasurement_of_id: string | null
}

const numericDust = (row: any): Dust => ({
  ...row,
  depth: Number(row.depth),
  depth_in: Number(row.depth_in),
  threshold_in: Number(row.threshold_in)
})

export const listDust = async ({
  organizationId,
  grant,
  areaId,
  inspectionId,
  since,
  exceedsOnly = false,
  limit = 1000
}: {
  organizationId: string
  grant: Grant | null
  areaId?: string | null
  inspectionId?: string | null
  since?: string | null
  exceedsOnly?: boolean
  limit?: number
}) => {
  if (!grant) return [] as Dust[]
  let query = inScope(db().from('forge_sanitation_dust').select('*').eq('organization_id', organizationId), grant)

  if (areaId) query = query.eq('area_id', areaId)
  if (inspectionId) query = query.eq('inspection_id', inspectionId)
  if (since) query = query.gte('measured_at', since)
  if (exceedsOnly) query = query.eq('exceeds', true)
  const { data } = await query.order('measured_at', { ascending: false }).limit(limit)

  return ((data || []) as any[]).map(numericDust)
}

export const loadDust = async (organizationId: string, dustId: string) => {
  const { data } = await db().from('forge_sanitation_dust').select('*').eq('organization_id', organizationId).eq('id', dustId).maybeSingle()

  return data ? numericDust(data) : null
}

export const activityFor = async (subjectId: string, limit = 100) => {
  const { data } = await db()
    .from('forge_sanitation_activity')
    .select('id, action, message, actor_user_id, created_at')
    .eq('subject_id', subjectId)
    .order('created_at', { ascending: false })
    .limit(limit)

  return (data || []) as { id: string; action: string; message: string; actor_user_id: string | null; created_at: string }[]
}

/** The location of a stored photo's record, if the path is one of the company's sanitation photos. */
// Port slice 30 (1.0 copy): photos copied from 1.0 are record evidence on the sanitation record (where 1.0 stored them),
// listed on the record as 1x:<evidence id>. Each is opened for someone who may see the record the evidence is on.
const LEGACY_PHOTO_TABLES: Record<string, string> = {
  sanitation_inspection: 'forge_sanitation_inspections',
  sanitation_finding: 'forge_sanitation_findings',
  sanitation_dust: 'forge_sanitation_dust',
  sanitation_task: 'forge_sanitation_tasks',
  sanitation_spill: 'forge_sanitation_spills',
  sanitation_pest_check: 'forge_sanitation_pest_checks',
  sanitation_sample: 'forge_sanitation_samples',
  sanitation_concern: 'forge_sanitation_concerns'
}

const LEGACY_PHOTO = /^1x:([0-9a-f-]{36})$/

/** A photo copied from 1.0: where it is stored, the record it is on and that record's location; null if none. */
export const legacyPhoto = async (organizationId: string, path: string) => {
  const id = LEGACY_PHOTO.exec(path)?.[1]

  if (!id) return null

  const { data } = await db()
    .from('forge_record_evidence')
    .select('resource_type, resource_id, storage_bucket, storage_path')
    .eq('organization_id', organizationId)
    .eq('id', id)
    .is('archived_at', null)
    .maybeSingle()

  const table = data ? LEGACY_PHOTO_TABLES[data.resource_type as string] : null

  if (!data || !table) return null
  const { data: owner } = await db().from(table).select('location_id').eq('organization_id', organizationId).eq('id', data.resource_id).maybeSingle()

  if (!owner?.location_id) return null

  return {
    locationId: owner.location_id as string,
    resourceType: data.resource_type as string,
    resourceId: data.resource_id as string,
    bucket: data.storage_bucket as 'forge-evidence' | 'forge-1x-documents',
    path: data.storage_path as string
  }
}

export const photoLocation = async (organizationId: string, path: string) => {
  if (path.startsWith('1x:')) return (await legacyPhoto(organizationId, path))?.locationId || null
  const parts = path.split('/')

  if (parts[0] !== organizationId || path.includes('..')) return null

  if (parts[1] === 'inspections' && parts[2]) {
    const { data } = await db().from('forge_sanitation_inspections').select('location_id').eq('organization_id', organizationId).eq('id', parts[2]).maybeSingle()

    return (data?.location_id as string) || null
  }

  if (parts[1] === 'tasks' && parts[2]) {
    const { data } = await db().from('forge_sanitation_tasks').select('location_id').eq('organization_id', organizationId).eq('id', parts[2]).maybeSingle()

    return (data?.location_id as string) || null
  }

  if (parts[1] === 'dust') {
    const { data } = await db()
      .from('forge_sanitation_dust')
      .select('location_id')
      .eq('organization_id', organizationId)
      .contains('photos', [path])
      .limit(1)
      .maybeSingle()

    return (data?.location_id as string) || null
  }

  // Port slice 30c: field report photos (uploaded before the report is saved); findings made from a report share them.
  if (parts[1] === 'reports') {
    for (const table of ['forge_sanitation_spills', 'forge_sanitation_concerns', 'forge_sanitation_pest_checks', 'forge_sanitation_samples', 'forge_sanitation_findings']) {
      const { data } = await db().from(table).select('location_id').eq('organization_id', organizationId).contains('photos', [path]).limit(1).maybeSingle()

      if (data?.location_id) return data.location_id as string
    }
  }

  return null
}

// ---------------------------------------------------------------------------
// Overview
// ---------------------------------------------------------------------------

const daysAgo = (days: number, now = new Date()) => new Date(now.getTime() - days * 86400000).toISOString()

/**
 * 1.0's dashboard figures (industrial-sanitation.service.ts getDashboard), at the locations the person can see:
 * today's inspections, passed and failed, open critical findings, dust alerts in the last 7 days, the 30-day average
 * score and each area's status.
 */
export const sanitationOverview = async (organizationId: string, grant: Grant | null, startOfToday: string, now = new Date()) => {
  const [inspections, unresolved, dustAlerts, areas] = await Promise.all([
    listInspections({ organizationId, grant, since: daysAgo(60, now), limit: 2000 }),
    listFindings({ organizationId, grant, status: 'unresolved', limit: 5000 }),
    listDust({ organizationId, grant, since: daysAgo(7, now), exceedsOnly: true, limit: 500 }),
    listAreas(organizationId, grant)
  ])

  const completed = inspections.filter(row => row.status === 'completed')
  const completedToday = completed.filter(row => row.completed_at && row.completed_at >= startOfToday)
  const since30 = daysAgo(30, now)

  const areaStatuses = areas.map(area => {
    const open = unresolved.filter(finding => finding.area_id === area.id)

    const status = areaStatus({
      openCritical: open.filter(finding => finding.severity === 'critical').length,
      openMajor: open.filter(finding => finding.severity === 'major').length,
      openAny: open.length,
      dustAlert: dustAlerts.some(row => row.area_id === area.id)
    })

    const last = completed.find(row => row.area_id === area.id) || null

    return { area, status, open: open.length, last }
  })

  return {
    startedToday: inspections.filter(row => row.started_at >= startOfToday).length,
    passedToday: completedToday.filter(row => !isFailedStatus(row.compliance_status)).length,
    failedToday: completedToday.filter(row => isFailedStatus(row.compliance_status)).length,
    inProgress: inspections.filter(row => row.status === 'in_progress'),
    openCritical: unresolved.filter(finding => finding.severity === 'critical').length,
    openMajor: unresolved.filter(finding => finding.severity === 'major').length,
    unresolved,
    dustAlerts,
    score30: averageScore(completed.filter(row => row.completed_at >= since30).map(row => row.score_percent)),
    scorePrior: averageScore(
      completed.filter(row => row.completed_at < since30 && row.completed_at >= daysAgo(60, now)).map(row => row.score_percent)
    ),
    recent: completed.slice(0, 10),
    recurring: unresolved.filter(finding => finding.is_recurring).sort((a, b) => b.recurrence_count - a.recurrence_count).slice(0, 5),
    areaStatuses
  }
}

/** Start of today in the company's time zone, as an ISO instant. */
export const startOfCompanyDay = async (organizationId: string, now = new Date()) => {
  const { data } = await db().from('organizations').select('timezone').eq('id', organizationId).maybeSingle()
  const timeZone = (data?.timezone as string) || 'America/Chicago'

  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
      .formatToParts(now)
      .map(part => [part.type, part.value])
  )

  const elapsed = (Number(parts.hour) * 3600 + Number(parts.minute) * 60 + Number(parts.second)) * 1000

  return new Date(Math.floor(now.getTime() / 1000) * 1000 - elapsed).toISOString()
}
