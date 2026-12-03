import type { DockFormValues } from '@/components/warehouse/DockForm'
import type { RackFormValues } from '@/components/warehouse/RackForm'
import type { ZoneFormValues } from '@/components/warehouse/ZoneForm'
import type { Dock, Rack, Zone } from '@/lib/forgeWarehouseAccess'

/** Port slice 24: the starting values of the zone, rack and dock forms (numbers as text). */

const t = (value: number | string | null | undefined) => (value === null || value === undefined ? '' : String(value))

export const zoneFormValues = (zone: Zone | null, locationId = ''): ZoneFormValues => ({
  location_id: zone?.location_id || locationId,
  name: zone?.name || '',
  zone_type: zone?.zone_type || 'racking',
  max_stack_height_in: t(zone?.max_stack_height_in),
  sprinkler_type: zone?.sprinkler_type || 'standard',
  sprinkler_deflector_in: t(zone?.sprinkler_deflector_in),
  floor_load_psf: t(zone?.floor_load_psf),
  load_rating_posted: Boolean(zone?.load_rating_posted),
  traffic: zone?.traffic || 'none',
  aisle_width_in: t(zone?.aisle_width_in),
  widest_vehicle_in: t(zone?.widest_vehicle_in),
  pedestrian_separation: zone?.pedestrian_separation || 'none',
  speed_limit_mph: t(zone?.speed_limit_mph),
  mirrors_at_intersections: Boolean(zone?.mirrors_at_intersections),
  notes: zone?.notes || ''
})

export const rackFormValues = (rack: Rack | null, locationId = '', zoneId = ''): RackFormValues => ({
  location_id: rack?.location_id || locationId,
  zone_id: rack?.zone_id || zoneId,
  label: rack?.label || '',
  rack_type: rack?.rack_type || 'selective',
  manufacturer: rack?.manufacturer || '',
  bays: t(rack?.bays),
  levels: t(rack?.levels),
  beam_capacity_lb: t(rack?.beam_capacity_lb),
  bay_capacity_lb: t(rack?.bay_capacity_lb),
  top_of_storage_in: t(rack?.top_of_storage_in),
  flue_space_in: t(rack?.flue_space_in),
  load_plaque_posted: Boolean(rack?.load_plaque_posted),
  anchored: rack ? rack.anchored : true,
  column_protection: Boolean(rack?.column_protection),
  end_of_aisle_guards: Boolean(rack?.end_of_aisle_guards),
  installed_on: rack?.installed_on || '',
  last_internal_on: rack?.last_internal_on || '',
  last_expert_on: rack?.last_expert_on || '',
  notes: rack?.notes || ''
})

export const dockFormValues = (dock: Dock | null, locationId = ''): DockFormValues => ({
  location_id: dock?.location_id || locationId,
  zone_id: dock?.zone_id || '',
  door_number: dock?.door_number || '',
  leveler_type: dock?.leveler_type || 'hydraulic',
  plate_capacity_lb: t(dock?.plate_capacity_lb),
  restraint: dock?.restraint || 'wheel_chocks',
  has_lights: dock ? dock.has_lights : true,
  has_signal_light: Boolean(dock?.has_signal_light),
  status: dock?.status || 'in_service',
  notes: dock?.notes || ''
})
