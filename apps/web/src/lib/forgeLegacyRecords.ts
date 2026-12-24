import { createServiceRoleClient } from '@repo/supabase/server'

import { fetchAllRows } from '@/lib/forgeFetchAll'

/**
 * Port slices 44 to 46: records of 1.0 modules that hold too little to become 2.0's trucks, permits, chemicals and the
 * rest, kept to read, and 1.0's closed lockouts.
 * Whoever may view the module sees them: at their own locations, or all of them (those with no location included) with a
 * company-wide right.
 */
export const LEGACY_MODULES = {
  forklifts: { name: 'Forklifts', path: '/forklifts' },
  cranes: { name: 'Cranes & Rigging', path: '/cranes' },
  machines: { name: 'Machine Safety', path: '/machines' },
  hot_work: { name: 'Hot Work', path: '/permits/hot-work' },
  confined_space: { name: 'Confined Space', path: '/permits/confined-space' },
  heights: { name: 'Working at Heights', path: '/permits/working-at-heights' },
  electrical: { name: 'Electrical Safety', path: '/permits/electrical' },
  chemicals: { name: 'Chemical Safety', path: '/chemicals' },
  warehouse: { name: 'Warehouse Safety', path: '/warehouse' },
  manufacturing: { name: 'Manufacturing Safety', path: '/manufacturing' },
  contractors: { name: 'Contractor Safety', path: '/contractors' },
  process_safety: { name: 'Process Safety', path: '/process-safety' },
  environmental: { name: 'Environmental Safety', path: '/environmental' },
  emergency_response: { name: 'Emergency Response', path: '/emergency' },
  loto: { name: 'Lockout / Tagout', path: '/loto' }
} as const

export type LegacyModule = keyof typeof LEGACY_MODULES

/** A module's "Records from 1.0" page, or one record on it. */
export const legacyRecordsPath = (module: LegacyModule, id?: string) => `${LEGACY_MODULES[module].path}/records${id ? `/${id}` : ''}`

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
  location_id: string | null
  location: { name: string } | null
  person: { id: string; first_name: string; last_name: string } | null
}

const COLUMNS =
  'id, module, title, category, status, record_date, location_text, person_name, created_at, updated_at, location_id, location:locations(name), person:forge_personnel(id, first_name, last_name)'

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

/** The records about a person that the viewer may see. `grantFor` is asked only for modules that have one about them. */
export const legacyRecordsForPerson = async (organizationId: string, personnelId: string, grantFor: (module: LegacyModule) => Promise<LegacyGrant>) => {
  const records = await fetchAllRows<LegacyRecord>(
    () => (createServiceRoleClient() as any).from('forge_legacy_records').select(COLUMNS).eq('organization_id', organizationId).eq('personnel_id', personnelId).order('updated_at', { ascending: false }).order('id'),
    'Unable to load records from Forge 1.0'
  )

  const modules = [...new Set(records.map(record => record.module))]
  const grants = new Map(await Promise.all(modules.map(async module => [module, await grantFor(module)] as const)))

  return records.filter(record => {
    const grant = grants.get(record.module)

    return Boolean(grant) && (grant!.locations === null || (Boolean(record.location_id) && grant!.locations.includes(record.location_id!)))
  })
}

export const legacyPerson = (record: LegacyRecord) => (record.person ? `${record.person.first_name} ${record.person.last_name}`.trim() : record.person_name)

export const legacyPlace = (record: LegacyRecord) => [...new Set([record.location?.name, record.location_text].filter(Boolean))].join(' · ')
