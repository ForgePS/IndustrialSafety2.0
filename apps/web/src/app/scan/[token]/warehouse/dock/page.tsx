import type { Metadata } from 'next'
import { redirect } from 'next/navigation'

import ScanPageShell from '@/components/scan/ScanPageShell'
import DockCheckForm from '@/components/warehouse/DockCheckForm'
import { scanPath } from '@/lib/forgeScanRules'
import type { LevelerType, Restraint } from '@/lib/forgeWarehouseRules'

import { loadScanWarehouseContext, scanWarehouseRights } from '../context'
import Notice from '../notice'

export const dynamic = 'force-dynamic'
export const metadata: Metadata = { title: 'Dock check', robots: { index: false, follow: false } }

/** Port slice 24: the dock check from a dock door's QR, for signed-in members with warehouse.inspect at its location. */
const ScanDockCheckPage = async ({ params }: { params: Promise<{ token: string }> }) => {
  const { token } = await params
  const loaded = await loadScanWarehouseContext(token, 'dock')

  if (loaded.kind === 'unavailable') redirect('/q/unavailable')
  const { qr, target, viewer } = loaded

  const shell = (children: React.ReactNode) => (
    <ScanPageShell qr={qr} target={target} viewer={viewer} title='Dock check' back>
      {children}
    </ScanPageShell>
  )

  if (loaded.kind !== 'dock') return shell(<Notice>This QR code is not for an active dock door.</Notice>)
  if (viewer.kind !== 'user') redirect(`/auth/login?next=${encodeURIComponent(`${scanPath(qr.token)}/warehouse/dock`)}`)
  const { dock } = loaded

  if (!(await scanWarehouseRights(qr, viewer, dock.location_id)).dockCheck) return shell(<Notice>You do not have permission to do dock checks here.</Notice>)
  if (dock.status === 'out_of_service') return shell(<Notice>Dock door {dock.door_number} is out of service. Do not use it.</Notice>)

  return shell(
    <DockCheckForm
      dockId={dock.id}
      scanToken={qr.token}
      dock={{ leveler_type: dock.leveler_type as LevelerType, restraint: dock.restraint as Restraint, has_lights: dock.has_lights, plate_capacity_lb: dock.plate_capacity_lb }}
      doneHref={scanPath(qr.token)}
    />
  )
}

export default ScanDockCheckPage
