import type { Metadata } from 'next'
import Link from 'next/link'
import { Button } from '@repo/ui/components/ui/button'
import { Card, CardContent } from '@repo/ui/components/ui/card'

import { field } from '@/components/supplies/ItemForm'
import { SupplyHeader, SupplyTabs } from '@/components/supplies/SupplyBadges'
import {
  companyTimeZone,
  listItems,
  listMovements,
  listRooms,
  nameMaps,
  unitAndLotLabels,
  userNames
} from '@/lib/forgeSupplyAccess'
import {
  dateOrNull,
  formatQuantity,
  formatMoney,
  isUuid,
  MOVEMENT_KINDS,
  MOVEMENT_LABELS
} from '@/lib/forgeSupplyRules'
import type { MovementKind } from '@/lib/forgeSupplyRules'
import { supplyPage } from '@/lib/forgeSupplyServer'

export const metadata: Metadata = { title: 'Supply movements' }

/** Port slice 28: the stock ledger: every receipt, issue, return, move and adjustment, newest first (up to 500). */
const MovementsPage = async ({
  searchParams
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) => {
  const params = await searchParams
  const page = await supplyPage()
  const { organizationId, grant } = page

  const filter = {
    itemId: isUuid(params.item) ? params.item : null,
    roomId: isUuid(params.room) ? params.room : null,
    kind: MOVEMENT_KINDS.includes(params.kind as MovementKind) ? (params.kind as string) : null,
    from: dateOrNull(params.from),
    to: dateOrNull(params.to)
  }

  const [timeZone, items, rooms, movements, names] = await Promise.all([
    companyTimeZone(organizationId),
    listItems(organizationId),
    listRooms(organizationId, grant),
    listMovements(organizationId, grant, { ...filter, to: filter.to ? filter.to + 'T23:59:59.999Z' : null }),
    nameMaps(organizationId)
  ])

  const [users, labels] = await Promise.all([
    userNames(movements.map(row => row.performed_by || '')),
    unitAndLotLabels(
      organizationId,
      movements.map(row => row.serial_id || ''),
      movements.map(row => row.lot_id || '')
    )
  ])

  return (
    <div className='flex flex-col gap-6'>
      <SupplyHeader
        title='Movements'
        description='Every change to stock, with the quantity on hand after it. Records are kept as they were made.'
      />
      <SupplyTabs active='movements' canManage={page.canCatalog} />
      <form className='flex flex-wrap items-end gap-2' method='get'>
        <label className='flex flex-col gap-1 text-sm font-medium'>
          Item
          <select name='item' defaultValue={filter.itemId || ''} className={field}>
            <option value=''>All</option>
            {items.map(item => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </label>
        <label className='flex flex-col gap-1 text-sm font-medium'>
          Supply room
          <select name='room' defaultValue={filter.roomId || ''} className={field}>
            <option value=''>All</option>
            {rooms.map(room => (
              <option key={room.id} value={room.id}>
                {room.name}
              </option>
            ))}
          </select>
        </label>
        <label className='flex flex-col gap-1 text-sm font-medium'>
          Kind
          <select name='kind' defaultValue={filter.kind || ''} className={field}>
            <option value=''>All</option>
            {MOVEMENT_KINDS.filter(kind => kind !== 'reserve' && kind !== 'release').map(kind => (
              <option key={kind} value={kind}>
                {MOVEMENT_LABELS[kind]}
              </option>
            ))}
          </select>
        </label>
        <label className='flex flex-col gap-1 text-sm font-medium'>
          From
          <input type='date' name='from' defaultValue={filter.from || ''} className={field} />
        </label>
        <label className='flex flex-col gap-1 text-sm font-medium'>
          To
          <input type='date' name='to' defaultValue={filter.to || ''} className={field} />
        </label>
        <Button type='submit' variant='outline' size='sm'>
          Filter
        </Button>
      </form>
      <Card>
        <CardContent className='overflow-x-auto p-0'>
          {movements.length ? (
            <table className='w-full text-sm'>
              <thead className='text-textSecondary border-b text-left text-xs uppercase'>
                <tr>
                  <th className='px-3 py-2'>When</th>
                  <th className='px-3 py-2'>What</th>
                  <th className='px-3 py-2'>Item</th>
                  <th className='px-3 py-2 text-right'>Quantity</th>
                  <th className='px-3 py-2 text-right'>On hand after</th>
                  <th className='px-3 py-2'>Supply room</th>
                  <th className='px-3 py-2'>Details</th>
                </tr>
              </thead>
              <tbody>
                {movements.map(row => (
                  <tr key={row.id} className='border-b last:border-0' data-movement={row.kind}>
                    <td className='whitespace-nowrap px-3 py-2'>
                      {new Date(row.created_at).toLocaleString('en-US', {
                        timeZone,
                        dateStyle: 'medium',
                        timeStyle: 'short'
                      })}
                    </td>
                    <td className='px-3 py-2'>
                      {row.issue_id ? (
                        <Link href={'/supplies/issues/' + row.issue_id} className='hover:underline'>
                          {MOVEMENT_LABELS[row.kind as MovementKind]}
                        </Link>
                      ) : (
                        MOVEMENT_LABELS[row.kind as MovementKind] || row.kind
                      )}
                    </td>
                    <td className='px-3 py-2'>
                      <Link href={'/supplies/items/' + row.item_id} className='hover:underline'>
                        {names.items.get(row.item_id)?.name}
                      </Link>
                      {row.variant_id ? (
                        <span className='text-textSecondary'> · {names.variants.get(row.variant_id)}</span>
                      ) : null}
                      {row.serial_id || row.lot_id ? (
                        <span className='text-textSecondary block text-xs'>
                          {row.serial_id ? labels.units.get(row.serial_id) : labels.lots.get(row.lot_id || '')}
                        </span>
                      ) : null}
                    </td>
                    <td className='px-3 py-2 text-right'>
                      {(row.quantity > 0 ? '+' : '') + formatQuantity(row.quantity)}
                    </td>
                    <td className='px-3 py-2 text-right'>{formatQuantity(row.on_hand_after)}</td>
                    <td className='px-3 py-2'>{names.rooms.get(row.supply_location_id)}</td>
                    <td className='text-textSecondary px-3 py-2 text-xs'>
                      {[
                        row.personnel_id ? names.people.get(row.personnel_id) : null,
                        row.department_id ? names.departments.get(row.department_id) : null,
                        row.kind === 'receive' && row.unit_cost !== null ? formatMoney(row.unit_cost) + ' each' : null,
                        row.reason,
                        row.performed_by ? `by ${users.get(row.performed_by)}` : null
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className='text-textSecondary p-4 text-sm'>No movements match.</p>
          )}
        </CardContent>
      </Card>
    </div>
  )
}

export default MovementsPage
