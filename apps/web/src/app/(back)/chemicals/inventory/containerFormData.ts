import type { ChemicalRights } from '@/lib/forgeChemicalAccess'
import { companyLocations, companyTimeZone, eitherGrant, listChemicals, listContainers, loadChemicalSettings, locationsIn } from '@/lib/forgeChemicalAccess'
import { todayIn } from '@/lib/forgeChemicalRules'

/** Port slice 22: what the container form needs: stockable chemicals, the person's inventory locations and the containers already there. */
export const containerFormData = async (organizationId: string, rights: ChemicalRights) => {
  const keeper = eitherGrant(rights.inventory, rights.manage)

  const [chemicals, allLocations, settings, timeZone, containers] = await Promise.all([
    listChemicals(organizationId),
    companyLocations(organizationId),
    loadChemicalSettings(organizationId),
    companyTimeZone(organizationId),
    listContainers({ organizationId, grant: keeper })
  ])

  const byId = new Map(chemicals.map(chemical => [chemical.id, chemical]))

  const stockable = chemicals
    .filter(chemical => chemical.status === 'approved' || chemical.status === 'restricted' || (chemical.status === 'requested' && !settings.require_approval))
    .map(chemical => ({
      id: chemical.id,
      chemical_number: chemical.chemical_number,
      product_name: chemical.product_name,
      status: chemical.status,
      allowed_location_ids: chemical.allowed_location_ids,
      hazard_classes: chemical.hazard_classes,
      corrosive_kind: chemical.corrosive_kind,
      flammable_category: chemical.flammable_category
    }))

  const existing = containers.flatMap(container => {
    const chemical = byId.get(container.chemical_id)

    return chemical
      ? [
          {
            id: container.id,
            location_id: container.location_id,
            area: container.area,
            storage_type: container.storage_type,
            container_count: container.container_count,
            size: container.size,
            unit: container.unit,
            status: container.status,
            chemical: { id: chemical.id, product_name: chemical.product_name, hazard_classes: chemical.hazard_classes, corrosive_kind: chemical.corrosive_kind, flammable_category: chemical.flammable_category }
          }
        ]
      : []
  })

  return { keeper, chemicals: stockable, locations: locationsIn(keeper, allLocations), existing, settings, today: todayIn(timeZone) }
}
