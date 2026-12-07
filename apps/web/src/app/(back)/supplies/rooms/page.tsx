import type { Metadata } from 'next'
import Link from 'next/link'
import { Button } from '@repo/ui/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@repo/ui/components/ui/card'

import { SupplyHeader, SupplyTabs } from '@/components/supplies/SupplyBadges'
import { companyLocations, covers, listRooms, listStock, nameMaps } from '@/lib/forgeSupplyAccess'
import { formatQuantity, ROOM_KIND_LABELS, stockState } from '@/lib/forgeSupplyRules'
import type { RoomKind } from '@/lib/forgeSupplyRules'
import { supplyPage } from '@/lib/forgeSupplyServer'

export const metadata: Metadata = { title: 'Supply rooms' }

/** Port slice 28: supply rooms per location, with how many items each holds and how many are low. */
const RoomsPage = async () => {
  const page = await supplyPage()
  const { organizationId, rights, grant } = page

  const [locations, rooms, stock, names] = await Promise.all([
    companyLocations(organizationId),
    listRooms(organizationId, grant),
    listStock(organizationId, grant),
    nameMaps(organizationId)
  ])

  const visible = locations.filter(
    location => rooms.some(room => room.location_id === location.id) || covers(rights.manage, location.id)
  )

  return (
    <div className='flex flex-col gap-6'>
      <SupplyHeader
        title='Supply rooms'
        description='Where supplies are kept: supply rooms, cabinets, vehicles and job boxes, each at a location.'
      >
        {rights.manage ? (
          <Button asChild>
            <Link href='/supplies/rooms/new' data-new-room>
              Add supply room
            </Link>
          </Button>
        ) : null}
      </SupplyHeader>
      <SupplyTabs active='rooms' canManage={page.canCatalog} />
      {visible.length ? (
        visible.map(location => {
          const here = rooms.filter(room => room.location_id === location.id)

          return (
            <Card key={location.id} data-room-location={location.name}>
              <CardHeader className='flex flex-row flex-wrap items-center justify-between gap-2'>
                <CardTitle className='text-lg'>{location.name}</CardTitle>
                {covers(rights.manage, location.id) ? (
                  <Link
                    href={'/supplies/rooms/new?location=' + location.id}
                    className='text-primary text-sm hover:underline'
                  >
                    Add a supply room here
                  </Link>
                ) : null}
              </CardHeader>
              <CardContent>
                {here.length ? (
                  <ul className='flex flex-col gap-2 text-sm'>
                    {here.map(room => {
                      const rows = stock.filter(row => row.supply_location_id === room.id && row.on_hand !== 0)

                      const low = stock.filter(
                        row =>
                          row.supply_location_id === room.id &&
                          row.reorder_point !== null &&
                          stockState(row.available, row.reorder_point) !== 'ok'
                      ).length

                      return (
                        <li
                          key={room.id}
                          className='flex flex-wrap items-center justify-between gap-2 rounded-md border p-3'
                          data-room-row={room.code}
                        >
                          <span>
                            <Link href={'/supplies/rooms/' + room.id} className='font-medium hover:underline'>
                              {room.name}
                            </Link>
                            <span className='text-textSecondary'>
                              {' '}
                              · {ROOM_KIND_LABELS[room.kind as RoomKind]} · {room.code}
                              {room.parent_id ? ` · in ${names.rooms.get(room.parent_id)}` : ''}
                              {room.custodian_personnel_id ? ` · ${names.people.get(room.custodian_personnel_id)}` : ''}
                            </span>
                          </span>
                          <span className='text-textSecondary text-xs'>
                            {formatQuantity(rows.length)} item lines{low ? ` · ${low} low` : ''}
                          </span>
                        </li>
                      )
                    })}
                  </ul>
                ) : (
                  <p className='text-textSecondary text-sm'>No supply rooms here yet.</p>
                )}
              </CardContent>
            </Card>
          )
        })
      ) : (
        <p className='text-textSecondary text-sm'>No supply rooms yet.</p>
      )}
    </div>
  )
}

export default RoomsPage
