import { createServiceRoleClient } from '@repo/supabase/server'

/**
 * Port slice 44: records of 1.0 modules that hold too little to become 2.0's trucks, cranes or machines, kept to read.
 * Whoever may view the module sees them: at their own locations, or all of them (those with no location included) with a
 * company-wide right.
 */
export type LegacyModule = 'forklifts' | 'cranes' | 'machines'

export const LEGACY_MODULE_NAMES: Record<LegacyModule, string> = { forklifts: 'Forklifts', cranes: 'Cranes & Rigging', machines: 'Machine Safety' }

export const LEGACY_PAGE_SIZE = 25

/** The locations a person's right to view the module covers; null is all of them. */
export type LegacyGrant = { locations: string[] | null } | null

export type LegacyRecord = {
  id: string
  module: LegacyModule
  title: string
  category: string | null
  status: string | null
  record_date: string | null
  location_text: string | null
  person_name: string | null
  created_at: string
  updated_at: string
  location: { name: string } | null
  person: { id: string; first_name: string; last_name: string } | null
}

const COLUMNS =
  'id, module, title, category, status, record_date, location_text, person_name, created_at, updated_at, location:locations(name), person:forge_personnel(id, first_name, last_name)'

const scoped = (columns: string, organizationId: string, module: LegacyModule, grant: NonNullable<LegacyGrant>, options?: object) => {
  const query = (createServiceRoleClient() as any).from('forge_legacy_records').select(columns, options).eq('organization_id', organizationId).eq('module', module)

  return grant.locations === null ? query : query.in('location_id', grant.locations)
}

const reachesNothing = (grant: LegacyGrant) => !grant || grant.locations?.length === 0

export const countLegacyRecords = async (organizationId: string, module: LegacyModule, grant: LegacyGrant) => {
  if (reachesNothing(grant)) return 0
  const { count, error } = await scoped('id', organizationId, module, grant!, { count: 'exact', head: true })

  if (error) throw new Error('Unable to count records from Forge 1.0: ' + error.message)

  return (count as number) || 0
}

/** One page of a module's records, newest change first. */
export const listLegacyRecords = async ({ organizationId, module, grant, search, page }: { organizationId: string; module: LegacyModule; grant: LegacyGrant; search: string; page: number }) => {
  if (reachesNothing(grant)) return { records: [] as LegacyRecord[], total: 0, page: 1 }
  const words = search.toLowerCase().split(/\s+/).filter(Boolean).slice(0, 10)

  const matching = (columns: string, options?: object) =>
    words.reduce((query, word) => query.ilike('search_text', '%' + word.replace(/[\\%_]/g, '\\$&') + '%'), scoped(columns, organizationId, module, grant!, options))

  const { count, error: countError } = await matching('id', { count: 'exact', head: true })

  if (countError) throw new Error('Unable to count records from Forge 1.0: ' + countError.message)
  const total = (count as number) || 0
  const shown = Math.min(Math.max(1, page), Math.max(1, Math.ceil(total / LEGACY_PAGE_SIZE)))
  const from = (shown - 1) * LEGACY_PAGE_SIZE

  const { data, error } = await matching(COLUMNS)
    .order('updated_at', { ascending: false })
    .order('id')
    .range(from, from + LEGACY_PAGE_SIZE - 1)

  if (error) throw new Error('Unable to load records from Forge 1.0: ' + error.message)

  return { records: (data || []) as LegacyRecord[], total, page: shown }
}

export const getLegacyRecord = async (organizationId: string, module: LegacyModule, grant: LegacyGrant, id: string) => {
  if (reachesNothing(grant) || !/^[0-9a-f-]{36}$/i.test(id)) return null
  const { data, error } = await scoped(COLUMNS + ', details', organizationId, module, grant!).eq('id', id).maybeSingle()

  if (error) throw new Error('Unable to load the record from Forge 1.0: ' + error.message)

  return data as (LegacyRecord & { details: { label: string; value: string }[] }) | null
}

export const legacyRecordsForPerson = async (organizationId: string, module: LegacyModule, grant: LegacyGrant, personnelId: string) => {
  if (reachesNothing(grant)) return []
  const { data, error } = await scoped(COLUMNS, organizationId, module, grant!).eq('personnel_id', personnelId).order('updated_at', { ascending: false }).limit(50)

  if (error) throw new Error('Unable to load records from Forge 1.0: ' + error.message)

  return (data || []) as LegacyRecord[]
}

export const legacyPerson = (record: LegacyRecord) => (record.person ? `${record.person.first_name} ${record.person.last_name}`.trim() : record.person_name)

export const legacyPlace = (record: LegacyRecord) => [...new Set([record.location?.name, record.location_text].filter(Boolean))].join(' · ')
