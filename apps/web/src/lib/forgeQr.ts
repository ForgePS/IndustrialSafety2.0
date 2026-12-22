import { createServiceRoleClient } from '@repo/supabase/server'

import type { EffectivePermission } from '@/lib/forgeEffectiveAccess'
import { assetWithinScope, getScopedAssets } from '@/lib/forgeAssets'
import { scopedVehicleIds, vehicleWithinScope } from '@/lib/forgeFleetAccess'
import { vehicleDisplayName } from '@/lib/forgeFleetRules'
import { selectAllPages, selectInChunks } from '@/lib/forgeInChunks'
import { getTenantScopeAssignments } from '@/lib/forgeScope'

/** QR targets that live at a location (scope follows the target's location): the target table per type. */
const PLACED_QR_TABLES: Record<string, string> = {
  warehouse_rack: 'forge_warehouse_racks',
  warehouse_dock: 'forge_warehouse_docks',
  mfg_line: 'forge_mfg_lines',
  supply_station: 'forge_supply_stations',
  sanitation_area: 'forge_sanitation_areas',
  pest_device: 'forge_sanitation_pest_devices'
}

export const getForgeQrBaseUrl = () => {
  const value =
    process.env.QR_BASE_URL ||
    process.env.NEXT_PUBLIC_APP_URL ||
    'http://localhost:3000'

  return value.replace(/\/+$/, '')
}

export const getForgeQrScanUrl = (token: string) =>
  getForgeQrBaseUrl() + '/q/' + encodeURIComponent(token)

/** Location ids the user may manage QR codes for, or null for every location in the company. */
export const getScopedLocationIds = async ({
  organizationId,
  userId,
  scope
}: {
  organizationId: string
  userId: string
  scope: string | null
}): Promise<string[] | null> => {
  if (scope === 'organization') return null
  if (scope !== 'location' && scope !== 'division') return []

  const { locationIds, divisionIds } = await getTenantScopeAssignments({ organizationId, userId })

  if (scope === 'location') return locationIds
  if (!divisionIds.length) return []

  const supabase = createServiceRoleClient() as any

  const { data } = await supabase
    .from('locations')
    .select('id')
    .eq('organization_id', organizationId)
    .in('division_id', divisionIds)

  return (data || []).map((row: any) => row.id)
}

export const locationWithinScope = async ({
  organizationId,
  userId,
  scope,
  locationId
}: {
  organizationId: string
  userId: string
  scope: string | null
  locationId: string
}) => {
  const allowed = await getScopedLocationIds({ organizationId, userId, scope })

  return allowed === null || allowed.includes(locationId)
}

/**
 * Whether a QR is inside the user's data scope. Asset QRs follow the asset's scope; vehicle QRs the vehicle's
 * fleet scope (vehicleWithinScope); location QRs follow the user's location (or division) assignments; form
 * QRs are company-wide, like the form library.
 */
