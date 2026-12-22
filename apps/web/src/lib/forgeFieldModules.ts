import { createServiceRoleClient } from '@repo/supabase/server'

import * as cranes from '@/lib/forgeCraneAccess'
import type { FieldSession } from '@/lib/forgeField'
import type { MyRecord } from '@/lib/forgeFieldOpsRules'
import * as machines from '@/lib/forgeMachineAccess'
import * as manufacturing from '@/lib/forgeManufacturingAccess'
import { loadLine } from '@/lib/forgeManufacturingServer'
import * as warehouse from '@/lib/forgeWarehouseAccess'

/**
 * Field slice F8a: who may open the crane, machine, warehouse and manufacturing screens, and the few reads the modules
 * don't have. Records are loaded and written with the modules' own functions; every screen checks the rights at the
 * record's location, and the actions check them again.
 */

const db = () => createServiceRoleClient() as any

const hasModule = (session: FieldSession, route: string) => session.view.moduleRoutes.has(route)

/** The person's crane rights, or null when the company or the person doesn't have the module. */
export const fieldCraneRights = async (session: FieldSession) => {
  if (!hasModule(session, '/cranes')) return null
  const rights = await cranes.craneRights(session.organizationId, session.userId, session.access)

  return cranes.viewGrant(rights) ? rights : null
}

export const fieldMachineRights = async (session: FieldSession) => {
  if (!hasModule(session, '/machines')) return null
  const rights = await machines.machineRights(session.organizationId, session.userId, session.access)

  return machines.viewGrant(rights) ? rights : null
}

export const fieldWarehouseRights = async (session: FieldSession) => {
  if (!hasModule(session, '/warehouse')) return null
  const rights = await warehouse.warehouseRights(session.organizationId, session.userId, session.access)

  return warehouse.viewGrant(rights) ? rights : null
}

export const fieldMfgRights = async (session: FieldSession) => {
  if (!hasModule(session, '/manufacturing')) return null
  const rights = await manufacturing.mfgRights(session.organizationId, session.userId, session.access)

  return manufacturing.viewGrant(rights) ? rights : null
}

/** One rack the person may see (not removed), with what they may do there. The module's loader checks only the company. */
export const fieldRack = async (session: FieldSession, rackId: string) => {
  const rights = await fieldWarehouseRights(session)
  const rack = rights ? await warehouse.loadRack(session.organizationId, rackId) : null

  if (!rights || !rack || rack.status === 'removed') return null
  const here = warehouse.rightsAt(rights, rack.location_id)

  return here.view ? { rack, here } : null
}

export const fieldDock = async (session: FieldSession, dockId: string) => {
  const rights = await fieldWarehouseRights(session)
  const dock = rights ? await warehouse.loadDock(session.organizationId, dockId) : null

  if (!rights || !dock || dock.archived_at) return null
  const here = warehouse.rightsAt(rights, dock.location_id)

  return here.view ? { dock, here } : null
}

/** The location's name on list rows, only when the list spans several. */
export const placeName = (session: FieldSession, locationId: string | null) =>
  session.locationId || session.locations.length < 2 ? null : session.locations.find(location => location.id === locationId)?.name || null

/** The crane and machine screens of a piece of equipment, for its Field page (reached by scanning its QR code). */
export const equipmentModuleLinks = async (session: FieldSession, assetId: string) => {
  const [craneRights, machineRights] = await Promise.all([fieldCraneRights(session), fieldMachineRights(session)])
  const [crane, machine] = await Promise.all([craneRights ? cranes.craneForAsset(session.organizationId, assetId) : null, machineRights ? machines.machineForAsset(session.organizationId, assetId) : null])
  const links: Array<{ key: string; label: string; detail: string; href: string }> = []

  if (crane && cranes.rightsAt(craneRights!, crane.asset.location_id).view) links.push({ key: 'crane', label: 'Crane checks', detail: 'Shift inspection and defects', href: `/field/cranes/${crane.id}` })
  if (machine && machines.rightsAt(machineRights!, machine.asset.location_id).view) links.push({ key: 'machine', label: 'Machine checks', detail: 'Pre-use inspection and defects', href: `/field/machines/${machine.id}` })

  return links
}

type RecordSource = { route: string; label: string; load: () => Promise<MyRecord[]> }

