import type { Chemical, Component, Container } from '@/lib/forgeChemicalAccess'
import type { ChemicalFormValues, ComponentRow } from '@/components/chemicals/ChemicalForm'
import type { ContainerFormValues } from '@/components/chemicals/ContainerForm'

/** Port slice 22: the starting values for the chemical and container forms (server side). */

const s = (value: unknown) => (value === null || value === undefined ? '' : String(value))

export const chemicalFormValues = (chemical?: Chemical | null): ChemicalFormValues => ({
  product_name: s(chemical?.product_name),
  manufacturer: s(chemical?.manufacturer),
  manufacturer_phone: s(chemical?.manufacturer_phone),
  emergency_phone: s(chemical?.emergency_phone),
  product_code: s(chemical?.product_code),
  synonyms: s(chemical?.synonyms),
  intended_use: s(chemical?.intended_use),
  physical_state: chemical?.physical_state || 'liquid',
  signal_word: chemical?.signal_word || 'none',
  pictograms: chemical?.pictograms || [],
  hazard_classes: chemical?.hazard_classes || [],
  flammable_category: s(chemical?.flammable_category),
  flash_point_f: s(chemical?.flash_point_f),
  corrosive_kind: s(chemical?.corrosive_kind),
  hazard_statements: s(chemical?.hazard_statements),
  precautionary_statements: s(chemical?.precautionary_statements),
  first_aid: s(chemical?.first_aid),
  ppe_required: chemical?.ppe_required || [],
  glove_type: s(chemical?.glove_type),
  respirator_type: s(chemical?.respirator_type),
  nfpa_health: s(chemical?.nfpa_health),
  nfpa_flammability: s(chemical?.nfpa_flammability),
  nfpa_instability: s(chemical?.nfpa_instability),
  nfpa_special: s(chemical?.nfpa_special),
  request_reason: s(chemical?.request_reason),
  density_lb_per_gal: s(chemical?.density_lb_per_gal),
  specific_gravity: s(chemical?.specific_gravity),
  ehs: Boolean(chemical?.ehs),
  ehs_tpq_lb: s(chemical?.ehs_tpq_lb),
  required_course_ids: chemical?.required_course_ids || []
})

export const componentRows = (components: Component[]): ComponentRow[] =>
  components.map(row => ({
    key: row.id,
    name: row.name,
    cas_number: s(row.cas_number),
    percent_min: s(row.percent_min),
    percent_max: s(row.percent_max),
    osha_pel: s(row.osha_pel),
    acgih_tlv: s(row.acgih_tlv),
    carcinogen: Boolean(row.carcinogen)
  }))

export const containerFormValues = (container: Partial<Container> | null, defaults: { chemicalId?: string; locationId?: string; today: string }): ContainerFormValues => ({
  chemical_id: container?.chemical_id || defaults.chemicalId || '',
  location_id: container?.location_id || defaults.locationId || '',
  area: s(container?.area),
  storage_type: container?.storage_type || 'shelf',
  container_type: container?.container_type || 'bottle',
  container_count: container ? s(container.container_count) : '1',
  size: s(container?.size),
  unit: container?.unit || 'gal',
  lot_number: s(container?.lot_number),
  received_on: container ? s(container.received_on) : defaults.today,
  expires_on: s(container?.expires_on),
  secondary_container: Boolean(container?.secondary_container),
  labeled: container?.labeled ?? true,
  notes: s(container?.notes)
})
