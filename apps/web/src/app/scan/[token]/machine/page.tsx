import type { Metadata } from 'next'
import { redirect } from 'next/navigation'

import { submitScanMachineInspectionAction } from './actions'
import { loadScanMachineContext, viewerMayInspectMachine } from './context'
import MachineInspectionForm from '@/components/machines/MachineInspectionForm'
import ScanPageShell from '@/components/scan/ScanPageShell'
import { companyTimeZone, loadInspectionItems, loadMachineSettings, loadSafeguards } from '@/lib/forgeMachineAccess'
import { applicableItems, MACHINE_TYPES, todayIn } from '@/lib/forgeMachineRules'
import { scanPath } from '@/lib/forgeScanRules'

export const dynamic = 'force-dynamic'
export const metadata: Metadata = { title: 'Machine pre-use inspection', robots: { index: false, follow: false } }

const Notice = ({ children }: { children: React.ReactNode }) => (
  <div className='rounded-lg border border-red-300 bg-red-50 p-4 text-sm text-red-800' data-testid='scan-machine-notice'>
    {children}
  </div>
)

/**
 * Port slice 21: the pre-use machine inspection from the machine's QR, no login. Employees identified by number (or
 * signed-in members with machines.inspect at the machine's location) fill it in as themselves; anonymous viewers
 * identify first and come back through ?next=machine-pre-use.
 */
const ScanMachineInspectionPage = async ({ params }: { params: Promise<{ token: string }> }) => {
  const { token } = await params
  const loaded = await loadScanMachineContext(token)

  if (loaded.kind === 'unavailable') redirect('/q/unavailable')

  const { qr, target, viewer } = loaded

  const shell = (children: React.ReactNode) => (
    <ScanPageShell qr={qr} target={target} viewer={viewer} title='Machine pre-use inspection' back>
      {children}
    </ScanPageShell>
  )

  if (loaded.kind === 'not_machine') return shell(<Notice>This QR code is not for a machine, so it has no pre-use inspection.</Notice>)

  if (loaded.kind === 'blocked') {
    return shell(
      <Notice>
        {loaded.retired ? (
          'This machine is retired.'
        ) : (
          <>
            <strong>OUT OF SERVICE. Do not use this machine.</strong> A pre-use inspection can be done once it is returned to service.
          </>
        )}
      </Notice>
    )
  }

  if (viewer.kind === 'anonymous') {
    if (qr.accessMode === 'signed_in') redirect(`/auth/login?next=${encodeURIComponent(`${scanPath(qr.token)}/machine`)}`)
    redirect(`${scanPath(qr.token)}?next=machine-pre-use`)
  }

  const { machine } = loaded

  if (!(await viewerMayInspectMachine(qr, viewer, machine))) return shell(<Notice>You do not have permission to inspect this machine. Ask your administrator for access.</Notice>)
  if (!viewer.personnelId) return shell(<Notice>Your login is not linked to a personnel record, so you cannot do a pre-use inspection.</Notice>)

  const [items, safeguards, settings, timeZone] = await Promise.all([
    loadInspectionItems(qr.organizationId),
    loadSafeguards(qr.organizationId, [machine.id]),
    loadMachineSettings(qr.organizationId),
    companyTimeZone(qr.organizationId)
  ])

  const today = todayIn(timeZone)

  return shell(
    <div className='flex flex-col gap-4'>
      <p className='text-textSecondary text-sm' data-scan-machine-summary>
        {MACHINE_TYPES[machine.machine_type] || machine.machine_type}
        {machine.operating_instructions ? ` · ${machine.operating_instructions}` : ''}
      </p>
      <MachineInspectionForm
        machineId={machine.id}
        kind='pre_use'
        items={applicableItems(items, 'pre_use', machine.machine_type)}
        safeguards={safeguards.map(guard => ({ id: guard.id, description: guard.description, safeguard_type: guard.safeguard_type }))}
        canPick={false}
        own={{ id: viewer.personnelId, name: viewer.name }}
        people={[]}
        criticalOutOfService={settings.critical_defect_out_of_service}
        today={today}
        earliest={today}
        submit={submitScanMachineInspectionAction.bind(null, qr.token)}
        doneHref={scanPath(qr.token)}
      />
    </div>
  )
}

export default ScanMachineInspectionPage