/** What the person has done in the four modules, for My records. Links go to the full site's record, for people who may open it. */
export const moduleRecordSources = (session: FieldSession, limit: number): RecordSource[] => {
  const { organizationId, userId } = session
  const link = (permission: string, href: string) => (session.view.permissions.has(permission) ? href : null)

  const mine = async (table: string, columns: string, who: string, at: string) => {
    const { data, error } = await db().from(table).select(columns).eq('organization_id', organizationId).eq(who, userId).order(at, { ascending: false }).limit(limit)

    if (error) throw new Error(error.message)

    return (data || []) as any[]
  }

  return [
    {
      route: '/cranes',
      label: 'crane inspections',
      load: async () =>
        (await mine('forge_crane_inspections', 'id, kind, result, performed_at, forge_assets(name, asset_number)', 'performed_by_user_id', 'performed_at')).map(row => ({
          kind: 'crane_check',
          id: row.id,
          title: `${row.kind === 'periodic' ? 'Periodic' : 'Shift'} inspection${row.forge_assets?.name ? ` · ${row.forge_assets.name}` : ''}`,
          number: row.forge_assets?.asset_number || null,
          status: row.result,
          at: row.performed_at,
          href: link('cranes.view', `/cranes/inspections/${row.id}`)
        }))
    },
    {
      route: '/machines',
      label: 'machine inspections',
      load: async () =>
        (await mine('forge_machine_inspections', 'id, kind, result, performed_at, forge_assets(name, asset_number)', 'performed_by_user_id', 'performed_at')).map(row => ({
          kind: 'machine_check',
          id: row.id,
          title: `${row.kind === 'periodic' ? 'Periodic' : 'Pre-use'} inspection${row.forge_assets?.name ? ` · ${row.forge_assets.name}` : ''}`,
          number: row.forge_assets?.asset_number || null,
          status: row.result,
          at: row.performed_at,
          href: link('machines.view', `/machines/inspections/${row.id}`)
        }))
    },
    {
      route: '/warehouse',
      label: 'warehouse checks',
      load: async () => {
        const [racks, damage, docks] = await Promise.all([
          mine('forge_warehouse_rack_inspections', 'id, rack_id, result, created_at, forge_warehouse_racks(rack_number, label)', 'created_by', 'created_at'),
          mine('forge_warehouse_rack_damage', 'id, rack_id, severity, created_at, forge_warehouse_racks(rack_number, label)', 'reported_by_user_id', 'created_at'),
          mine('forge_warehouse_dock_checks', 'id, dock_id, check_number, trailer_number, result, checked_at, forge_warehouse_docks(door_number)', 'checked_by_user_id', 'checked_at')
        ])

        return [
          ...racks.map((row): MyRecord => ({
            kind: 'warehouse_check',
            id: row.id,
            title: `Rack inspection · ${row.forge_warehouse_racks?.label || 'Rack'}`,
            number: row.forge_warehouse_racks?.rack_number || null,
            status: row.result,
            at: row.created_at,
            href: link('warehouse.view', `/warehouse/racks/${row.rack_id}`)
          })),
          ...damage.map((row): MyRecord => ({
            kind: 'warehouse_check',
            id: row.id,
            title: `Rack damage · ${row.forge_warehouse_racks?.label || 'Rack'}`,
            number: row.forge_warehouse_racks?.rack_number || null,
            status: row.severity,
            at: row.created_at,
            href: link('warehouse.view', `/warehouse/racks/${row.rack_id}`)
          })),
          ...docks.map((row): MyRecord => ({
            kind: 'warehouse_check',
            id: row.id,
            title: `Dock check · door ${row.forge_warehouse_docks?.door_number || ''}, trailer ${row.trailer_number}`,
            number: row.check_number,
            status: row.result,
            at: row.checked_at,
            href: link('warehouse.view', `/warehouse/docks/${row.dock_id}`)
          }))
        ]
      }
    },
    {
      route: '/manufacturing',
      label: 'line checks',
      load: async () => {
        const [checks, stops] = await Promise.all([
          mine('forge_mfg_startup_checks', 'id, line_id, check_number, result, created_at, forge_mfg_lines(name)', 'checked_by_user_id', 'created_at'),
          mine('forge_mfg_safety_stops', 'id, stop_number, status, created_at, forge_mfg_lines(name)', 'stopped_by_user_id', 'created_at')
        ])

        return [
          ...checks.map((row): MyRecord => ({
            kind: 'line_check',
            id: row.id,
            title: `Startup check · ${row.forge_mfg_lines?.name || 'Line'}`,
            number: row.check_number,
            status: row.result,
            at: row.created_at,
            href: link('manufacturing.view', `/manufacturing/lines/${row.line_id}`)
          })),
          ...stops.map((row): MyRecord => ({
            kind: 'line_check',
            id: row.id,
            title: `Safety stop · ${row.forge_mfg_lines?.name || 'Line'}`,
            number: row.stop_number,
            status: row.status,
            at: row.created_at,
            href: link('manufacturing.view', `/manufacturing/stops/${row.id}`)
          }))
        ]
      }
    }
  ]
}

/** One production line the person may see (not retired), with what they may do there. */
export const fieldLine = async (session: FieldSession, lineId: string) => {
  const rights = await fieldMfgRights(session)
  const line = rights ? await loadLine(session.organizationId, lineId) : null

  if (!rights || !line || line.status === 'archived') return null
  const here = manufacturing.rightsAt(rights, line.location_id)

  return here.view ? { line, here } : null
}
