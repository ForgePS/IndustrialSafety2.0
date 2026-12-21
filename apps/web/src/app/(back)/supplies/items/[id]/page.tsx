import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@repo/ui/components/ui/card'

import {
  ArchiveItemButton,
  QuarantineLotButton,
  StockLevelsButton,
  UnitStatusButtons,
  VariantsEditor
} from '@/components/supplies/SupplyActionButtons'
import {
  ExpiryBadge,
  QuarantineBadge,
  StockStateBadge,
  SupplyHeader,
  SupplyTabs,
  UnitStatusBadge
} from '@/components/supplies/SupplyBadges'
import {
  companyTimeZone,
  courseChoices,
  covers,
  listAssignments,
  listCategories,
  listLots,
  listMovements,
  listStock,
  listUnits,
  listVariants,
  loadItem,
  loadSupplySettings,
  nameMaps,
  supplyActivity,
  userNames
} from '@/lib/forgeSupplyAccess'
import {
  expiryState,
  formatDate,
  formatMoney,
  formatQuantity,
  INVENTORY_TYPE_LABELS,
  isUuid,
  MOVEMENT_LABELS,
  stockState,
  todayIn
} from '@/lib/forgeSupplyRules'
import type { InventoryType, MovementKind } from '@/lib/forgeSupplyRules'
import { supplyPage } from '@/lib/forgeSupplyServer'
import RecordLabelButton from '@/components/printing/RecordLabelButton'
import { SUPPLY_ITEM_DEFAULTS, supplyItemLabel } from '@/lib/forgeModuleLabels'

export const metadata: Metadata = { title: 'Supply item' }

const Detail = ({ label, value }: { label: string; value: React.ReactNode }) =>
  value === null || value === undefined || value === '' ? null : (
    <div className='flex flex-col'>
      <dt className='text-textSecondary text-xs'>{label}</dt>
      <dd className='text-sm'>{value}</dd>
    </div>
  )

