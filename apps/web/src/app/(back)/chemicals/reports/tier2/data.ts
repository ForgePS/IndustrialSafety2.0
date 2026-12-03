import type { ChemicalRights } from '@/lib/forgeChemicalAccess'
import { companyLocations, companyTimeZone, locationsIn, tier2FromDb, viewGrant } from '@/lib/forgeChemicalAccess'
import { CONTAINER_TYPES, PHYSICAL_STATES, STORAGE_TYPES, tier2RangeLabel, todayIn } from '@/lib/forgeChemicalRules'

/**
 * Port slice 22c: what the Tier II report pages need: the facilities (locations) the person can see, the chosen one and
 * year (the year before this one by default: Tier II reports are due March 1 for the year before), and the rows from
 * forge_chemical_tier2.
 */
export const tier2Report = async (organizationId: string, rights: ChemicalRights, query: { location?: string; year?: string; all?: string }) => {
  const [allLocations, timeZone] = await Promise.all([companyLocations(organizationId), companyTimeZone(organizationId)])
  const locations = locationsIn(viewGrant(rights), allLocations)
  const thisYear = Number(todayIn(timeZone).slice(0, 4))
  const years = [thisYear, thisYear - 1, thisYear - 2, thisYear - 3, thisYear - 4]
  const year = years.includes(Number(query.year)) ? Number(query.year) : thisYear - 1
  const location = locations.find(item => item.id === query.location) || locations[0] || null
  const rows = location ? await tier2FromDb(organizationId, location.id, year) : []
  const showAll = query.all === '1'

  return { locations, location, year, years, rows, shown: showAll ? rows : rows.filter(row => row.over_threshold), showAll }
}

export const lb = (value: number | null | undefined) => (value === null || value === undefined ? '' : `${Math.round(value).toLocaleString('en-US')} lb`)

export const storageText = (storage: { area: string; storage_type: string; container_type: string }[]) =>
  storage.map(item => `${item.area}: ${STORAGE_TYPES[item.storage_type] || item.storage_type}, ${(CONTAINER_TYPES[item.container_type] || item.container_type).toLowerCase()}`).join('; ')

export const stateText = (state: string) => PHYSICAL_STATES[state] || state

export const rangeText = tier2RangeLabel
