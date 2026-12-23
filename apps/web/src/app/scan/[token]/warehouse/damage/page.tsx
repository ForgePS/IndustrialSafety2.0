import type { Metadata } from 'next'
import { redirect } from 'next/navigation'

import ScanPageShell from '@/components/scan/ScanPageShell'
import ReportDamageForm from '@/components/warehouse/ReportDamageForm'
import { appPath } from '@/lib/appPath'
import { recordScanEvent } from '@/lib/forgeScanContext'
import { scanPath } from '@/lib/forgeScanRules'

import { loadScanWarehouseContext, scanWarehouseRights } from '../context'
import Notice from '../notice'

export const dynamic = 'force-dynamic'
export const metadata: Metadata = { title: 'Report rack damage', robots: { index: false, follow: false } }

/**
 * Port slice 24: report rack damage from the rack's QR, in the same access modes as the machine defect report: an
 * employee identified by number, or a signed-in member with a warehouse permission at the rack's location.
 * Anonymous viewers identify first and come back through ?next=warehouse-damage.
 */
const ScanRackDamagePage = async ({ params }: { params: Promise<{ token: string }> }) => {
  const { token } = await params
  const loaded = await loadScanWarehouseContext(token, 'rack')

  if (loaded.kind === 'unavailable') redirect('/q/unavailable')
  const { qr, target, viewer } = loaded

  const shell = (children: React.ReactNode) => (
    <ScanPageShell qr={qr} target={target} viewer={viewer} title='Report rack damage' back>
      {children}
    </ScanPageShell>
  )

  if (loaded.kind !== 'rack') return shell(<Notice>This QR code is not for an active rack.</Notice>)

  if (viewer.kind === 'anonymous') {
    if (qr.accessMode === 'signed_in') redirect(`/auth/login?next=${encodeURIComponent(`${scanPath(qr.token)}/warehouse/damage`)}`)
    redirect(`${scanPath(qr.token)}?next=warehouse-damage`)
  }

  const { rack } = loaded

  if (!(await scanWarehouseRights(qr, viewer, rack.location_id)).report) {
    await recordScanEvent({ qr, action: 'report_issue', viewer, result: 'denied', recordType: 'warehouse_rack', recordId: rack.id, metadata: { kind: 'warehouse_rack_damage' } })

    return shell(<Notice>You do not have permission to report rack damage here. Ask your supervisor.</Notice>)
  }

  return shell(
    <div className='flex flex-col gap-4'>
      {rack.status === 'out_of_service' ? (
        <p className='rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-800' data-scan-rack-oos>
          <strong>OUT OF SERVICE.</strong> Do not load or unload this rack. You can still report more damage.
        </p>
      ) : null}
      <ReportDamageForm rackId={rack.id} scanToken={qr.token} uploadUrl={appPath(`${scanPath(qr.token)}/warehouse/photos`)} doneHref={scanPath(qr.token)} />
    </div>
  )
}

export default ScanRackDamagePage
