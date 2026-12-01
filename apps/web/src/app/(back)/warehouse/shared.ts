import { companyTimeZone } from '@/lib/forgeWarehouseAccess'
import type { Answer, MeasurementKind, Severity } from '@/lib/forgeWarehouseRules'
import {
  COMPONENTS,
  DAMAGE_CAUSES,
  DOCK_OPERATIONS,
  isUuid,
  LEVELER_TYPES,
  MEASUREMENT_KINDS,
  numberOrNull,
  PEDESTRIAN_SEPARATION,
  RACK_TYPES,
  RESTRAINTS,
  SEVERITIES,
  SPRINKLER_TYPES,
  todayIn,
  TRAFFIC,
  WAREHOUSE_DOCK_CHECKLIST,
  WAREHOUSE_RACK_CHECKLIST,
  ZONE_TYPES
} from '@/lib/forgeWarehouseRules'

/** Port slice 24: input cleaning shared by the warehouse actions and the QR scan actions. Only known fields go on. */

export const text = (value: unknown, max: number) => (typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null)

const DATE = /^\d{4}-\d{2}-\d{2}$/

export const dateOrNull = (value: unknown) => (typeof value === 'string' && DATE.test(value) ? value : null)

const pick = <T extends string>(value: unknown, allowed: readonly T[], fallback: T): T => (allowed.includes(value as T) ? (value as T) : fallback)

const flag = (value: unknown) => value === true || value === 'true' || value === 'on'

/** A number field as the database reads it ('' for empty); a value that is not a number is kept so the database refuses it. */
const numberText = (value: unknown) => {
  if (value === null || value === undefined || String(value).trim() === '') return ''
  const number = numberOrNull(value)

  return number === null ? 'not a number' : String(number)
}

export type CapaValues = { title?: string; description?: string; dueOn?: string; ownerPersonnelId?: string; severity?: string }

const CAPA_SEVERITIES = ['low', 'moderate', 'high', 'critical']

/** The title, description, due date, owner and severity of a new corrective action, or the first problem. */
export const cleanCapaValues = async (organizationId: string, values: CapaValues) => {
  const title = text(values?.title, 200)

  if (!title) return { error: 'Give the corrective action a title.' }
  const dueOn = dateOrNull(values.dueOn)

  if (!dueOn) return { error: 'Choose when the corrective action is due.' }
  const today = todayIn(await companyTimeZone(organizationId))

  if (dueOn < today) return { error: "The due date can't be in the past." }
  const severity = CAPA_SEVERITIES.includes(String(values.severity)) ? String(values.severity) : 'moderate'
  const owner = values.ownerPersonnelId && isUuid(values.ownerPersonnelId) ? values.ownerPersonnelId : null

  return { title, description: text(values.description, 4000), dueOn, severity, owner }
}

export type ZoneValues = Record<string, string | boolean | undefined>

export const cleanZone = (values: ZoneValues) => ({
  location_id: isUuid(values.location_id) ? values.location_id : '',
  name: text(values.name, 120) || '',
  zone_type: pick(values.zone_type, ZONE_TYPES, 'racking'),
  max_stack_height_in: numberText(values.max_stack_height_in),
  sprinkler_type: pick(values.sprinkler_type, SPRINKLER_TYPES, 'standard'),
  sprinkler_deflector_in: numberText(values.sprinkler_deflector_in),
  floor_load_psf: numberText(values.floor_load_psf),
  load_rating_posted: flag(values.load_rating_posted),
  traffic: pick(values.traffic, TRAFFIC, 'none'),
  aisle_width_in: numberText(values.aisle_width_in),
  widest_vehicle_in: numberText(values.widest_vehicle_in),
  pedestrian_separation: pick(values.pedestrian_separation, PEDESTRIAN_SEPARATION, 'none'),
  speed_limit_mph: numberText(values.speed_limit_mph),
  mirrors_at_intersections: flag(values.mirrors_at_intersections),
  notes: text(values.notes, 4000) || ''
})

export type RackValues = Record<string, string | boolean | undefined>

export const cleanRack = (values: RackValues) => ({
  location_id: isUuid(values.location_id) ? values.location_id : '',
  zone_id: isUuid(values.zone_id) ? values.zone_id : '',
  label: text(values.label, 120) || '',
  rack_type: pick(values.rack_type, RACK_TYPES, 'selective'),
  manufacturer: text(values.manufacturer, 200) || '',
  bays: numberText(values.bays),
  levels: numberText(values.levels),
  beam_capacity_lb: numberText(values.beam_capacity_lb),
  bay_capacity_lb: numberText(values.bay_capacity_lb),
  top_of_storage_in: numberText(values.top_of_storage_in),
  flue_space_in: numberText(values.flue_space_in),
  load_plaque_posted: flag(values.load_plaque_posted),
  anchored: flag(values.anchored),
  column_protection: flag(values.column_protection),
  end_of_aisle_guards: flag(values.end_of_aisle_guards),
  installed_on: dateOrNull(values.installed_on) || '',
  last_internal_on: dateOrNull(values.last_internal_on) || '',
  last_expert_on: dateOrNull(values.last_expert_on) || '',
  notes: text(values.notes, 4000) || ''
})

export type DockValues = Record<string, string | boolean | undefined>

