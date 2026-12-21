import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { Card, CardContent, CardHeader, CardTitle } from '@repo/ui/components/ui/card'

import { StationButtons } from '@/components/supplies/RequestActions'
import { RequestStatusBadge, SupplyHeader } from '@/components/supplies/SupplyBadges'
import { companyTimeZone, covers, listCategories, nameMaps, userNames } from '@/lib/forgeSupplyAccess'
import { listRequests, loadStation, requestableItems, stationQrCodes } from '@/lib/forgeSupplyRequests'
import type { StationCatalogMode, StockDisplay } from '@/lib/forgeSupplyRules'
import { isUuid, STATION_CATALOG_LABELS, stationStockText, STOCK_DISPLAY_LABELS } from '@/lib/forgeSupplyRules'
import { supplyPage } from '@/lib/forgeSupplyServer'
import RecordLabelButton from '@/components/printing/RecordLabelButton'
import { SUPPLY_STATION_DEFAULTS, supplyStationLabel } from '@/lib/forgeModuleLabels'
import { getForgeQrScanUrl } from '@/lib/forgeQr'

export const metadata: Metadata = { title: 'Request station' }

/** Port slice 28b: a request station: its settings, its QR codes, what it offers now and its latest requests. */
const StationPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params
  const page = await supplyPage()

  if (!isUuid(id)) notFound()
  const station = await loadStation(page.organizationId, id)

  if (!station || !covers(page.grant, station.location_id)) notFound()

  const [timeZone, names, qrs, offered, requests, categories, notified] = await Promise.all([
    companyTimeZone(page.organizationId),
    nameMaps(page.organizationId),
    stationQrCodes(page.organizationId, station.id),
    requestableItems(page.organizationId, station.supply_location_id, station.id),
    listRequests(page.organizationId, page.grant, { stationId: station.id, limit: 20 }),
    listCategories(page.organizationId),
    userNames(station.notify_user_ids || [])
  ])

  const canManage = station.status !== 'archived' && covers(page.rights.manage, station.location_id)
  const categoryNames = new Map(categories.map(category => [category.id, category.name]))
  const display = station.stock_display as StockDisplay

  return (
    <div className='flex flex-col gap-6'>
      <SupplyHeader
        title={station.name}
        description={
          station.status === 'archived' ? 'Archived. Its QR code no longer works.' : station.description || undefined
        }
      >
        {canManage ? <StationButtons stationId={station.id} hasQr={qrs.length > 0} /> : null}
        {station.status === 'archived' ? null : (
          <RecordLabelButton
            module='supplies'
            recordType='supply_station'
            items={[supplyStationLabel(station, { qr: qrs.find(qr => qr.status === 'active')?.token ? getForgeQrScanUrl(qrs.find(qr => qr.status === 'active')?.token as string) : null })]}
            defaultIncluded={SUPPLY_STATION_DEFAULTS}
            note={qrs.length ? null : 'This station has no QR code yet. Create its QR code to put one on the label.'}
          />
        )}
      </SupplyHeader>
      <div className='grid gap-4 lg:grid-cols-2'>
        <Card>
          <CardHeader>
            <CardTitle className='text-lg'>Settings</CardTitle>
          </CardHeader>
          <CardContent className='grid gap-2 text-sm'>
            <p>
              <span className='text-textSecondary'>Supply room: </span>
              {names.rooms.get(station.supply_location_id)} ({names.locations.get(station.location_id)})
            </p>
            {station.work_area ? (
              <p>
                <span className='text-textSecondary'>Work area: </span>
                {station.work_area}
              </p>
            ) : null}
            <p>
              <span className='text-textSecondary'>Status: </span>
              {station.status === 'active' ? 'Taking requests' : station.status === 'inactive' ? 'Paused' : 'Archived'}
            </p>
            <p>
              <span className='text-textSecondary'>Offers: </span>
              {STATION_CATALOG_LABELS[station.catalog_mode as StationCatalogMode]}
              {station.catalog_mode === 'categories'
                ? `: ${station.category_ids
                    .map(categoryId => categoryNames.get(categoryId))
                    .filter(Boolean)
                    .join(', ')}`
                : ''}
            </p>
            <p>
              <span className='text-textSecondary'>Stock shown: </span>
              {STOCK_DISPLAY_LABELS[display]}
            </p>
            <p>
              <span className='text-textSecondary'>Who can use it: </span>
              {station.allow_contractors
                ? 'Anyone, including contractors and visitors'
                : 'Employees, with their employee number'}
            </p>
            <p>
              <span className='text-textSecondary'>Also allowed: </span>
              {[
                station.allow_urgent ? 'urgent requests' : null,
                station.allow_notes ? 'notes' : null,
                station.allow_custom_items ? 'items not on the list' : null,
                station.allow_out_of_stock ? 'out-of-stock items' : null
              ]
                .filter(Boolean)
                .join(', ') || 'nothing more'}
            </p>
            <p>
              <span className='text-textSecondary'>New requests go to: </span>
              {station.notify_user_ids.length
                ? station.notify_user_ids
                    .map(userId => notified.get(userId))
                    .filter(Boolean)
                    .join(', ')
                : 'everyone who can issue supplies there'}
            </p>
          </CardContent>
        </Card>
        <Card data-station-qrs>
          <CardHeader>
            <CardTitle className='text-lg'>QR codes</CardTitle>
          </CardHeader>
          <CardContent className='flex flex-col gap-2 text-sm'>
            {qrs.length ? (
              qrs.map(qr => (
                <div
                  key={qr.id}
                  className='flex flex-wrap items-center justify-between gap-2'
                  data-station-qr={qr.qr_number}
                >
                  <Link href={'/qr/' + qr.id} className='font-medium hover:underline'>
                    {qr.qr_number}
                  </Link>
                  <span className='text-textSecondary'>
                    {qr.access_mode === 'public_report' ? 'Open to anyone' : 'Employee number needed'} · scanned{' '}
                    {qr.scan_count} time
                    {qr.scan_count === 1 ? '' : 's'}
                  </span>
                </div>
              ))
            ) : (
              <p className='text-textSecondary'>No QR code yet.</p>
            )}
            <p className='text-textSecondary text-xs'>Open a QR code to print or download its sticker.</p>
          </CardContent>
        </Card>
      </div>
      <Card>
        <CardHeader>
          <CardTitle className='text-lg'>Offered now ({offered.length})</CardTitle>
        </CardHeader>
        <CardContent className='text-sm'>
          {offered.length ? (
            <ul className='grid gap-1 sm:grid-cols-2' data-station-offered>
              {offered.map(item => (
                <li key={item.item_id}>
                  {item.name}
                  {stationStockText(item.available, display) ? (
                    <span className='text-textSecondary'> · {stationStockText(item.available, display)}</span>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : (
            <p className='text-textSecondary'>
              Nothing. Mark items as requestable on the item page, or change what the station offers.
            </p>
          )}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle className='text-lg'>Latest requests</CardTitle>
        </CardHeader>
        <CardContent className='flex flex-col gap-2 text-sm'>
          {requests.length ? (
            requests.map(request => (
              <div key={request.id} className='flex flex-wrap items-center gap-2'>
                <Link href={'/supplies/requests/' + request.id} className='font-medium hover:underline'>
                  {request.request_number}
                </Link>
                <span>{request.requester_name}</span>
                <span className='text-textSecondary'>
                  {new Date(request.submitted_at).toLocaleString('en-US', {
                    timeZone,
                    dateStyle: 'medium',
                    timeStyle: 'short'
                  })}
                </span>
                <RequestStatusBadge status={request.status} />
              </div>
            ))
          ) : (
            <p className='text-textSecondary'>No requests from this station yet.</p>
          )}
        </CardContent>
      </Card>
    </div>
  )
}

export default StationPage
