import type { Grant } from '@/lib/forgeChemicalAccess'
import { currentSdsByChemical, listChemicals, listContainers } from '@/lib/forgeChemicalAccess'
import { HAZARD_CLASSES, PICTOGRAMS, SIGNAL_WORDS, STORAGE_TYPES, totalQuantity } from '@/lib/forgeChemicalRules'

/**
 * Port slice 22: the hazardous chemical list (1910.1200(e)(1)(i)) for the inventory print view and CSV: one row per
 * chemical and storage area, with the quantity on hand by unit and the current SDS revision.
 */
export type HazcomRow = {
  locationId: string
  area: string
  chemicalId: string
  chemicalNumber: string
  productName: string
  manufacturer: string
  signalWord: string
  pictograms: string
  hazards: string
  storage: string
  containers: number
  quantity: string
  sdsRevision: string
  status: string
}

export const hazcomRows = async (organizationId: string, grant: Grant | null, locationId: string | null) => {
  const [chemicals, containers] = await Promise.all([listChemicals(organizationId), listContainers({ organizationId, grant, locationId })])
  const sds = await currentSdsByChemical(organizationId, [...new Set(containers.map(container => container.chemical_id))])
  const byId = new Map(chemicals.map(chemical => [chemical.id, chemical]))
  const groups = new Map<string, { rows: typeof containers; area: string }>()

  for (const container of containers) {
    const key = `${container.location_id}|${container.area.trim().toLowerCase()}|${container.chemical_id}`

    if (!groups.has(key)) groups.set(key, { rows: [], area: container.area.trim() })
    groups.get(key)!.rows.push(container)
  }

  const rows: HazcomRow[] = []

  for (const { rows: list, area } of groups.values()) {
    const chemical = byId.get(list[0].chemical_id)

    if (!chemical) continue
    const byUnit = new Map<string, number>()

    for (const container of list) byUnit.set(container.unit, (byUnit.get(container.unit) || 0) + container.container_count * container.size)

    rows.push({
      locationId: list[0].location_id,
      area,
      chemicalId: chemical.id,
      chemicalNumber: chemical.chemical_number,
      productName: chemical.product_name,
      manufacturer: chemical.manufacturer || '',
      signalWord: chemical.signal_word === 'none' ? '' : SIGNAL_WORDS[chemical.signal_word] || chemical.signal_word,
      pictograms: chemical.pictograms.map(item => PICTOGRAMS[item]?.code || item).join(' '),
      hazards: chemical.hazard_classes.map(item => HAZARD_CLASSES[item] || item).join(', '),
      storage: [...new Set(list.map(container => STORAGE_TYPES[container.storage_type] || container.storage_type))].join(', '),
      containers: list.reduce((sum, container) => sum + container.container_count, 0),
      quantity: [...byUnit.entries()].map(([unit, amount]) => totalQuantity(1, amount, unit)).join(' + '),
      sdsRevision: sds.get(chemical.id)?.revision_date || '',
      status: chemical.status
    })
  }

  return rows.sort((a, b) => a.area.localeCompare(b.area) || a.productName.localeCompare(b.productName))
}
