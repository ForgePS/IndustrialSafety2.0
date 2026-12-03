import type { EffectivePermission } from '@/lib/forgeEffectiveAccess'
import { getTenantScopeAssignments } from '@/lib/forgeScope'

/**
 * Port slice 25: who may do what in Manufacturing Safety. Lines and everything under them (hazards, startup checks,
 * safety stops, changeovers) belong to a location, and every right is checked against it, the same way as
 * forgeWarehouseAccess. Loads and writes live in forgeManufacturingServer.
 *
 * - view: see lines, hazards, checks, stops, changeovers and trends (implied by any other right);
 * - report: stop a line for safety and report why;
 * - operate: startup checks and changeovers, and resuming a stop that doesn't hold the line;
 * - manage: set up lines and hazards, release held lines, review stops, link incidents and corrective actions, and
 *   (company-wide only) change the settings.
 */

type Access = { effective: EffectivePermission[] }

export type Grant = { locations: string[] | null }

export const MFG_KEYS = {
  view: 'manufacturing.view',
  report: 'manufacturing.report',
  operate: 'manufacturing.operate',
  manage: 'manufacturing.manage'
} as const

export const MFG_BUCKET = 'forge-manufacturing' as const

type RightName = keyof typeof MFG_KEYS

const grantOf = (access: Access, key: string) => access.effective.find(item => item.permissionKey === key && item.allowed) || null

/** What the person can do in manufacturing safety, with the locations behind each grant (null = everywhere). */
export const mfgRights = async (organizationId: string, userId: string, access: Access) => {
  let assigned: string[] | undefined

  const locationsFor = async (grant: EffectivePermission | null): Promise<Grant | null> => {
    if (!grant) return null
    if (grant.scope === 'organization') return { locations: null }
    if (!assigned) assigned = ((await getTenantScopeAssignments({ organizationId, userId })).locationIds || []) as string[]

    return { locations: assigned }
  }

  const entries = await Promise.all(Object.entries(MFG_KEYS).map(async ([name, key]) => [name, await locationsFor(grantOf(access, key))] as const))

  return { userId, organizationId, ...(Object.fromEntries(entries) as Record<RightName, Grant | null>) }
}

export type MfgRights = Awaited<ReturnType<typeof mfgRights>>

/** Whether a grant reaches a location. A null location is reached only by a company-wide grant. */
export const covers = (grant: Grant | null, locationId: string | null | undefined) =>
  Boolean(grant) && (grant!.locations === null || (Boolean(locationId) && grant!.locations!.includes(locationId as string)))

export const companyWide = (grant: Grant | null) => Boolean(grant) && grant!.locations === null

/**
 * The flags for one location. Each right includes the ones below it the way the role templates grant them: manage can
 * operate and report, operate can report; view is implied by any of them.
 */
export const rightsAt = (rights: MfgRights, locationId: string | null | undefined) => {
  const manage = covers(rights.manage, locationId)
  const operate = manage || covers(rights.operate, locationId)
  const report = operate || covers(rights.report, locationId)

  return { view: report || covers(rights.view, locationId), report, operate, manage }
}

export type MfgRightsHere = ReturnType<typeof rightsAt>

/** The widest of the person's grants, for listing. */
export const viewGrant = (rights: MfgRights): Grant | null => {
  const grants = (Object.keys(MFG_KEYS) as RightName[]).map(name => rights[name]).filter(Boolean) as Grant[]

  if (!grants.length) return null
  if (grants.some(grant => grant.locations === null)) return { locations: null }

  return { locations: [...new Set(grants.flatMap(grant => grant.locations || []))] }
}

/** The widest grant that includes a right (manage for operate, and so on), for picking locations in forms. */
export const grantFor = (rights: MfgRights, right: 'report' | 'operate' | 'manage'): Grant | null => {
  const names: RightName[] = right === 'manage' ? ['manage'] : right === 'operate' ? ['manage', 'operate'] : ['manage', 'operate', 'report']
  const grants = names.map(name => rights[name]).filter(Boolean) as Grant[]

  if (!grants.length) return null
  if (grants.some(grant => grant.locations === null)) return { locations: null }

  return { locations: [...new Set(grants.flatMap(grant => grant.locations || []))] }
}

export const NO_ROWS = '00000000-0000-0000-0000-000000000000'

/** Apply a grant's location list to a query on a column holding a location id. */
export const inScope = (query: any, grant: Grant, column = 'location_id') =>
  grant.locations === null ? query : query.in(column, grant.locations.length ? grant.locations : [NO_ROWS])

/** Locations a grant reaches, from the company's list. */
export const locationsIn = (grant: Grant | null, locations: { id: string; name: string }[]) => (grant ? locations.filter(location => covers(grant, location.id)) : [])
