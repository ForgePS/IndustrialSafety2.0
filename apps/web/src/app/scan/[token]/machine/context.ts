import { getEffectiveTenantAccess } from '@/lib/forgeEffectiveAccess'
import { machineForAsset, machineRights, rightsAt } from '@/lib/forgeMachineAccess'
import type { ScanQr, ScanTarget } from '@/lib/forgeScanContext'
import { loadScanQr, loadScanTarget, resolveScanViewer } from '@/lib/forgeScanContext'
import type { ScanViewer } from '@/lib/forgeScanRules'

/**
 * Port slice 21: everything a QR pre-use machine inspection needs, loaded fresh from the token on every page load and
 * every submit. The asset must still have a machine profile and be in service.
 */

type LoadedMachine = NonNullable<Awaited<ReturnType<typeof machineForAsset>>>

export type ScanMachineContext =
  | { kind: 'unavailable' }
  | { kind: 'not_machine'; qr: ScanQr; target: ScanTarget; viewer: ScanViewer }
  | { kind: 'blocked'; qr: ScanQr; target: ScanTarget; viewer: ScanViewer; machine: LoadedMachine; retired: boolean }
  | { kind: 'ok'; qr: ScanQr; target: ScanTarget; viewer: ScanViewer; machine: LoadedMachine }

export const loadScanMachineContext = async (token: string): Promise<ScanMachineContext> => {
  const qr = await loadScanQr(String(token || ''))

  if (!qr) return { kind: 'unavailable' }

  const target = await loadScanTarget(qr)

  if (!target) return { kind: 'unavailable' }

  const viewer = await resolveScanViewer(qr)

  if (target.type !== 'asset') return { kind: 'not_machine', qr, target, viewer }

  const machine = await machineForAsset(qr.organizationId, target.id)

  if (!machine) return { kind: 'not_machine', qr, target, viewer }

  const retired = Boolean(machine.asset.retired_at) || machine.asset.status === 'retired'

  if (retired || machine.asset.status === 'out_of_service') return { kind: 'blocked', qr, target, viewer, machine, retired }

  return { kind: 'ok', qr, target, viewer, machine }
}

/**
 * Who may do the pre-use inspection from the QR: an employee identified by number on this QR, or a signed-in member
 * whose machines.inspect (or machines.manage) reaches the machine's location. The inspector is always the viewer.
 */
export const viewerMayInspectMachine = async (qr: ScanQr, viewer: ScanViewer, machine: LoadedMachine) => {
  if (viewer.kind === 'employee') return true
  if (viewer.kind !== 'user') return false
  const access = await getEffectiveTenantAccess({ organizationId: qr.organizationId, userId: viewer.userId })
  const here = rightsAt(await machineRights(qr.organizationId, viewer.userId, access), machine.asset.location_id)

  return here.inspect || here.manage
}
