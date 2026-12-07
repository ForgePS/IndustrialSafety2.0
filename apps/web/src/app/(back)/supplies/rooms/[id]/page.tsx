import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@repo/ui/components/ui/card'

import { ArchiveRoomButton } from '@/components/supplies/SupplyActionButtons'
import { ExpiryBadge, StockStateBadge, SupplyHeader, SupplyTabs } from '@/components/supplies/SupplyBadges'
import {
  companyTimeZone,
  covers,
  listItems,
  listLots,
  listStock,
  loadRoom,
  loadSupplySettings,
  nameMaps,
  rightsAt
} from '@/lib/forgeSupplyAccess'
import {
  expiryState,
  formatDate,
  formatQuantity,
  isUuid,
  ROOM_KIND_LABELS,
  stockState,
  todayIn
} from '@/lib/forgeSupplyRules'
import type { RoomKind } from '@/lib/forgeSupplyRules'
import { supplyPage } from '@/lib/forgeSupplyServer'

export const metadata: Metadata = { title: 'Supply room' }

/** Port slice 28: one supply room and everything in it. */
const RoomPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params
  const page = await supplyPage()
  const { organizationId, rights } = page
  const room = isUuid(id) ? await loadRoom(organizationId, id) : null

  if (!room || !covers(page.grant, room.location_id)) notFound()
  const here = rightsAt(rights, room.location_id)
  const grant = { locations: [room.location_id] }

  const [timeZone, settings, items, stock, lots, names] = await Promise.all([
    companyTimeZone(organizationId),
    loadSupplySettings(organizationId),
    listItems(organizationId),
    listStock(organizationId, grant, { roomId: room.id }),
    listLots(organizationId, grant, { roomId: room.id }),
    nameMaps(organizationId)
  ])

  const today = todayIn(timeZone)
  const itemById = new Map(items.map(item => [item.id, item]))

  const rows = stock
    .filter(row => row.on_hand !== 0 || row.reserved !== 0 || row.reorder_point !== null)
    .sort((a, b) => (itemById.get(a.item_id)?.name || '').localeCompare(itemById.get(b.item_id)?.name || ''))

  return (
    <div className='flex flex-col gap-6'>
      <SupplyHeader
        title={room.name}
        description={`${ROOM_KIND_LABELS[room.kind as RoomKind]} · ${room.code} · ${names.locations.get(room.location_id)}${room.custodian_personnel_id ? ` · custodian ${names.people.get(room.custodian_personnel_id)}` : ''}${room.archived_at ? ' · archived' : ''}`}
      >
        {!room.archived_at && here.issue ? (
          <Button asChild>
            <Link href={'/supplies/issue?room=' + room.id}>Issue from here</Link>
          </Button>
        ) : null}
        {!room.archived_at && here.stock ? (
          <>
            <Button asChild variant='outline'>
              <Link href={'/supplies/receive?room=' + room.id}>Receive</Link>
            </Button>
            <Button asChild variant='outline'>
              <Link href={'/supplies/transfer?from=' + room.id}>Move out</Link>
            </Button>
            <Button asChild variant='outline'>
              <Link href={'/supplies/adjust?room=' + room.id}>Adjust</Link>
            </Button>
          </>
        ) : null}
        {!room.archived_at && here.manage ? (
          <>
            <Button asChild variant='outline'>
              <Link href={`/supplies/rooms/${room.id}/edit`} data-edit-room>
                Edit
              </Link>
            </Button>
            <ArchiveRoomButton roomId={room.id} name={room.name} />
          </>
        ) : null}
      </SupplyHeader>
      <SupplyTabs active='rooms' canManage={page.canCatalog} />

      <Card>
        <CardHeader>
          <CardTitle className='text-lg'>Stock</CardTitle>
        </CardHeader>
        <CardContent className='overflow-x-auto p-0'>
          {rows.length ? (
            <table className='w-full text-sm'>
              <thead className='text-textSecondary border-b text-left text-xs uppercase'>
                <tr>
                  <th className='px-3 py-2'>Item</th>
                  <th className='px-3 py-2 text-right'>On hand</th>
                  <th className='px-3 py-2 text-right'>Available</th>
                  <th className='px-3 py-2'>Status</th>
                  <th className='px-3 py-2'>Last counted</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(row => {
                  const item = itemById.get(row.item_id)
                  const reorder = row.reorder_point ?? item?.reorder_point ?? null

                  return (
                    <tr key={row.id} className='border-b last:border-0' data-room-stock={item?.item_number}>
                      <td className='px-3 py-2'>
                        <Link href={'/supplies/items/' + row.item_id} className='font-medium hover:underline'>
                          {item?.name || names.items.get(row.item_id)?.name}
                        </Link>
                        {row.variant_id ? (
                          <span className='text-textSecondary'> · {names.variants.get(row.variant_id)}</span>
                        ) : null}
                      </td>
                      <td className='px-3 py-2 text-right'>
                        {formatQuantity(row.on_hand)} {item?.unit_of_measure}
                      </td>
                      <td className='px-3 py-2 text-right'>{formatQuantity(row.available)}</td>
                      <td className='px-3 py-2'>
                        <StockStateBadge state={stockState(row.available, reorder)} />
                      </td>
                      <td className='px-3 py-2'>
                        {row.last_counted_at ? formatDate(row.last_counted_at.slice(0, 10)) : ''}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          ) : (
            <p className='text-textSecondary p-4 text-sm'>Nothing stocked here yet.</p>
          )}
        </CardContent>
      </Card>

      {lots.length ? (
        <Card>
          <CardHeader>
            <CardTitle className='text-lg'>Lots</CardTitle>
          </CardHeader>
          <CardContent>
            <ul className='flex flex-col gap-1 text-sm'>
              {lots.map(lot => (
                <li key={lot.id} className='flex flex-wrap items-center justify-between gap-2'>
                  <span>
                    {names.items.get(lot.item_id)?.name} · lot {lot.lot_number} · {formatQuantity(lot.quantity)}
                    {lot.status === 'quarantined' ? ' · quarantined' : ''}
                  </span>
                  {lot.expires_on ? (
                    <ExpiryBadge
                      state={expiryState(lot.expires_on, today, settings.expiry_warning_days)}
                      label={formatDate(lot.expires_on)}
                    />
                  ) : null}
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      ) : null}
      {room.notes ? <p className='whitespace-pre-line text-sm'>{room.notes}</p> : null}
    </div>
  )
}

export default RoomPage
