import { companyLocations, listAreas, listZones, locationsIn } from '@/lib/forgeSanitation'
import type { Grant } from '@/lib/forgeSanitation'
import { assetChoices, listSanitationChemicals, lotoChoices, personnelChoices } from '@/lib/forgeSanitationCleaning'

/** Port slice 30b: the choices the schedule form offers, at the locations a manage grant reaches. */
export const scheduleChoices = async (organizationId: string, grant: Grant | null) => {
  const [all, zones, areas, assets, procedures, people, chemicals] = await Promise.all([
    companyLocations(organizationId),
    listZones(organizationId, grant),
    listAreas(organizationId, grant),
    assetChoices(organizationId),
    lotoChoices(organizationId),
    personnelChoices(organizationId),
    listSanitationChemicals(organizationId)
  ])

  return {
    locations: locationsIn(grant, all),
    zones: zones.map(zone => ({ id: zone.id, name: `${zone.code ? zone.code + ' ' : ''}${zone.name}`, location_id: zone.location_id })),
    foodZones: zones.filter(zone => zone.is_food_contact).map(zone => zone.id),
    areas: areas.map(area => ({ id: area.id, name: area.name, location_id: area.location_id, zone_id: area.zone_id })),
    assets,
    procedures,
    people,
    chemicals: chemicals.map(chemical => ({
      id: chemical.id,
      name: chemical.product_name,
      food_contact_approved: chemical.food_contact_approved,
      concentration: chemical.concentration,
      restricted_area_ids: chemical.restricted_area_ids
    }))
  }
}
