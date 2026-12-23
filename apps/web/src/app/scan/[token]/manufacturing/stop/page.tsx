import type { Metadata } from 'next'
import { redirect } from 'next/navigation'

import ReportStopForm from '@/components/manufacturing/ReportStopForm'
import ScanPageShell from '@/components/scan/ScanPageShell'
import { appPath } from '@/lib/appPath'
import { lineMachines } from '@/lib/forgeManufacturingServer'
import { recordScanEvent } from '@/lib/forgeScanContext'
import { scanPath } from '@/lib/forgeScanRules'

import { loadScanMfgContext, scanMfgRights } from '../context'
import Notice from '../notice'

export const dynamic = 'force-dynamic'
export const metadata: Metadata = { title: 'Report a safety stop', robots: { index: false, follow: false } }

/**
 * Port slice 25: report a safety stop from the line's QR: an employee identified by number, a signed-in member with a
 * manufacturing right at the line's location, or, on a public QR, anyone who gives their name. On an employee-number
 * QR an unidentified viewer identifies first and comes back through ?next=mfg-stop.
 */
const ScanStopPage = async ({ params }: { params: Promise<{ token: string }> }) => {
  const { token } = await params
  const loaded = await loadScanMfgContext(token)

  if (loaded.kind === 'unavailable') redirect('/q/unavailable')
  const { qr, target, viewer } = loaded

  const shell = (children: React.ReactNode) => (
    <ScanPageShell qr={qr} target={target} viewer={viewer} title='Report a safety stop' back>
      {children}
    </ScanPageShell>
  )

  if (loaded.kind !== 'line') return shell(<Notice>This QR code is not for an active production line.</Notice>)

  if (viewer.kind === 'anonymous' && qr.accessMode !== 'public_report') {
    if (qr.accessMode === 'signed_in') redirect(`/auth/login?next=${encodeURIComponent(`${scanPath(qr.token)}/manufacturing/stop`)}`)
    redirect(`${scanPath(qr.token)}?next=mfg-stop`)
  }

  const { line } = loaded

  if (!(await scanMfgRights(qr, viewer, line.location_id)).report) {
    await recordScanEvent({ qr, action: 'report_issue', viewer, result: 'denied', recordType: 'mfg_line', recordId: line.id, metadata: { kind: 'mfg_safety_stop' } })

    return shell(<Notice>You do not have permission to report safety stops on this line. Tell your supervisor in person.</Notice>)
  }

  const machines = (await lineMachines(qr.organizationId, [line.id])).map(item => ({
    asset_id: item.asset_id,
    label: item.asset ? `${item.asset.asset_number} ${item.asset.name}` : 'Machine',
    station: item.station
  }))

  return shell(
    <div className='flex flex-col gap-4'>
      <p className='rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-800'>
        <strong>Stop the line first.</strong> If someone is hurt, get help and call your emergency number before you fill this in.
      </p>
      <ReportStopForm
        lineId={line.id}
        machines={machines}
        uploadUrl={viewer.kind === 'anonymous' ? null : appPath(`${scanPath(qr.token)}/manufacturing/photos`)}
        doneHref={scanPath(qr.token)}
        scanToken={qr.token}
        needsName={viewer.kind === 'anonymous'}
      />
    </div>
  )
}

export default ScanStopPage
