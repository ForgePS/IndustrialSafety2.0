import type { Metadata } from 'next'
import { redirect } from 'next/navigation'

import StartupCheckForm from '@/components/manufacturing/StartupCheckForm'
import ScanPageShell from '@/components/scan/ScanPageShell'
import { todayIn } from '@/lib/forgeManufacturingRules'
import { companyTimeZone, loadMfgSettings, startupCrew } from '@/lib/forgeManufacturingServer'
import { recordScanEvent } from '@/lib/forgeScanContext'
import { scanPath } from '@/lib/forgeScanRules'

import { loadScanMfgContext, scanMfgRights } from '../context'
import Notice from '../notice'

export const dynamic = 'force-dynamic'
export const metadata: Metadata = { title: 'Startup check', robots: { index: false, follow: false } }

/** Port slice 25: the pre-shift startup check from the line's QR, for signed-in members who operate lines at its location. */
const ScanStartupPage = async ({ params }: { params: Promise<{ token: string }> }) => {
  const { token } = await params
  const loaded = await loadScanMfgContext(token)

  if (loaded.kind === 'unavailable') redirect('/q/unavailable')
  const { qr, target, viewer } = loaded

  const shell = (children: React.ReactNode) => (
    <ScanPageShell qr={qr} target={target} viewer={viewer} title='Startup check' back>
      {children}
    </ScanPageShell>
  )

  if (loaded.kind !== 'line') return shell(<Notice>This QR code is not for an active production line.</Notice>)
  if (viewer.kind !== 'user') redirect(`/auth/login?next=${encodeURIComponent(`${scanPath(qr.token)}/manufacturing/startup`)}`)
  const { line } = loaded

  if (!(await scanMfgRights(qr, viewer, line.location_id)).operate) {
    await recordScanEvent({ qr, action: 'inspection_start', viewer, result: 'denied', recordType: 'mfg_line', recordId: line.id, metadata: { kind: 'mfg_startup_check' } })

    return shell(<Notice>You do not have permission to do startup checks on this line. Ask your supervisor.</Notice>)
  }

  const [timeZone, settings, people] = await Promise.all([companyTimeZone(qr.organizationId), loadMfgSettings(qr.organizationId), startupCrew(qr.organizationId, line)])

  return shell(
    <div className='flex flex-col gap-4'>
      {line.status === 'safety_hold' ? (
        <p className='rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-800' data-scan-line-hold>
          <strong>SAFETY HOLD.</strong> {line.hold_reason || 'Do not run the line.'} A passing check releases a hold from a failed startup check; a hold from a safety stop needs a manager.
        </p>
      ) : null}
      <StartupCheckForm
        lineId={line.id}
        shifts={line.shifts}
        today={todayIn(timeZone)}
        crew={people.crew}
        gaps={people.gaps}
        blockUntrained={settings.block_untrained_crew}
        doneHref={scanPath(qr.token)}
        scanToken={qr.token}
      />
    </div>
  )
}

export default ScanStartupPage