export const cleanDock = (values: DockValues) => ({
  location_id: isUuid(values.location_id) ? values.location_id : '',
  zone_id: isUuid(values.zone_id) ? values.zone_id : '',
  door_number: text(values.door_number, 40) || '',
  leveler_type: pick(values.leveler_type, LEVELER_TYPES, 'hydraulic'),
  plate_capacity_lb: numberText(values.plate_capacity_lb),
  restraint: pick(values.restraint, RESTRAINTS, 'wheel_chocks'),
  has_lights: flag(values.has_lights),
  has_signal_light: flag(values.has_signal_light),
  status: values.status === 'out_of_service' ? 'out_of_service' : 'in_service',
  notes: text(values.notes, 4000) || ''
})

export type DamageInputValues = {
  bay?: string
  level?: string
  component?: string
  measurement_kind?: string
  measurement_mm?: string | number | null
  span_mm?: string | number | null
  severity?: string
  description?: string
  photo_paths?: string[]
  reporter_name?: string
  cause?: string
  forklift_id?: string | null
}

/** One damage row as forge_warehouse_add_damage reads it. Photo paths must be ones uploaded for this rack. */
export const cleanDamage = (item: DamageInputValues, photoPrefix: string | null) => {
  const photos = (Array.isArray(item?.photo_paths) ? item.photo_paths : []).filter(path => typeof path === 'string').slice(0, 10)

  if (photos.some(path => !photoPrefix || !path.startsWith(photoPrefix) || path.includes('..'))) return { error: 'A photo does not belong to this rack. Upload it again.' }

  return {
    row: {
      bay: text(item?.bay, 40) || '',
      level: text(item?.level, 40) || '',
      component: pick(item?.component, COMPONENTS, 'other'),
      measurement_kind: pick(item?.measurement_kind, MEASUREMENT_KINDS, 'none') as MeasurementKind,
      measurement_mm: numberText(item?.measurement_mm),
      span_mm: numberText(item?.span_mm),
      severity: (SEVERITIES.includes(item?.severity as Severity) ? item?.severity : '') as Severity | '',
      description: text(item?.description, 2000) || '',
      photo_paths: photos,
      reporter_name: text(item?.reporter_name, 200) || '',
      cause: pick(item?.cause, DAMAGE_CAUSES, 'unknown'),

      // A forklift only for a forklift impact (the database checks it is one of the company's).
      forklift_id: item?.cause === 'forklift_impact' && isUuid(item?.forklift_id) ? item.forklift_id : ''
    }
  }
}

/** Checklist answers for the known keys only. */
export const cleanAnswers = (raw: unknown, keys: readonly string[]) => {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  const answers: Record<string, Answer> = {}

  for (const key of keys) if (source[key] === 'yes' || source[key] === 'no' || source[key] === 'na') answers[key] = source[key] as Answer

  return answers
}

export const RACK_CHECK_KEYS = WAREHOUSE_RACK_CHECKLIST.map(item => item.key)

export const DOCK_CHECK_KEYS = WAREHOUSE_DOCK_CHECKLIST.map(item => item.key)

export type DockCheckValues = { operation?: string; carrier?: string; trailer_number?: string; tractor_attached?: boolean; heaviest_load_lb?: string | number | null; answers?: Record<string, string>; notes?: string }

export const cleanDockCheck = (values: DockCheckValues) => ({
  operation: DOCK_OPERATIONS.includes(values?.operation as (typeof DOCK_OPERATIONS)[number]) ? values.operation : '',
  carrier: text(values?.carrier, 200) || '',
  trailer_number: text(values?.trailer_number, 60) || '',
  tractor_attached: values?.tractor_attached !== false,
  heaviest_load_lb: numberText(values?.heaviest_load_lb),
  answers: cleanAnswers(values?.answers, DOCK_CHECK_KEYS),
  notes: text(values?.notes, 4000) || ''
})

/** Database check-constraint messages are not for people. */
export const friendly = (message: string) => (/violates check constraint|invalid input syntax/.test(message) ? 'Some values are out of range. Check the form and try again.' : message)

/** The photo folder for a rack: photos are uploaded there first and only paths under it are accepted. */
export const rackPhotoPrefix = (organizationId: string, rackId: string) => `${organizationId}/racks/${rackId}/`

export type InspectionSubmission = {
  kind?: string
  inspected_on?: string
  inspector_name?: string
  checklist?: Record<string, string>
  notes?: string
  damage?: DamageInputValues[]
}

/** The p_data and p_damage for forge_warehouse_rack_inspect, or the first problem. Shared with the QR inspection. */
export const cleanInspection = (organizationId: string, rackId: string, input: InspectionSubmission) => {
  const kind = input?.kind === 'expert' ? 'expert' : input?.kind === 'internal' ? 'internal' : null

  if (!kind) return { error: 'Choose an internal or expert inspection.' }
  const checklist = cleanAnswers(input.checklist, RACK_CHECK_KEYS)

  if (Object.keys(checklist).length !== RACK_CHECK_KEYS.length) return { error: 'Answer every checklist item (yes, no or n/a).' }
  const prefix = rackPhotoPrefix(organizationId, rackId)
  const damage = []

  for (const item of (Array.isArray(input.damage) ? input.damage : []).slice(0, 100)) {
    const clean = cleanDamage(item, prefix)

    if ('error' in clean) return { error: clean.error }
    damage.push({ ...clean.row, reporter_name: '' })
  }

  return {
    data: { kind, inspected_on: dateOrNull(input.inspected_on) || '', inspector_name: text(input.inspector_name, 200) || '', checklist, notes: text(input.notes, 4000) || '' },
    damage
  }
}
