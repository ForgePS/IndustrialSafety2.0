import type { Metadata } from 'next'
import Link from 'next/link'
import { Button } from '@repo/ui/components/ui/button'
import { Card, CardContent } from '@repo/ui/components/ui/card'

import { field } from '@/components/supplies/ItemForm'
import { ReturnAssignmentButton } from '@/components/supplies/SupplyActionButtons'
import { ExpiryBadge, SupplyHeader, SupplyTabs } from '@/components/supplies/SupplyBadges'
import {
  companyTimeZone,
  covers,
  listAssignments,
  listItems,
  listRooms,
  nameMaps,
  personnelChoices,
  unitAndLotLabels
} from '@/lib/forgeSupplyAccess'
import {
  DISPOSITION_LABELS,
  formatDate,
  formatQuantity,
  isUuid,
  RETURN_CONDITION_LABELS,
  replacementState,
  todayIn
} from '@/lib/forgeSupplyRules'
import type { ReturnCondition } from '@/lib/forgeSupplyRules'
import { supplyPage } from '@/lib/forgeSupplyServer'

export const metadata: Metadata = { title: 'PPE assigned' }

/** Port slice 28: PPE and equipment assigned to people, with replacement due dates and returns. */
const AssignmentsPage = async ({
  searchParams
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) => {
  const params = await searchParams
  const page = await supplyPage()
  const { organizationId, rights, grant } = page
  const personId = isUuid(params.person) ? params.person : ''
  const showReturned = params.returned === '1'

  const [timeZone, assignments, items, rooms, people, names] = await Promise.all([
    companyTimeZone(organizationId),
    listAssignments(organizationId, grant, { personnelId: personId || null, open: !showReturned }),
    listItems(organizationId),
    listRooms(organizationId, rights.issue),
    personnelChoices(organizationId),
    nameMaps(organizationId)
  ])

  const today = todayIn(timeZone)
  const itemById = new Map(items.map(item => [item.id, item]))

  const labels = await unitAndLotLabels(
    organizationId,
    assignments.map(row => row.serial_id || ''),
    assignments.map(row => row.lot_id || '')
  )

  const rows = [...assignments].sort((a, b) =>
    a.status === b.status
      ? (a.replacement_due_on || '9999').localeCompare(b.replacement_due_on || '9999')
      : a.status === 'assigned'
        ? -1
        : 1
  )

  return (
    <div className='flex flex-col gap-6'>
      <SupplyHeader
        title='PPE assigned'
        description={
          personId
            ? `What ${names.people.get(personId) || 'this person'} has been assigned.`
            : 'PPE and equipment people keep until it is returned or replaced.'
        }
      >
        {rights.issue && personId ? (
          <Button asChild>
            <Link href={'/supplies/issue?person=' + personId}>Issue to them</Link>
          </Button>
        ) : null}
      </SupplyHeader>
      <SupplyTabs active='assignments' canManage={page.canCatalog} />
      <form className='flex flex-wrap items-end gap-2' method='get'>
        <label className='flex flex-col gap-1 text-sm font-medium'>
          Person
          <select name='person' defaultValue={personId} className={field} data-assignment-person>
            <option value=''>Everyone</option>
            {people.map(person => (
              <option key={person.id} value={person.id}>
                {person.name}
                {person.employee_number ? ` · ${person.employee_number}` : ''}
              </option>
            ))}
          </select>
        </label>
        <label className='flex items-center gap-2 text-sm'>
          <input type='checkbox' name='returned' value='1' defaultChecked={showReturned} /> Include returned
        </label>
        <Button type='submit' variant='outline' size='sm'>
          Show
        </Button>
        {personId ? (
          <Link
            href={'/supplies/issues?person=' + personId}
            className='text-primary self-center text-sm hover:underline'
          >
            Their issues
          </Link>
        ) : null}
      </form>
      <Card>
        <CardContent className='overflow-x-auto p-0'>
          {rows.length ? (
            <table className='w-full text-sm'>
              <thead className='text-textSecondary border-b text-left text-xs uppercase'>
                <tr>
                  <th className='px-3 py-2'>Person</th>
                  <th className='px-3 py-2'>Item</th>
                  <th className='px-3 py-2 text-right'>Quantity</th>
                  <th className='px-3 py-2'>Issued</th>
                  <th className='px-3 py-2'>Replace by</th>
                  <th className='px-3 py-2' />
                </tr>
              </thead>
              <tbody>
                {rows.map(row => {
                  const item = itemById.get(row.item_id)

                  const label =
                    (item?.name || 'Item') + (row.variant_id ? ` (${names.variants.get(row.variant_id)})` : '')

                  return (
                    <tr
                      key={row.id}
                      className='border-b last:border-0'
                      data-assignment-row={item?.item_number}
                      data-assignment-status={row.status}
                    >
                      <td className='px-3 py-2'>
                        <Link href={'/supplies/assignments?person=' + row.personnel_id} className='hover:underline'>
                          {names.people.get(row.personnel_id)}
                        </Link>
                      </td>
                      <td className='px-3 py-2'>
                        <Link href={'/supplies/items/' + row.item_id} className='font-medium hover:underline'>
                          {label}
                        </Link>
                        {row.serial_id || row.lot_id ? (
                          <span className='text-textSecondary block text-xs'>
                            {row.serial_id ? labels.units.get(row.serial_id) : labels.lots.get(row.lot_id || '')}
                          </span>
                        ) : null}
                      </td>
                      <td className='px-3 py-2 text-right'>
                        {formatQuantity(row.quantity)} {item?.unit_of_measure}
                      </td>
                      <td className='px-3 py-2'>
                        {row.issue_id ? (
                          <Link href={'/supplies/issues/' + row.issue_id} className='hover:underline'>
                            {formatDate(row.issued_on)}
                          </Link>
                        ) : (
                          formatDate(row.issued_on)
                        )}
                      </td>
                      <td className='px-3 py-2'>
                        {row.status === 'returned' ? (
                          <span className='text-textSecondary text-xs'>
                            Returned {formatDate(row.returned_at?.slice(0, 10))}:{' '}
                            {RETURN_CONDITION_LABELS[row.return_condition as ReturnCondition]},{' '}
                            {DISPOSITION_LABELS[row.return_disposition || '']}
                          </span>
                        ) : row.replacement_due_on ? (
                          <ExpiryBadge
                            state={replacementState(row.replacement_due_on, today)}
                            label={formatDate(row.replacement_due_on)}
                          />
                        ) : (
                          ''
                        )}
                      </td>
                      <td className='px-3 py-2 text-right'>
                        {row.status === 'assigned' && covers(rights.issue, row.location_id) ? (
                          <ReturnAssignmentButton
                            assignmentId={row.id}
                            label={`${label} from ${names.people.get(row.personnel_id)}`}
                            rooms={rooms.map(room => ({ id: room.id, name: room.name }))}
                            defaultRoomId={item?.primary_supply_location_id || null}
                          />
                        ) : null}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          ) : (
            <p className='text-textSecondary p-4 text-sm'>Nothing assigned{personId ? ' to this person' : ''}.</p>
          )}
        </CardContent>
      </Card>
    </div>
  )
}

export default AssignmentsPage