/** Port slice 28: one item: its details and sizes, stock per supply room, lots, serialized units, who has it, and its movements. */
const ItemPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params
  const page = await supplyPage()
  const { organizationId, rights, grant } = page
  const item = isUuid(id) ? await loadItem(organizationId, id) : null

  if (!item) notFound()

  const [
    timeZone,
    settings,
    categories,
    courses,
    variants,
    stock,
    lots,
    units,
    assignments,
    movements,
    names,
    activity
  ] = await Promise.all([
    companyTimeZone(organizationId),
    loadSupplySettings(organizationId),
    listCategories(organizationId),
    courseChoices(organizationId),
    listVariants(organizationId, [item.id]),
    listStock(organizationId, grant, { itemId: item.id }),
    listLots(organizationId, grant, { itemId: item.id }),
    item.serial_tracking ? listUnits(organizationId, grant, { itemId: item.id }) : Promise.resolve([]),
    listAssignments(organizationId, grant, { itemId: item.id }),
    listMovements(organizationId, grant, { itemId: item.id }, 50),
    nameMaps(organizationId),
    supplyActivity(organizationId, 'item', item.id, 20)
  ])

  const users = await userNames([
    ...movements.map(row => row.performed_by || ''),
    ...activity.map(row => row.actor_user_id || '')
  ])

  const today = todayIn(timeZone)
  const variantName = new Map(variants.map(variant => [variant.id, variant.name]))

  const sizeOf = (variantId: string | null) =>
    variantId ? variantName.get(variantId) || names.variants.get(variantId) || 'Size' : ''

  const totalOnHand = stock.reduce((sum, row) => sum + row.on_hand, 0)
  const totalAvailable = stock.reduce((sum, row) => sum + row.available, 0)

  const courseTitles = courses
    .filter(course => item.required_course_ids.includes(course.id))
    .map(course => course.title)

  const archived = Boolean(item.archived_at)

  return (
    <div className='flex flex-col gap-6'>
      <SupplyHeader
        title={item.name}
        description={`${item.item_number} · ${INVENTORY_TYPE_LABELS[item.inventory_type as InventoryType]}${archived ? ' · archived' : ''}`}
      >
        {!archived && rights.issue ? (
          <Button asChild>
            <Link href={'/supplies/issue?item=' + item.id}>Issue</Link>
          </Button>
        ) : null}
        {!archived && rights.stock ? (
          <>
            <Button asChild variant='outline'>
              <Link href={'/supplies/receive?item=' + item.id} data-receive-item>
                Receive
              </Link>
            </Button>
            {!item.serial_tracking ? (
              <Button asChild variant='outline'>
                <Link href={'/supplies/adjust?item=' + item.id}>Adjust</Link>
              </Button>
            ) : null}
          </>
        ) : null}
        {page.canCatalog ? (
          <>
            {!archived ? (
              <Button asChild variant='outline'>
                <Link href={`/supplies/items/${item.id}/edit`} data-edit-item>
                  Edit
                </Link>
              </Button>
            ) : null}
            <ArchiveItemButton itemId={item.id} name={item.name} archived={archived} />
          </>
        ) : null}
        {archived ? null : <RecordLabelButton module='supplies' recordType='supply_item' items={[supplyItemLabel(item)]} defaultIncluded={SUPPLY_ITEM_DEFAULTS} />}
      </SupplyHeader>
      <SupplyTabs active='items' canManage={page.canCatalog} />

      <div className='grid gap-4 lg:grid-cols-3'>
        <Card className='lg:col-span-2'>
          <CardHeader>
            <CardTitle className='text-lg'>Details</CardTitle>
          </CardHeader>
          <CardContent>
            <dl className='grid gap-3 sm:grid-cols-3'>
              <Detail label='Category' value={categories.find(category => category.id === item.category_id)?.name} />
              <Detail
                label='Unit'
                value={
                  item.unit_of_measure +
                  (item.package_quantity ? ` (${formatQuantity(item.package_quantity)} per package)` : '')
                }
              />
              <Detail label='Manufacturer' value={[item.manufacturer, item.model].filter(Boolean).join(' ')} />
              <Detail label='SKU' value={item.sku} />
              <Detail label='Barcode' value={item.barcode} />
              <Detail label='Standards' value={item.standards} />
              <Detail
                label='Reorder at'
                value={
                  item.reorder_point === null
                    ? ''
                    : `${formatQuantity(item.reorder_point)} (order ${formatQuantity(item.reorder_quantity) || 'up to the maximum'})`
                }
              />
              <Detail
                label='Minimum / maximum'
                value={
                  item.min_quantity === null && item.max_quantity === null
                    ? ''
                    : `${formatQuantity(item.min_quantity) || '–'} / ${formatQuantity(item.max_quantity) || '–'}`
                }
              />
              <Detail label='Average cost' value={formatMoney(item.average_cost)} />
              <Detail
                label='Tracking'
                value={
                  [
                    item.serial_tracking && 'by unit',
                    item.lot_tracking && 'by lot',
                    item.expiration_tracking && 'lots expire',
                    item.assign_to_employee && 'assigned to people'
                  ]
                    .filter(Boolean)
                    .join(', ') || 'quantity only'
                }
              />
              <Detail
                label='Replace PPE after'
                value={item.replace_after_days ? `${item.replace_after_days} days` : ''}
              />
              <Detail
                label='Inspect units every'
                value={item.inspection_interval_days ? `${item.inspection_interval_days} days` : ''}
              />
              <Detail label='Training required' value={courseTitles.join(', ')} />
            </dl>
            {item.description ? <p className='mt-3 whitespace-pre-line text-sm'>{item.description}</p> : null}
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle className='text-lg'>Stock you can see</CardTitle>
          </CardHeader>
          <CardContent className='flex flex-col gap-2 text-sm'>
            <span className='text-3xl font-bold' data-item-total={totalAvailable}>
              {formatQuantity(totalAvailable)}{' '}
              <span className='text-base font-normal'>{item.unit_of_measure} available</span>
            </span>
            <span className='text-textSecondary'>
              {formatQuantity(totalOnHand)} on hand
              {totalOnHand !== totalAvailable ? `, ${formatQuantity(totalOnHand - totalAvailable)} reserved` : ''}
            </span>
            <StockStateBadge state={stockState(totalAvailable, item.reorder_point)} />
          </CardContent>
        </Card>
      </div>

      {page.canCatalog && !archived ? (
        <Card>
          <CardHeader>
            <CardTitle className='text-lg'>Sizes</CardTitle>
          </CardHeader>
          <CardContent>
            <VariantsEditor itemId={item.id} variants={variants} />
          </CardContent>
        </Card>
      ) : variants.length ? (
        <p className='text-sm'>Sizes: {variants.map(variant => variant.name).join(', ')}</p>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle className='text-lg'>By supply room</CardTitle>
        </CardHeader>
        <CardContent className='overflow-x-auto p-0'>
          {stock.length ? (
            <table className='w-full text-sm'>
              <thead className='text-textSecondary border-b text-left text-xs uppercase'>
                <tr>
                  <th className='px-3 py-2'>Supply room</th>
                  {variants.length ? <th className='px-3 py-2'>Size</th> : null}
                  <th className='px-3 py-2 text-right'>On hand</th>
                  <th className='px-3 py-2 text-right'>Available</th>
                  <th className='px-3 py-2'>Reorder at</th>
                  <th className='px-3 py-2'>Last counted</th>
                  <th className='px-3 py-2' />
                </tr>
              </thead>
              <tbody>
                {stock.map(row => {
                  const reorder = row.reorder_point ?? item.reorder_point

                  return (
                    <tr
                      key={row.id}
                      className='border-b last:border-0'
                      data-stock-row={names.rooms.get(row.supply_location_id)}
                    >
                      <td className='px-3 py-2'>
                        <Link href={'/supplies/rooms/' + row.supply_location_id} className='hover:underline'>
                          {names.rooms.get(row.supply_location_id)}
                        </Link>
                        <span className='text-textSecondary block text-xs'>{names.locations.get(row.location_id)}</span>
                      </td>
                      {variants.length ? <td className='px-3 py-2'>{sizeOf(row.variant_id)}</td> : null}
                      <td className='px-3 py-2 text-right' data-on-hand={row.on_hand}>
                        {formatQuantity(row.on_hand)}
                      </td>
                      <td className='px-3 py-2 text-right'>{formatQuantity(row.available)}</td>
                      <td className='px-3 py-2'>
                        {reorder === null ? '' : formatQuantity(reorder)}{' '}
                        <StockStateBadge state={stockState(row.available, reorder)} />
                      </td>
                      <td className='px-3 py-2'>
                        {row.last_counted_at ? formatDate(row.last_counted_at.slice(0, 10)) : ''}
                      </td>
                      <td className='px-3 py-2 text-right'>
                        {covers(rights.manage, row.location_id) ? (
                          <StockLevelsButton
                            itemId={item.id}
                            variantId={row.variant_id}
                            roomId={row.supply_location_id}
                            label={`${item.name}${row.variant_id ? ` (${sizeOf(row.variant_id)})` : ''} in ${names.rooms.get(row.supply_location_id)}`}
                            initial={{
                              min_quantity: formatQuantity(row.min_quantity),
                              max_quantity: formatQuantity(row.max_quantity),
                              reorder_point: formatQuantity(row.reorder_point)
                            }}
                          />
                        ) : null}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          ) : (
            <p className='text-textSecondary p-4 text-sm'>Not stocked in any supply room you can see.</p>
          )}
        </CardContent>
      </Card>

      {item.lot_tracking ? (
        <Card>
          <CardHeader>
            <CardTitle className='text-lg'>Lots</CardTitle>
          </CardHeader>
          <CardContent className='overflow-x-auto p-0'>
            {lots.length ? (
              <table className='w-full text-sm'>
                <thead className='text-textSecondary border-b text-left text-xs uppercase'>
                  <tr>
                    <th className='px-3 py-2'>Lot</th>
                    <th className='px-3 py-2'>Supply room</th>
                    <th className='px-3 py-2 text-right'>Quantity</th>
                    <th className='px-3 py-2'>Expires</th>
                    <th className='px-3 py-2' />
                  </tr>
                </thead>
                <tbody>
                  {lots.map(lot => (
                    <tr key={lot.id} className='border-b last:border-0' data-lot={lot.lot_number}>
                      <td className='px-3 py-2'>
                        {lot.lot_number}
                        {lot.variant_id ? (
                          <span className='text-textSecondary'> · {sizeOf(lot.variant_id)}</span>
                        ) : null}
                        {lot.status === 'quarantined' ? (
                          <span className='ml-2'>
                            <QuarantineBadge />
                            <span className='text-textSecondary block text-xs'>{lot.quarantine_reason}</span>
                          </span>
                        ) : null}
                      </td>
                      <td className='px-3 py-2'>{names.rooms.get(lot.supply_location_id)}</td>
                      <td className='px-3 py-2 text-right'>{formatQuantity(lot.quantity)}</td>
                      <td className='px-3 py-2'>
                        {lot.expires_on ? (
                          <ExpiryBadge
                            state={expiryState(lot.expires_on, today, settings.expiry_warning_days)}
                            label={formatDate(lot.expires_on)}
                          />
                        ) : (
                          'No expiry'
                        )}
                      </td>
                      <td className='px-3 py-2 text-right'>
                        {covers(rights.stock, lot.location_id) ? (
                          <QuarantineLotButton
                            lotId={lot.id}
                            lotNumber={lot.lot_number}
                            quarantined={lot.status === 'quarantined'}
                          />
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <p className='text-textSecondary p-4 text-sm'>No lots with stock.</p>
            )}
          </CardContent>
        </Card>
      ) : null}

      {item.serial_tracking ? (
        <Card>
          <CardHeader>
            <CardTitle className='text-lg'>Units</CardTitle>
          </CardHeader>
          <CardContent className='overflow-x-auto p-0'>
            {units.length ? (
              <table className='w-full text-sm'>
                <thead className='text-textSecondary border-b text-left text-xs uppercase'>
                  <tr>
                    <th className='px-3 py-2'>Asset</th>
                    <th className='px-3 py-2'>Status</th>
                    <th className='px-3 py-2'>Where / who</th>
                    <th className='px-3 py-2'>Next inspection</th>
                    <th className='px-3 py-2' />
                  </tr>
                </thead>
                <tbody>
                  {units.map(unit => (
                    <tr key={unit.id} className='border-b last:border-0' data-unit-row={unit.asset_number}>
                      <td className='px-3 py-2'>
                        {unit.asset_number}
                        <span className='text-textSecondary block text-xs'>
                          {[unit.manufacturer_serial, sizeOf(unit.variant_id)].filter(Boolean).join(' · ')}
                        </span>
                      </td>
                      <td className='px-3 py-2'>
                        <UnitStatusBadge status={unit.status} />
                        {unit.status_note ? (
                          <span className='text-textSecondary block text-xs'>{unit.status_note}</span>
                        ) : null}
                      </td>
                      <td className='px-3 py-2'>
                        {unit.assigned_personnel_id
                          ? names.people.get(unit.assigned_personnel_id)
                          : unit.supply_location_id
                            ? names.rooms.get(unit.supply_location_id)
                            : ''}
                      </td>
                      <td className='px-3 py-2'>
                        {unit.next_inspection_on ? (
                          <ExpiryBadge
                            state={expiryState(unit.next_inspection_on, today, settings.inspection_warning_days)}
                            label={formatDate(unit.next_inspection_on)}
                          />
                        ) : (
                          ''
                        )}
                      </td>
                      <td className='px-3 py-2 text-right'>
                        <div className='flex items-center justify-end gap-2'>
                          {(covers(rights.inspect, unit.location_id) || covers(rights.stock, unit.location_id)) &&
                          unit.status !== 'lost' &&
                          unit.status !== 'retired' ? (
                            <Link
                              href={'/supplies/inspections/new?unit=' + unit.id}
                              className='text-primary text-sm hover:underline'
                              data-inspect-unit={unit.asset_number}
                            >
                              Inspect
                            </Link>
                          ) : null}
                          {covers(rights.stock, unit.location_id) ? (
                            <UnitStatusButtons unitId={unit.id} assetNumber={unit.asset_number} status={unit.status} />
                          ) : null}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <p className='text-textSecondary p-4 text-sm'>No units yet. Receiving stock numbers each unit.</p>
            )}
          </CardContent>
        </Card>
      ) : null}

      {assignments.length ? (
        <Card>
          <CardHeader className='flex flex-row items-center justify-between'>
            <CardTitle className='text-lg'>Assigned to</CardTitle>
            <Link href='/supplies/assignments' className='text-primary text-sm hover:underline'>
              PPE assigned
            </Link>
          </CardHeader>
          <CardContent>
            <ul className='flex flex-col gap-1 text-sm'>
              {assignments.map(row => (
                <li key={row.id}>
                  {names.people.get(row.personnel_id)} · {formatQuantity(row.quantity)}
                  {row.variant_id ? ` · ${sizeOf(row.variant_id)}` : ''} · since {formatDate(row.issued_on)}
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle className='text-lg'>Movements</CardTitle>
        </CardHeader>
        <CardContent className='overflow-x-auto p-0'>
          {movements.length ? (
            <table className='w-full text-sm'>
              <thead className='text-textSecondary border-b text-left text-xs uppercase'>
                <tr>
                  <th className='px-3 py-2'>When</th>
                  <th className='px-3 py-2'>What</th>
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
                      {row.variant_id ? <span className='text-textSecondary'> · {sizeOf(row.variant_id)}</span> : null}
                    </td>
                    <td className='px-3 py-2 text-right'>
                      {(row.quantity > 0 ? '+' : '') + formatQuantity(row.quantity)}
                    </td>
                    <td className='px-3 py-2 text-right'>{formatQuantity(row.on_hand_after)}</td>
                    <td className='px-3 py-2'>{names.rooms.get(row.supply_location_id)}</td>
                    <td className='text-textSecondary px-3 py-2 text-xs'>
                      {[
                        row.personnel_id ? names.people.get(row.personnel_id) : null,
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
            <p className='text-textSecondary p-4 text-sm'>No movements yet.</p>
          )}
        </CardContent>
      </Card>

      {activity.length ? (
        <Card>
          <CardHeader>
            <CardTitle className='text-lg'>Activity</CardTitle>
          </CardHeader>
          <CardContent>
            <ul className='flex flex-col gap-1 text-sm'>
              {activity.map(row => (
                <li key={row.id}>
                  <span className='text-textSecondary'>
                    {new Date(row.created_at).toLocaleString('en-US', {
                      timeZone,
                      dateStyle: 'medium',
                      timeStyle: 'short'
                    })}
                  </span>{' '}
                  · {row.message}
                  {row.actor_user_id ? (
                    <span className='text-textSecondary'> · {users.get(row.actor_user_id)}</span>
                  ) : null}
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      ) : null}
    </div>
  )
}

export default ItemPage
