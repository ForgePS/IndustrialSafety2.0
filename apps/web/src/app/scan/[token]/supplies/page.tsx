import type { Metadata } from 'next'
import Link from 'next/link'
import { redirect } from 'next/navigation'

import { submitScanSupplyRequest } from './actions'
import { loadScanSupplyContext, scanRequester } from './context'
import ScanPageShell from '@/components/scan/ScanPageShell'
import { RequestForm } from '@/components/supplies/RequestForm'
import { scanPath } from '@/lib/forgeScanRules'
import { itemsByRoom } from '@/lib/forgeSupplyRequests'
import type { StockDisplay } from '@/lib/forgeSupplyRules'

export const dynamic = 'force-dynamic'
export const metadata: Metadata = { title: 'Request supplies', robots: { index: false, follow: false } }

const Notice = ({ children }: { children: React.ReactNode }) => (
  <div
    className='rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900'
    data-testid='scan-supply-notice'
  >
    {children}
  </div>
)

/**
 * Port slice 28b: ask for supplies at a request station, no login. Employees identified by number (or signed in and
 * linked to personnel) ask as themselves; at a station open to contractors, anyone else can ask with their name.
 */
const ScanSupplyRequestPage = async ({ params }: { params: Promise<{ token: string }> }) => {
  const { token } = await params
  const loaded = await loadScanSupplyContext(token)

  if (loaded.kind === 'unavailable') redirect('/q/unavailable')
  const { qr, target, viewer } = loaded

  const shell = (children: React.ReactNode) => (
    <ScanPageShell qr={qr} target={target} viewer={viewer} title='Request supplies' back>
      {children}
    </ScanPageShell>
  )

  if (loaded.kind === 'not_station') return shell(<Notice>This QR code is not a supply request station.</Notice>)
  if (loaded.kind === 'paused')
    return shell(<Notice>This station isn&apos;t taking requests right now. Ask the safety team.</Notice>)
  const { station } = loaded
  const requester = scanRequester(qr, viewer, station)

  if (!requester) {
    if (viewer.kind === 'anonymous') {
      if (qr.accessMode === 'signed_in')
        redirect(`/auth/login?next=${encodeURIComponent(`${scanPath(qr.token)}/supplies`)}`)
      redirect(`${scanPath(qr.token)}?next=supply-request`)
    }

    return shell(
      <Notice>
        Your login isn&apos;t linked to a personnel record, so you can&apos;t request supplies here. Ask your
        administrator to link it.
      </Notice>
    )
  }

  const offered = await itemsByRoom(qr.organizationId, [station.supply_location_id], station.id)
  const room = target.type === 'supply_station' ? target.roomName : null

  return shell(
    <div className='flex flex-col gap-4'>
      {station.description ? <p className='text-textSecondary text-sm'>{station.description}</p> : null}
      {requester.kind === 'employee' ? (
        <p className='text-sm'>
          <Link href={`${scanPath(qr.token)}/supplies/mine`} className='text-primary underline'>
            See my requests
          </Link>
        </p>
      ) : null}
      <RequestForm
        mode='scan'
        rooms={[{ id: station.supply_location_id, name: room || 'Supply room', location_name: null }]}
        itemsByRoom={offered}
        stockDisplay={station.stock_display as StockDisplay}
        station={station}
        forName={requester.kind === 'employee' ? requester.name : null}
        guest={requester.kind === 'guest'}
        identifyHref={
          requester.kind === 'guest' && viewer.kind === 'anonymous' ? `${scanPath(qr.token)}?next=supply-request` : null
        }
        submit={submitScanSupplyRequest.bind(null, qr.token)}
        doneHref={`${scanPath(qr.token)}/supplies/mine`}
      />
    </div>
  )
}

export default ScanSupplyRequestPage
