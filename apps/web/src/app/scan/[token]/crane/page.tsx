import type { Metadata } from 'next'
import { redirect } from 'next/navigation'

import { submitScanCraneInspectionAction } from './actions'
import { loadScanCraneContext, viewerMayInspectCrane } from './context'
import InspectionForm from '@/components/cranes/InspectionForm'
import ScanPageShell from '@/components/scan/ScanPageShell'
import { companyTimeZone, loadCraneSettings, loadInspectionItems } from '@/lib/forgeCraneAccess'
import { applicableItems, craneSummary, todayIn } from '@/lib/forgeCraneRules'
import { scanPath } from '@/lib/forgeScanRules'

export const dynamic = 'force-dynamic'
export const metadata: Metadata = { title: 'Crane shift inspection', robots: { index: false, follow: false } }

const Notice = ({ children }: { children: React.ReactNode }) => (
  <div className='rounded-lg border border-red-300 bg-red-50 p-4 text-sm text-red-800' data-testid='scan-crane-notice'>
    {children}
  </div>
)

/**
 * Port slice 20 follow-up: the shift (frequent) crane inspection from the crane's QR, no login. Employees identified
 * by number (or signed-in members with cranes.inspect at the crane's location) fill it in as themselves; anonymous
 * viewers identify first and come back through ?next=crane-shift.
 */
const ScanCraneInspectionPage = async ({ params }: { params: Promise<{ token: string }> }) => {
  const { token } = await params
  const loaded = await loadScanCraneContext(token)

  if (loaded.kind === 'unavailable') redirect('/q/unavailable')

  const { qr, target, viewer } = loaded

  const shell = (children: React.ReactNode) => (
    <ScanPageShell qr={qr} target={target} viewer={viewer} title='Crane shift inspection' back>
      {children}
    </ScanPageShell>
  )

  if (loaded.kind === 'not_crane') return shell(<Notice>This QR code is not for a crane, so it has no crane shift inspection.</Notice>)

  if (loaded.kind === 'blocked') {
    return shell(
      <Notice>
        {loaded.retired ? (
          'This crane is retired.'
        ) : (
          <>
            <strong>OUT OF SERVICE. Do not use this crane.</strong> A shift inspection can be done once it is returned to service.
          </>
        )}
      </Notice>
    )
  }

  if (viewer.kind === 'anonymous') {
    if (qr.accessMode === 'signed_in') redirect(`/auth/login?next=${encodeURIComponent(`${scanPath(qr.token)}/crane`)}`)
    redirect(`${scanPath(qr.token)}?next=crane-shift`)
  }

  const { crane } = loaded

  if (!(await viewerMayInspectCrane(qr, viewer, crane))) return shell(<Notice>You do not have permission to inspect this crane. Ask your administrator for access.</Notice>)
  if (!viewer.personnelId) return shell(<Notice>Your login is not linked to a personnel record, so you cannot do a shift inspection.</Notice>)

  const [items, settings, timeZone] = await Promise.all([loadInspectionItems(qr.organizationId), loadCraneSettings(qr.organizationId), companyTimeZone(qr.organizationId)])
  const today = todayIn(timeZone)

  return shell(
    <div className='flex flex-col gap-4'>
      <p className='text-textSecondary text-sm' data-scan-crane-summary>
        {craneSummary(crane)}
      </p>
      <InspectionForm
        craneId={crane.id}
        kind='frequent'
        items={applicableItems(items, 'frequent', crane.crane_type)}
        canPick={false}
        own={{ id: viewer.personnelId, name: viewer.name }}
        people={[]}
        criticalOutOfService={settings.critical_defect_out_of_service}
        today={today}
        earliest={today}
        submit={submitScanCraneInspectionAction.bind(null, qr.token)}
        doneHref={scanPath(qr.token)}
      />
    </div>
  )
}

export default ScanCraneInspectionPage
