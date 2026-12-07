import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'

import { loadScanSupplyContext } from '../../context'
import ScanPageShell from '@/components/scan/ScanPageShell'
import { RequestDetailView } from '@/components/supplies/RequestDetailView'
import { scanPath } from '@/lib/forgeScanRules'
import { companyTimeZone, nameMaps } from '@/lib/forgeSupplyAccess'
import { requestByStatusToken } from '@/lib/forgeSupplyRequests'

export const dynamic = 'force-dynamic'
export const metadata: Metadata = { title: 'Supply request', robots: { index: false, follow: false } }

/**
 * Port slice 28b: the status link given when a request is sent from a station. Whoever holds the link sees the request
 * (no login: contractors and visitors have none), without the team's internal notes.
 */
const ScanSupplyStatusPage = async ({ params }: { params: Promise<{ token: string; status: string }> }) => {
  const { token, status } = await params
  const loaded = await loadScanSupplyContext(token)

  if (loaded.kind === 'unavailable') redirect('/q/unavailable')
  const detail = await requestByStatusToken(status)

  if (!detail || detail.request.station_id !== loaded.target.id) notFound()

  const [timeZone, names] = await Promise.all([
    companyTimeZone(loaded.qr.organizationId),
    nameMaps(loaded.qr.organizationId)
  ])

  return (
    <ScanPageShell
      qr={loaded.qr}
      target={loaded.target}
      viewer={loaded.viewer}
      title={`Request ${detail.request.request_number}`}
      back
    >
      <div className='flex flex-col gap-4' data-scan-request-status>
        <p className='text-sm'>
          Your request number is <strong>{detail.request.request_number}</strong>. Keep this page&apos;s link (bookmark it)
          to check on your request. The safety team will update it as they go.
        </p>
        <RequestDetailView
          detail={detail}
          names={names}
          roomName={loaded.target.type === 'supply_station' ? loaded.target.roomName || 'Supply room' : 'Supply room'}
          timeZone={timeZone}
          staff={false}
        />
        <Link href={scanPath(loaded.qr.token)} className='text-primary text-sm underline'>
          Back to the station
        </Link>
      </div>
    </ScanPageShell>
  )
}

export default ScanSupplyStatusPage