export const qrCodeWithinScope = async ({
  organizationId,
  userId,
  scope,
  qrCode
}: {
  organizationId: string
  userId: string
  scope: string | null
  qrCode: {
    organization_id: string
    target_type: string
    target_id: string
  }
}) => {
  if (qrCode.organization_id !== organizationId) return false

  if (scope === 'organization') return true
  if (!scope) return false
  if (qrCode.target_type === 'form') return true

  // The emergency text sign-up sticker is for the whole company.
  if (qrCode.target_type === 'sms_signup') return scope === 'organization'

  // Waypoint Area Cards follow the area's location.
  if (qrCode.target_type === 'area') {
    const { data: area } = await (createServiceRoleClient() as any)
      .from('forge_areas')
      .select('location_id')
      .eq('organization_id', organizationId)
      .eq('id', qrCode.target_id)
      .maybeSingle()

    return Boolean(area) && locationWithinScope({ organizationId, userId, scope, locationId: area.location_id })
  }

  if (qrCode.target_type === 'location' || qrCode.target_type === 'unassigned') {
    return locationWithinScope({ organizationId, userId, scope, locationId: qrCode.target_id })
  }

  // A 1.0 sticker on one LOTO procedure follows the procedure's asset's location.
  if (qrCode.target_type === 'loto_procedure') {
    const { data: procedure } = await (createServiceRoleClient() as any)
      .from('forge_loto_procedures')
      .select('forge_assets(location_id)')
      .eq('organization_id', organizationId)
      .eq('id', qrCode.target_id)
      .maybeSingle()

    const locationId = procedure?.forge_assets?.location_id

    return Boolean(locationId) && locationWithinScope({ organizationId, userId, scope, locationId })
  }

  if (qrCode.target_type === 'vehicle') {
    const { data: vehicle } = await (createServiceRoleClient() as any)
      .from('forge_fleet_vehicles')
      .select('organization_id, location_id, division_id, assigned_driver_personnel_id')
      .eq('organization_id', organizationId)
      .eq('id', qrCode.target_id)
      .maybeSingle()

    return Boolean(vehicle) && vehicleWithinScope({ organizationId, userId, scope, vehicle })
  }

  // Port slice 24: rack and dock-door QRs follow the rack's or dock's location.
  // Port slice 25: production line QRs follow the line's location.
  // Port slice 28b: request station QRs follow the station's location.
  // Port slice 30c: sanitation area and pest device QRs follow the area's or device's location.
  if (PLACED_QR_TABLES[qrCode.target_type]) {
    const { data: row } = await (createServiceRoleClient() as any)
      .from(PLACED_QR_TABLES[qrCode.target_type])
      .select('location_id')
      .eq('organization_id', organizationId)
      .eq('id', qrCode.target_id)
      .maybeSingle()

    return Boolean(row) && locationWithinScope({ organizationId, userId, scope, locationId: row.location_id })
  }

  if (qrCode.target_type !== 'asset') return false

  const supabase = createServiceRoleClient() as any

  const { data: asset } = await supabase
    .from('forge_assets')
    .select('organization_id, custodian_user_id, location_id, division_id')
    .eq('organization_id', organizationId)
    .eq('id', qrCode.target_id)
    .maybeSingle()

  if (!asset) return false

  return assetWithinScope({
    organizationId,
    userId,
    scope,
    asset
  })
}

