import { chemicalRights, viewGrant as chemicalView } from '@/lib/forgeChemicalAccess'
import { contractorRights } from '@/lib/forgeContractors'
import { craneRights } from '@/lib/forgeCraneAccess'
import type { EffectivePermission } from '@/lib/forgeEffectiveAccess'
import { grantOf, scopeLocations } from '@/lib/forgeEmergency'
import { envRights } from '@/lib/forgeEnvironmental'
import { forkliftRights } from '@/lib/forgeForkliftAccess'
import type { LegacyGrant, LegacyModule } from '@/lib/forgeLegacyRecords'
import { machineRights } from '@/lib/forgeMachineAccess'
import { mfgRights, viewGrant as mfgView } from '@/lib/forgeManufacturingAccess'
import { permitRights, viewGrant as permitView } from '@/lib/forgePermitAccess'
import { psmRights } from '@/lib/forgeProcessSafety'
import { viewGrant as warehouseView, warehouseRights } from '@/lib/forgeWarehouseAccess'

type Access = { effective: EffectivePermission[] }
type Reader = (organizationId: string, userId: string, access: Access) => Promise<LegacyGrant>

const permits: Reader = async (...who) => permitView(await permitRights(...who))

/** Where a person may read each module's 1.0 records: where they may view the module itself. */
const READERS: Record<LegacyModule, Reader> = {
  forklifts: async (...who) => (await forkliftRights(...who)).view,
  cranes: async (...who) => (await craneRights(...who)).view,
  machines: async (...who) => (await machineRights(...who)).view,
  hot_work: permits,
  confined_space: permits,
  heights: permits,
  electrical: permits,
  chemicals: async (...who) => chemicalView(await chemicalRights(...who)),
  warehouse: async (...who) => warehouseView(await warehouseRights(...who)),
  manufacturing: async (...who) => mfgView(await mfgRights(...who)),
  contractors: async (...who) => (await contractorRights(...who)).view,
  process_safety: async (...who) => (await psmRights(...who)).view,
  environmental: async (...who) => (await envRights(...who)).view,
  emergency_response: async (organizationId, userId, access) => {
    const view = grantOf(access, 'emergency_management.view')

    return view ? { locations: await scopeLocations(organizationId, userId, view) } : null
  },
  loto: async (organizationId, userId, access) => {
    const view = grantOf(access, 'loto.view')

    // Someone who sees only the equipment in their own care sees no 1.0 lockouts: those aren't linked to equipment.
    if (!view || !['organization', 'location', 'division'].includes(view.scope || '')) return null

    return { locations: await scopeLocations(organizationId, userId, view) }
  }
}

/** Every module's pages need its view permission, so nothing is read, or linked to, without it. */
const VIEW_KEYS: Record<LegacyModule, string> = {
  forklifts: 'forklifts.view',
  cranes: 'cranes.view',
  machines: 'machines.view',
  hot_work: 'permits.view',
  confined_space: 'permits.view',
  heights: 'permits.view',
  electrical: 'permits.view',
  chemicals: 'chemicals.view',
  warehouse: 'warehouse.view',
  manufacturing: 'manufacturing.view',
  contractors: 'contractor_safety.view',
  process_safety: 'process_safety.view',
  environmental: 'environmental.view',
  emergency_response: 'emergency_management.view',
  loto: 'loto.view'
}

export const legacyGrant = async (module: LegacyModule, organizationId: string, userId: string, access: Access): Promise<LegacyGrant> =>
  grantOf(access, VIEW_KEYS[module]) ? READERS[module](organizationId, userId, access) : null
