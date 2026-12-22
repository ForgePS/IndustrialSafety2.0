import type { PrintItem, RecordValues } from './forgeRecordLabels.ts'

/**
 * Port slice 32c: what each module puts on a record's label (pure), from 1.0's field maps (industrial-web
 * lib/module-print-fields.ts), with 2.0's columns. "title" and "qr" are always printed; the other details are offered
 * in the dialog, unticked unless the module lists them in its defaults.
 */

type Row = Record<string, any>

const text = (value: unknown) => (value == null ? '' : String(value).trim())

const put = (out: RecordValues, key: string, value: unknown) => {
  const v = text(value)

  if (v) out[key] = v
}

/** The record's own location and division go along (slice 32d), so routing rules can pick the printer near it. */
const item = (recordId: unknown, title: string, values: RecordValues, record: Row = {}): PrintItem => ({
  recordId: text(recordId) || null,
  title,
  values,
  ...(record.location_id ? { locationId: text(record.location_id) } : {}),
  ...(record.division_id ? { divisionId: text(record.division_id) } : {})
})

/** The QR link, when the record has one. */
const withQr = (values: RecordValues, qr: string | null | undefined) => {
  if (qr) values.qr = qr

  return values
}

export const assetLabel = (asset: Row, opts: { location?: string | null; qr?: string | null } = {}) => {
  const name = text(asset.name)
  const number = text(asset.asset_number || asset.barcode)
  const out: RecordValues = {}

  put(out, 'title', name || number || 'Equipment')
  put(out, 'assetTag', number)
  put(out, 'location', opts.location)
  put(out, 'type', asset.asset_type)
  put(out, 'manufacturer', asset.manufacturer)
  put(out, 'model', asset.model)
  put(out, 'serialNumber', asset.serial_number)

  return item(asset.id, out.title, withQr(out, opts.qr), asset)
}

export const ASSET_DEFAULTS = ['assetTag']

/** 1.0 put the procedure's equipment as the title and its own step descriptions as an optional detail. */
export const lotoLabel = (procedure: Row, opts: { equipment?: string | null; qr?: string | null; description?: string | null } = {}) => {
  const title = text(opts.equipment) || text(procedure.title) || 'LOTO'
  const out: RecordValues = {}

  put(out, 'title', title)
  put(out, 'procedure', procedure.procedure_number)
  put(out, 'revision', procedure.revision_number)
  put(out, 'status', procedure.status)
  put(out, 'description', opts.description)

  return item(procedure.id, title, withQr(out, opts.qr), { ...procedure.forge_assets, ...(procedure.location_id ? { location_id: procedure.location_id } : {}) })
}

export const LOTO_DEFAULTS = ['procedure']

export const personnelLabel = (person: Row, opts: { department?: string | null; location?: string | null; url?: string | null } = {}) => {
  const name =
    text(person.preferred_name && person.last_name ? `${person.preferred_name} ${person.last_name}` : '') ||
    [person.first_name, person.last_name].map(text).filter(Boolean).join(' ') ||
    'Personnel'

  const out: RecordValues = {}

  put(out, 'title', name)
  put(out, 'employeeNumber', person.employee_number)
  put(out, 'jobTitle', person.job_title)
  put(out, 'department', opts.department)
  put(out, 'site', opts.location)

  return item(person.id, name, withQr(out, opts.url), person)
}

export const PERSONNEL_DEFAULTS = ['employeeNumber']

export const inspectionLabel = (inspection: Row, opts: { location?: string | null; url?: string | null } = {}) => {
  const title = text(inspection.template_name_snapshot) || text(inspection.inspection_number) || 'Inspection'
  const out: RecordValues = {}

  put(out, 'title', title)
  put(out, 'number', inspection.inspection_number)
  put(out, 'status', inspection.status)
  put(out, 'date', inspection.inspection_date)
  put(out, 'location', opts.location)

  return item(inspection.id, title, withQr(out, opts.url), inspection)
}

export const INSPECTION_DEFAULTS = ['number']