export const getScopedQrCodes = async ({
  organizationId,
  userId,
  permission
}: {
  organizationId: string
  userId: string
  permission: EffectivePermission
}) => {
  const supabase = createServiceRoleClient() as any

  let allowedAssetIds: Set<string> | null = null
  let allowedLocationIds: Set<string> | null = null
  let allowedVehicleIds: Set<string> | null = null

  if (permission.scope !== 'organization') {
    const [assets, locationIds, vehicleIds] = await Promise.all([
      getScopedAssets({
        organizationId,
        userId,
        permission,
        includeRetired: true
      }),
      getScopedLocationIds({ organizationId, userId, scope: permission.scope }),
      scopedVehicleIds({ organizationId, userId, scope: permission.scope })
    ])

    allowedAssetIds = new Set(assets.map((asset: any) => asset.id))
    allowedLocationIds = new Set(locationIds || [])
    allowedVehicleIds = new Set(vehicleIds || [])
  }

  const { data, error } = await selectAllPages<any>((from, to) =>
    supabase.from('forge_qr_codes').select('*').eq('organization_id', organizationId).neq('status', 'archived').order('name').order('id').range(from, to)
  )

  if (error) throw new Error('Unable to load managed QR codes: ' + error.message)

  // Port slice 24: rack and dock-door QRs, with each target's location (for scope) and display name.
  const warehouseIds = (type: string) => Array.from(new Set((data || []).filter((row: any) => row.target_type === type).map((row: any) => row.target_id as string)))
  const rackIds = warehouseIds('warehouse_rack')
  const dockIds = warehouseIds('warehouse_dock')
  const mfgLineIds = warehouseIds('mfg_line')
  const stationIds = warehouseIds('supply_station')
  const sanitationAreaIds = warehouseIds('sanitation_area')
  const pestDeviceIds = warehouseIds('pest_device')
  const lotoProcedureIds = warehouseIds('loto_procedure')
  const unassignedIds = warehouseIds('unassigned')

  // Target lookups by id, in slices so a company with thousands of QR codes stays under the URL and row limits.
  const targetsById = (table: string, columns: string, ids: string[]) =>
    selectInChunks<any>(ids, chunk => supabase.from(table).select(columns).eq('organization_id', organizationId).in('id', chunk).order('id'))

  const [racksResult, docksResult, linesResult, stationsResult, sanitationAreasResult, pestDevicesResult, lotoProceduresResult, unassignedResult] = await Promise.all([
    targetsById('forge_warehouse_racks', 'id, rack_number, label, location_id', rackIds),
    targetsById('forge_warehouse_docks', 'id, door_number, location_id', dockIds),
    targetsById('forge_mfg_lines', 'id, line_number, name, location_id', mfgLineIds),
    targetsById('forge_supply_stations', 'id, name, location_id', stationIds),
    targetsById('forge_sanitation_areas', 'id, name, location_id', sanitationAreaIds),
    targetsById('forge_sanitation_pest_devices', 'id, device_number, placement, location_id', pestDeviceIds),
    targetsById('forge_loto_procedures', 'id, procedure_number, title, forge_assets(location_id)', lotoProcedureIds),
    targetsById('locations', 'id, name', unassignedIds)
  ])

  const warehouseLocationById = new Map<string, string>()
  const warehouseNameById = new Map<string, { name: string; detail: string }>()

  for (const rack of (racksResult.data || []) as any[]) {
    warehouseLocationById.set(rack.id, rack.location_id)
    warehouseNameById.set(rack.id, { name: rack.label, detail: rack.rack_number })
  }

  for (const dock of (docksResult.data || []) as any[]) {
    warehouseLocationById.set(dock.id, dock.location_id)
    warehouseNameById.set(dock.id, { name: 'Dock door ' + dock.door_number, detail: dock.door_number })
  }

  for (const line of (linesResult.data || []) as any[]) {
    warehouseLocationById.set(line.id, line.location_id)
    warehouseNameById.set(line.id, { name: line.name, detail: line.line_number })
  }

  for (const station of (stationsResult.data || []) as any[]) {
    warehouseLocationById.set(station.id, station.location_id)
    warehouseNameById.set(station.id, { name: station.name, detail: 'Request station' })
  }

  for (const area of (sanitationAreasResult.data || []) as any[]) {
    warehouseLocationById.set(area.id, area.location_id)
    warehouseNameById.set(area.id, { name: area.name, detail: 'Sanitation area' })
  }

  for (const device of (pestDevicesResult.data || []) as any[]) {
    warehouseLocationById.set(device.id, device.location_id)
    warehouseNameById.set(device.id, { name: device.placement || device.device_number, detail: device.device_number })
  }

  // QRs copied from 1.0 stickers: one LOTO procedure (its asset's location), or nothing (the location its reports go to).
  for (const procedure of (lotoProceduresResult.data || []) as any[]) {
    if (procedure.forge_assets?.location_id) warehouseLocationById.set(procedure.id, procedure.forge_assets.location_id)
    warehouseNameById.set(procedure.id, { name: procedure.title, detail: procedure.procedure_number })
  }

  for (const location of (unassignedResult.data || []) as any[]) {
    warehouseLocationById.set(location.id, location.id)
    warehouseNameById.set(location.id, { name: 'Nothing (Forge 1.0)', detail: location.name })
  }

  const rows = (data || []).filter((row: any) => {
    if (!allowedAssetIds || !allowedLocationIds || !allowedVehicleIds) return true
    if (row.target_type === 'asset') return allowedAssetIds.has(row.target_id)
    if (row.target_type === 'vehicle') return allowedVehicleIds.has(row.target_id)
    if (row.target_type === 'location') return allowedLocationIds.has(row.target_id)
    if (row.target_type === 'form') return Boolean(permission.scope)
    if (row.target_type === 'sms_signup') return permission.scope === 'organization'
    if (PLACED_QR_TABLES[row.target_type] || row.target_type === 'loto_procedure' || row.target_type === 'unassigned') return warehouseLocationById.has(row.target_id) && allowedLocationIds.has(warehouseLocationById.get(row.target_id) as string)

    return false
  })

  const idsOf = (type: string): string[] =>
    Array.from(new Set(rows.filter((row: any) => row.target_type === type).map((row: any) => row.target_id as string)))

  const assetIds = idsOf('asset')
  const locationIds = idsOf('location')
  const formIds = idsOf('form')
  const vehicleIds = idsOf('vehicle')

  const [assetsResult, locationsResult, formsResult, vehiclesResult] = await Promise.all([
    targetsById('forge_assets', 'id, asset_number, name, status, location_id, division_id', assetIds),
    targetsById('locations', 'id, name, code', locationIds),
    targetsById('forge_form_templates', 'id, title, status', formIds),
    targetsById('forge_fleet_vehicles', 'id, vehicle_number, unit_number, year, make, model, status', vehicleIds)
  ])

  if (assetsResult.error) throw new Error('Unable to load QR asset targets: ' + assetsResult.error.message)
  if (locationsResult.error) throw new Error('Unable to load QR location targets: ' + locationsResult.error.message)
  if (formsResult.error) throw new Error('Unable to load QR form targets: ' + formsResult.error.message)
  if (vehiclesResult.error) throw new Error('Unable to load QR vehicle targets: ' + vehiclesResult.error.message)

  const assetById = new Map<string, any>((assetsResult.data || []).map((item: any) => [item.id, item]))
  const locationById = new Map<string, any>((locationsResult.data || []).map((item: any) => [item.id, item]))
  const formById = new Map<string, any>((formsResult.data || []).map((item: any) => [item.id, item]))
  const vehicleById = new Map<string, any>((vehiclesResult.data || []).map((item: any) => [item.id, item]))

  return rows.map((row: any) => {
    const targetAsset = row.target_type === 'asset' ? assetById.get(row.target_id) || null : null
    const targetLocation = row.target_type === 'location' ? locationById.get(row.target_id) || null : null
    const targetForm = row.target_type === 'form' ? formById.get(row.target_id) || null : null
    const targetVehicle = row.target_type === 'vehicle' ? vehicleById.get(row.target_id) || null : null

    return {
      ...row,
      targetAsset,
      targetLocation,
      targetForm,
      targetVehicle,
      targetName: (targetAsset?.name ||
        targetLocation?.name ||
        targetForm?.title ||
        (targetVehicle ? vehicleDisplayName(targetVehicle) : null) ||
        warehouseNameById.get(row.target_id)?.name ||
        null) as string | null,
      targetDetail: (targetAsset?.asset_number || targetLocation?.code || targetVehicle?.vehicle_number || warehouseNameById.get(row.target_id)?.detail || null) as string | null
    }
  })
}

