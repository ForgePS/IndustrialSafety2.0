import type { Metadata } from 'next'
import { redirect } from 'next/navigation'

import { submitScanMachineDefectAction } from '../actions'
import { loadScanMachineContext, viewerMayInspectMachine } from '../context'
import ScanMachineDefectForm from '@/components/machines/ScanMachineDefectForm'
import ScanPageShell from '@/components/scan/ScanPageShell'
import { loadMachineSettings, loadSafeguards } from '@/lib/forgeMachineAccess'
import { MACHINE_TYPES } from '@/lib/forgeMachineRules'
import { scanPath } from '@/lib/forgeScanRules'

export const dynamic = 'force-dynamic'
export const metadata: Metadata = { title: 'Report a machine defect', robots: { index: false, follow: false } }

const Notice = ({ children }: { children: React.ReactNode }) => (
  <div className='rounded-lg border border-red-300 bg-red-50 p-4 text-sm text-red-800' data-testid='scan-machine-notice'>
    {children}
  </div>
)

/**
 * Port slice 21 follow-up: report a machine defect from the machine's QR, no login. Employees identified by number (or
 * signed-in members with machines.inspect at the machine's location) report as themselves; anonymous viewers identify
 * first and come back through ?next=machine-defect. A machine already out of service can still get defects reported.
 */
const ScanMachineDefectPage = async ({ params }: { params: Promise<{ token: string }> }) => {
  const { token } = await params
  const loaded = await loadScanMachineContext(token)

  if (loaded.kind === 'unavailable') redirect('/q/unavailable')

  const { qr, target, viewer } = loaded

  const shell = (children: React.ReactNode) => (
    <ScanPageShell qr={qr} target={target} viewer={viewer} title='Report a machine defect' back>
      {children}
    </ScanPageShell>
  )

  if (loaded.kind === 'not_machine') return shell(<Notice>This QR code is not for a machine.</Notice>)
  if (loaded.kind === 'blocked' && loaded.retired) return shell(<Notice>This machine is retired.</Notice>)

  if (viewer.kind === 'anonymous') {
    if (qr.accessMode === 'signed_in') redirect(`/auth/login?next=${encodeURIComponent(`${scanPath(qr.token)}/machine/defect`)}`)
    redirect(`${scanPath(qr.token)}?next=machine-defect`)
  }

  const { machine } = loaded

  if (!(await viewerMayInspectMachine(qr, viewer, machine)))
    return shell(<Notice>You do not have permission to report defects on this machine. Ask your administrator for access.</Notice>)

  const [safeguards, settings] = await Promise.all([loadSafeguards(qr.organizationId, [machine.id]), loadMachineSettings(qr.organizationId)])

  return shell(
    <div className='flex flex-col gap-4'>
      <p className='text-textSecondary text-sm' data-scan-machine-summary>
        {MACHINE_TYPES[machine.machine_type] || machine.machine_type}
      </p>
      {loaded.kind === 'blocked' ? (
        <p className='rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-800' data-scan-machine-oos>
          <strong>OUT OF SERVICE.</strong> Do not use this machine. You can still report another defect.
        </p>
      ) : null}
      <ScanMachineDefectForm
        safeguards={safeguards.map(guard => ({ id: guard.id, description: guard.description }))}
        criticalOutOfService={settings.critical_defect_out_of_service}
        submit={submitScanMachineDefectAction.bind(null, qr.token)}
        doneHref={scanPath(qr.token)}
      />
    </div>
  )
}

export default ScanMachineDefectPage