/** 1.0 printed the case number, year, establishment and status; never the employee's name. */
export const oshaCaseLabel = (record: Row, opts: { establishment?: string | null } = {}) => {
  const number = text(record.case_number)
  const title = number ? `OSHA ${number}` : 'OSHA Case'
  const out: RecordValues = {}

  put(out, 'title', title)
  put(out, 'year', record.calendar_year)
  put(out, 'establishment', opts.establishment)
  put(out, 'status', record.status)

  return item(record.id, title, out, record)
}

export const OSHA_DEFAULTS = ['year']

export const emergencyLabel = (plan: Row) => {
  const title = text(plan.title) || 'Emergency record'
  const out: RecordValues = {}

  put(out, 'title', title)
  put(out, 'type', plan.kind)
  put(out, 'location', plan.locations?.name || plan.location)
  put(out, 'status', plan.status)
  put(out, 'eventDate', plan.event_date)
  put(out, 'reviewDue', plan.review_due_on)

  return item(plan.id, title, out, plan)
}

export const EMERGENCY_DEFAULTS = ['type']

export const sanitationAreaLabel = (area: Row, opts: { zone?: string | null; qr?: string | null } = {}) => {
  const name = text(area.name) || 'Sanitation area'
  const out: RecordValues = {}

  put(out, 'title', name)
  put(out, 'zone', opts.zone)
  put(out, 'building', area.building)
  put(out, 'type', area.area_type)

  return item(area.id, name, withQr(out, opts.qr), area)
}

export const SANITATION_AREA_DEFAULTS = ['zone']

export const pestDeviceLabel = (device: Row, opts: { location?: string | null; qr?: string | null } = {}) => {
  const name = text(device.device_number) || 'Pest device'
  const out: RecordValues = {}

  put(out, 'title', name)
  put(out, 'type', device.device_type)
  put(out, 'placement', device.placement)
  put(out, 'location', opts.location)
  put(out, 'status', device.status)

  return item(device.id, name, withQr(out, opts.qr), device)
}

export const PEST_DEVICE_DEFAULTS = ['type']

/** 1.0's DOT vehicle label (vehicles are in Fleet in 2.0): unit, VIN, plate. */
export const vehicleLabel = (vehicle: Row, opts: { qr?: string | null } = {}) => {
  const title = text(vehicle.unit_number || vehicle.vehicle_number) || text(vehicle.vin).slice(-6) || 'Vehicle'
  const out: RecordValues = {}

  put(out, 'title', title)
  put(out, 'vehicle', [vehicle.year, vehicle.make, vehicle.model].map(text).filter(Boolean).join(' '))
  put(out, 'vin', vehicle.vin)
  put(out, 'plate', vehicle.license_plate)
  put(out, 'status', vehicle.status)

  return item(vehicle.id, title, withQr(out, opts.qr), vehicle)
}

export const VEHICLE_DEFAULTS = ['vin', 'plate']

export const supplyItemLabel = (supply: Row) => {
  const name = text(supply.name) || 'Supply'
  const out: RecordValues = {}

  put(out, 'title', name)
  put(out, 'itemNumber', supply.item_number || supply.sku)
  put(out, 'manufacturer', supply.manufacturer)
  put(out, 'model', supply.model)
  put(out, 'unit', supply.unit_of_measure)

  return item(supply.id, name, out, supply)
}

export const SUPPLY_ITEM_DEFAULTS = ['itemNumber']

/** 1.0's QR station label: the station's name, "Scan to request supplies", and its QR code. */
export const supplyStationLabel = (station: Row, opts: { qr?: string | null } = {}) => {
  const name = text(station.name) || 'Supply station'
  const out: RecordValues = { brand: 'FORGE', subtitle: 'Scan to request supplies' }

  put(out, 'title', name)
  put(out, 'workArea', station.work_area)

  return item(station.id, name, withQr(out, opts.qr), station)
}

export const SUPPLY_STATION_DEFAULTS = ['workArea']

/** 1.0's training portal label: FORGE, the portal's name, "Scan to open training" and its link. */
export const trainingPortalLabel = (link: { id?: string | null; name?: string | null; url: string }) => {
  const title = text(link.name) || 'Training Portal'

  return item(link.id, title, { title, brand: 'FORGE', subtitle: 'Scan to open training', qr: link.url })
}