export type QrTarget = {
  type:
    | 'asset'
    | 'location'
    | 'form'
    | 'vehicle'
    | 'area'
    | 'warehouse_rack'
    | 'warehouse_dock'
    | 'mfg_line'
    | 'supply_station'
    | 'sanitation_area'
    | 'pest_device'
    | 'loto_procedure'
    | 'unassigned'
    | 'sms_signup'
  id: string
  name: string
  detail: string | null
  href: string | null
  asset: any | null
}

/** The QR's target with a display name (asset, location, form template or fleet vehicle). */
export const getQrTarget = async ({
  organizationId,
  targetType,
  targetId
}: {
  organizationId: string
  targetType: string
  targetId: string
}): Promise<QrTarget | null> => {
  const supabase = createServiceRoleClient() as any

  if (targetType === 'asset') {
    const { data } = await supabase
      .from('forge_assets')
      .select('id, asset_number, name, status, retired_at, location_id')
      .eq('organization_id', organizationId)
      .eq('id', targetId)
      .maybeSingle()

    return data ? { type: 'asset', id: data.id, name: data.name, detail: data.asset_number, href: '/assets/' + data.id, asset: data } : null
  }

  if (targetType === 'location') {
    const { data } = await supabase
      .from('locations')
      .select('id, name, code')
      .eq('organization_id', organizationId)
      .eq('id', targetId)
      .maybeSingle()

    return data ? { type: 'location', id: data.id, name: data.name, detail: data.code || null, href: null, asset: null } : null
  }

  if (targetType === 'area') {
    const { data } = await supabase
      .from('forge_areas')
      .select('id, name, code, archived_at, locations(name)')
      .eq('organization_id', organizationId)
      .eq('id', targetId)
      .maybeSingle()

    return data
      ? {
          type: 'area',
          id: data.id,
          name: data.name,
          detail: [data.code, data.locations?.name, data.archived_at ? 'Archived' : null].filter(Boolean).join(' · ') || null,
          href: '/waypoint/' + data.id,
          asset: null
        }
      : null
  }

  if (targetType === 'vehicle') {
    const { data } = await supabase
      .from('forge_fleet_vehicles')
      .select('id, vehicle_number, unit_number, year, make, model, status, archived_at')
      .eq('organization_id', organizationId)
      .eq('id', targetId)
      .maybeSingle()

    return data
      ? { type: 'vehicle', id: data.id, name: vehicleDisplayName(data), detail: data.vehicle_number, href: '/fleet/vehicles/' + data.id, asset: null }
      : null
  }

  if (targetType === 'form') {
    const { data } = await supabase
      .from('forge_form_templates')
      .select('id, title, status')
      .eq('organization_id', organizationId)
      .eq('id', targetId)
      .maybeSingle()

    return data
      ? { type: 'form', id: data.id, name: data.title, detail: data.status === 'active' ? 'Published form' : 'Form (' + data.status + ')', href: '/forms/templates/' + data.id, asset: null }
      : null
  }

  if (targetType === 'warehouse_rack') {
    const { data } = await supabase.from('forge_warehouse_racks').select('id, rack_number, label').eq('organization_id', organizationId).eq('id', targetId).maybeSingle()

    return data ? { type: 'warehouse_rack', id: data.id, name: data.label, detail: data.rack_number, href: '/warehouse/racks/' + data.id, asset: null } : null
  }

  if (targetType === 'warehouse_dock') {
    const { data } = await supabase.from('forge_warehouse_docks').select('id, door_number').eq('organization_id', organizationId).eq('id', targetId).maybeSingle()

    return data ? { type: 'warehouse_dock', id: data.id, name: 'Dock door ' + data.door_number, detail: data.door_number, href: '/warehouse/docks/' + data.id, asset: null } : null
  }

  if (targetType === 'mfg_line') {
    const { data } = await supabase.from('forge_mfg_lines').select('id, line_number, name').eq('organization_id', organizationId).eq('id', targetId).maybeSingle()

    return data ? { type: 'mfg_line', id: data.id, name: data.name, detail: data.line_number, href: '/manufacturing/lines/' + data.id, asset: null } : null
  }

  if (targetType === 'supply_station') {
    const { data } = await supabase
      .from('forge_supply_stations')
      .select('id, name')
      .eq('organization_id', organizationId)
      .eq('id', targetId)
      .maybeSingle()

    return data
      ? {
          type: 'supply_station',
          id: data.id,
          name: data.name,
          detail: 'Supply request station',
          href: '/supplies/stations/' + data.id,
          asset: null
        }
      : null
  }

  if (targetType === 'loto_procedure') {
    const { data } = await supabase.from('forge_loto_procedures').select('id, procedure_number, title').eq('organization_id', organizationId).eq('id', targetId).maybeSingle()

    return data ? { type: 'loto_procedure', id: data.id, name: data.title, detail: data.procedure_number, href: '/loto/' + data.id, asset: null } : null
  }

  if (targetType === 'sms_signup') {
    return targetId === organizationId
      ? { type: 'sms_signup', id: organizationId, name: 'Emergency text alert sign-up', detail: 'Employees sign up for emergency texts', href: '/messaging/consents', asset: null }
      : null
  }

  if (targetType === 'unassigned') {
    const { data } = await supabase.from('locations').select('id, name').eq('organization_id', organizationId).eq('id', targetId).maybeSingle()

    return data ? { type: 'unassigned', id: data.id, name: 'Nothing (Forge 1.0)', detail: 'Reports go to ' + data.name, href: null, asset: null } : null
  }

  if (targetType === 'sanitation_area') {
    const { data } = await supabase.from('forge_sanitation_areas').select('id, name').eq('organization_id', organizationId).eq('id', targetId).maybeSingle()

    return data ? { type: 'sanitation_area', id: data.id, name: data.name, detail: 'Sanitation area', href: '/sanitation/areas/' + data.id, asset: null } : null
  }

  if (targetType === 'pest_device') {
    const { data } = await supabase
      .from('forge_sanitation_pest_devices')
      .select('id, device_number, placement')
      .eq('organization_id', organizationId)
      .eq('id', targetId)
      .maybeSingle()

    return data
      ? { type: 'pest_device', id: data.id, name: data.placement || data.device_number, detail: data.device_number, href: '/sanitation/pests/' + data.id, asset: null }
      : null
  }

  return null
}

