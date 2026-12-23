import type { Metadata } from 'next'
import { redirect } from 'next/navigation'

import ScanPageShell from '@/components/scan/ScanPageShell'
import RackInspectionForm from '@/components/warehouse/RackInspectionForm'
import { appPath } from '@/lib/appPath'
import { scanPath } from '@/lib/forgeScanRules'
import { companyTimeZone } from '@/lib/forgeWarehouseAccess'
import { todayIn } from '@/lib/forgeWarehouseRules'

import { loadScanWarehouseContext, scanWarehouseRights } from '../context'
import Notice from '../notice'

export const dynamic = 'force-dynamic'
export const metadata: Metadata = { title: 'Inspect this rack', robots: { index: false, follow: false } }

/** Port slice 24: the rack inspection from the rack's QR, for signed-in members with warehouse.inspect at its location. */
const ScanRackInspectPage = async ({ params }: { params: Promise<{ token: string }> }) => {
  const { token } = await params
  const loaded = await loadScanWarehouseContext(token, 'rack')

  if (loaded.kind === 'unavailable') redirect('/q/unavailable')
  const { qr, target, viewer } = loaded

  const shell = (children: React.ReactNode) => (
    <ScanPageShell qr={qr} target={target} viewer={viewer} title='Inspect this rack' back>
      {children}
    </ScanPageShell>
  )

  if (loaded.kind !== 'rack') return shell(<Notice>This QR code is not for an active rack.</Notice>)
  if (viewer.kind !== 'user') redirect(`/auth/login?next=${encodeURIComponent(`${scanPath(qr.token)}/warehouse/inspect`)}`)
  if (!(await scanWarehouseRights(qr, viewer, loaded.rack.location_id)).inspect) return shell(<Notice>You do not have permission to inspect racks here.</Notice>)

  return shell(
    <RackInspectionForm
      rackId={loaded.rack.id}
      scanToken={qr.token}
      today={todayIn(await companyTimeZone(qr.organizationId))}
      uploadUrl={appPath(`${scanPath(qr.token)}/warehouse/photos`)}
      doneHref={scanPath(qr.token)}
    />
  )
}

export default ScanRackInspectPage