/**
 * Active inspection templates and published forms of the company, for the QR action configuration
 * pickers (and the form target picker).
 */
export const getQrConfigOptions = async (organizationId: string) => {
  const supabase = createServiceRoleClient() as any

  const [{ data: templates, error: templatesError }, { data: forms, error: formsError }] = await Promise.all([
    supabase
      .from('forge_inspection_templates')
      .select('id, name, inspection_type')
      .eq('organization_id', organizationId)
      .eq('is_active', true)
      .order('name'),
    supabase
      .from('forge_form_templates')
      .select('id, title, category')
      .eq('organization_id', organizationId)
      .eq('status', 'active')
      .gt('current_version', 0)
      .is('archived_at', null)
      .order('title')
  ])

  if (templatesError) throw new Error('Unable to load inspection templates: ' + templatesError.message)
  if (formsError) throw new Error('Unable to load forms: ' + formsError.message)

  return {
    inspectionTemplates: (templates || []).map((item: any) => ({ id: item.id as string, label: item.name as string })),
    forms: (forms || []).map((item: any) => ({ id: item.id as string, label: (item.category ? item.title + ' · ' + item.category : item.title) as string }))
  }
}

export const getQrScanHistory = async ({
  organizationId,
  qrCodeId,
  limit = 100
}: {
  organizationId: string
  qrCodeId: string
  limit?: number
}) => {
  const supabase = createServiceRoleClient() as any

  const { data, error } = await supabase
    .from('forge_qr_scans')
    .select('*')
    .eq('organization_id', organizationId)
    .eq('qr_code_id', qrCodeId)
    .order('scanned_at', { ascending: false })
    .limit(Math.min(Math.max(limit, 1), 500))

  if (error) throw new Error('Unable to load QR scan history: ' + error.message)

  return data || []
}

/** Scan-log rows of the last N days (for the summary on the QR detail page). */
export const getQrScanEventsSince = async ({
  organizationId,
  qrCodeId,
  days = 30
}: {
  organizationId: string
  qrCodeId: string
  days?: number
}) => {
  const supabase = createServiceRoleClient() as any
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString()

  // A request returns at most 1,000 rows: read page by page, up to the same 10,000 as before.
  const { data, error } = await selectAllPages<any>((from, to) =>
    supabase
      .from('forge_qr_scans')
      .select('action, result, destination_path, scanned_at')
      .eq('organization_id', organizationId)
      .eq('qr_code_id', qrCodeId)
      .gte('scanned_at', since)
      .order('id')
      .range(from, to)
  )

  if (error) throw new Error('Unable to load QR scan summary: ' + error.message)

  return (data || []).slice(0, 10000)
}
