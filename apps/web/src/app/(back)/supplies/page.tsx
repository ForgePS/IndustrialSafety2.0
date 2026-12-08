import type { Metadata } from 'next'
import Link from 'next/link'
import { Button } from '@repo/ui/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@repo/ui/components/ui/card'

import { ExpiryBadge, StockStateBadge, SupplyHeader, SupplyTabs } from '@/components/supplies/SupplyBadges'
import {
  companyTimeZone,
  listAssignments,
  listItems,
  listLots,
  listMovements,
  listRooms,
  listStock,
  listUnits,
  loadSupplySettings,
  lowStock,
  nameMaps
} from '@/lib/forgeSupplyAccess'
import {
  addDays,
  expiryState,
  formatDate,
  formatMoney,
  formatQuantity,
  MOVEMENT_LABELS,
  replacementState,
  stockState,
  todayIn
} from '@/lib/forgeSupplyRules'
import type { MovementKind } from '@/lib/forgeSupplyRules'
import { supplyPage } from '@/lib/forgeSupplyServer'

export const metadata: Metadata = { title: 'Safety Supplies' }

const MAX = 15

const Section = ({
  title,
  empty,
  children,
  count,
  name,
  href
}: {
  title: string
  empty: string
  children: React.ReactNode
  count: number
  name: string
  href?: string
}) => (
  <Card data-overview-section={name}>
    <CardHeader className='flex flex-row items-center justify-between gap-2'>
      <CardTitle className='text-lg'>
        {title} <span className='text-textSecondary text-sm font-normal'>({count})</span>
      </CardTitle>
      {href ? (
        <Link href={href} className='text-primary text-sm hover:underline'>
          See all
        </Link>
      ) : null}
    </CardHeader>
    <CardContent>
      {count ? (
        <ul className='flex flex-col gap-2 text-sm'>{children}</ul>
      ) : (
        <p className='text-textSecondary text-sm'>{empty}</p>
      )}
    </CardContent>
  </Card>
)

const Tile = ({ label, value, name, tone }: { label: string; value: string; name: string; tone?: 'warn' | 'bad' }) => (
  <Card data-tile={name}>
    <CardContent className='flex flex-col gap-1 p-4'>
      <span className='text-textSecondary text-xs font-medium uppercase'>{label}</span>
      <span
        className={
          'text-2xl font-bold ' +
          (tone === 'bad'
            ? 'text-destructive'
            : tone === 'warn'
              ? 'text-amber-700 dark:text-amber-300'
              : 'text-textPrimary')
        }
      >
        {value}
      </span>
    </CardContent>
  </Card>
)

/**
 * Port slice 28: Safety Supplies at a glance: stock value and counts, low and out-of-stock items, lots expired or
 * expiring, PPE due for replacement, units out of service and the latest movements, for the locations the person can see.
 */
const SuppliesOverviewPage = async () => {
  const page = await supplyPage()
  const { organizationId, rights, grant } = page

  const [timeZone, settings, items, rooms, stock, lots, units, assignments, low, movements, names] = await Promise.all([
    companyTimeZone(organizationId),
    loadSupplySettings(organizationId),
    listItems(organizationId),
    listRooms(organizationId, grant),
    listStock(organizationId, grant),
    listLots(organizationId, grant),
    listUnits(organizationId, grant, { statuses: ['out_of_service'] }),
    listAssignments(organizationId, grant),
    lowStock(organizationId, grant),
    listMovements(organizationId, grant, {}, 10),
    nameMaps(organizationId)
  ])

  const today = todayIn(timeZone)
  const itemById = new Map(items.map(item => [item.id, item]))

  const value = stock.reduce(
    (sum, row) => sum + Math.max(row.on_hand, 0) * (row.average_cost ?? itemById.get(row.item_id)?.average_cost ?? 0),
    0
  )

  const stockedItems = new Set(stock.filter(row => row.on_hand > 0).map(row => row.item_id)).size
  const out = low.filter(row => stockState(row.available, row.reorder_point) === 'out')
  const expired = lots.filter(lot => expiryState(lot.expires_on, today, settings.expiry_warning_days) === 'expired')

  const expiring = lots.filter(
    lot => lot.status === 'current' && expiryState(lot.expires_on, today, settings.expiry_warning_days) === 'expiring'
  )

  const replacement = assignments
    .filter(row => row.replacement_due_on && row.replacement_due_on <= addDays(today, 30))
    .sort((a, b) => (a.replacement_due_on || '').localeCompare(b.replacement_due_on || ''))

  const recent = movements.length

  const label = (itemId: string, variantId: string | null) =>
    (names.items.get(itemId)?.name || 'Item') + (variantId ? ` (${names.variants.get(variantId) || 'size'})` : '')

  return (
    <div className='flex flex-col gap-6'>
      <SupplyHeader
        title='Safety Supplies'
        description='Safety supply and PPE stock across your supply rooms: what is running low, what is expiring, and what people have been issued.'
      >
        {rights.issue ? (
          <Button asChild>
            <Link href='/supplies/issue' data-start-issue>
              Issue supplies
            </Link>
          </Button>
        ) : null}
        {rights.stock ? (
          <>
            <Button asChild variant='outline'>
              <Link href='/supplies/receive'>Receive</Link>
            </Button>
            <Button asChild variant='outline'>
              <Link href='/supplies/transfer'>Move</Link>
            </Button>
          </>
        ) : null}
      </SupplyHeader>
      <SupplyTabs active='overview' canManage={page.canCatalog} />

      {!rooms.length ? (
        <Card>
          <CardContent className='p-4 text-sm'>
            No supply rooms yet.{' '}
            {rights.manage ? (
              <Link href='/supplies/rooms/new' className='text-primary hover:underline'>
                Add the first one
              </Link>
            ) : (
              'A supplies manager adds them.'
            )}
            {page.canCatalog && !items.length ? (
              <>
                {' '}
                Then{' '}
                <Link href='/supplies/items/new' className='text-primary hover:underline'>
                  add items to the catalog
                </Link>
                .
              </>
            ) : null}
          </CardContent>
        </Card>
      ) : null}

      <div className='grid gap-3 sm:grid-cols-2 lg:grid-cols-4'>
        <Tile label='Stock value' value={formatMoney(value) || '$0.00'} name='value' />
        <Tile label='Items in stock' value={String(stockedItems)} name='items' />
        <Tile
          label='Low or out'
          value={`${low.length - out.length} / ${out.length}`}
          name='low'
          tone={out.length ? 'bad' : low.length ? 'warn' : undefined}
        />
        <Tile
          label='Expired lots'
          value={String(expired.length)}
          name='expired'
          tone={expired.length ? 'bad' : undefined}
        />
      </div>

      <div className='grid gap-4 lg:grid-cols-2'>
        <Section
          title='Low and out of stock'
          empty='Nothing at or under its reorder point.'
          count={low.length}
          name='low-stock'
          href={rights.purchase && low.length ? '/supplies/orders/reorder' : undefined}
        >
          {low.slice(0, MAX).map(row => (
            <li
              key={row.stock_id}
              className='flex flex-wrap items-center justify-between gap-2'
              data-low-stock={row.item_number}
            >
              <span>
                <Link href={'/supplies/items/' + row.item_id} className='font-medium hover:underline'>
                  {row.item_name}
                  {row.variant_name ? ` (${row.variant_name})` : ''}
                </Link>
                <span className='text-textSecondary'> · {row.supply_location_name}</span>
              </span>
              <span className='flex items-center gap-2'>
                <span className='text-textSecondary text-xs'>
                  {formatQuantity(row.available)} of {formatQuantity(row.reorder_point)} · order{' '}
                  {formatQuantity(row.suggested)} {row.unit_of_measure}
                </span>
                <StockStateBadge state={stockState(row.available, row.reorder_point)} />
              </span>
            </li>
          ))}
        </Section>

        <Section
          title='Lots expired or expiring'
          empty={`No lots expired or expiring within ${settings.expiry_warning_days} days.`}
          count={expired.length + expiring.length}
          name='expiring'
        >
          {[...expired, ...expiring].slice(0, MAX).map(lot => (
            <li
              key={lot.id}
              className='flex flex-wrap items-center justify-between gap-2'
              data-expiring-lot={lot.lot_number}
            >
              <span>
                <Link href={'/supplies/items/' + lot.item_id} className='font-medium hover:underline'>
                  {label(lot.item_id, lot.variant_id)}
                </Link>
                <span className='text-textSecondary'>
                  {' '}
                  · lot {lot.lot_number} · {formatQuantity(lot.quantity)} · {names.rooms.get(lot.supply_location_id)}
                </span>
              </span>
              <ExpiryBadge
                state={expiryState(lot.expires_on, today, settings.expiry_warning_days)}
                label={formatDate(lot.expires_on)}
              />
            </li>
          ))}
        </Section>

        <Section
          title='PPE due for replacement'
          empty='No assigned PPE due for replacement in the next 30 days.'
          count={replacement.length}
          name='replacement'
          href='/supplies/assignments'
        >
          {replacement.slice(0, MAX).map(row => (
            <li key={row.id} className='flex flex-wrap items-center justify-between gap-2' data-replacement={row.id}>
              <span>
                <Link href={'/supplies/assignments?person=' + row.personnel_id} className='font-medium hover:underline'>
                  {names.people.get(row.personnel_id) || 'Someone'}
                </Link>
                <span className='text-textSecondary'> · {label(row.item_id, row.variant_id)}</span>
              </span>
              <ExpiryBadge
                state={replacementState(row.replacement_due_on, today)}
                label={formatDate(row.replacement_due_on)}
              />
            </li>
          ))}
        </Section>

        <Section
          title='Units out of service'
          empty='No serialized units out of service.'
          count={units.length}
          name='out-of-service'
        >
          {units.slice(0, MAX).map(unit => (
            <li
              key={unit.id}
              className='flex flex-wrap items-center justify-between gap-2'
              data-out-of-service={unit.asset_number}
            >
              <Link href={'/supplies/items/' + unit.item_id} className='font-medium hover:underline'>
                {unit.asset_number} · {label(unit.item_id, unit.variant_id)}
              </Link>
              <span className='text-textSecondary text-xs'>{unit.status_note}</span>
            </li>
          ))}
        </Section>
      </div>

      <Section
        title='Latest movements'
        empty='Nothing received, issued or moved yet.'
        count={recent}
        name='movements'
        href='/supplies/movements'
      >
        {movements.map(row => (
          <li key={row.id} className='flex flex-wrap items-center justify-between gap-2'>
            <span>
              <span className='font-medium'>{MOVEMENT_LABELS[row.kind as MovementKind] || row.kind}</span>{' '}
              {formatQuantity(Math.abs(row.quantity))} {label(row.item_id, row.variant_id)}
              <span className='text-textSecondary'>
                {' '}
                · {names.rooms.get(row.supply_location_id)}
                {row.personnel_id ? ` · ${names.people.get(row.personnel_id)}` : ''}
              </span>
            </span>
            <span className='text-textSecondary text-xs'>
              {new Date(row.created_at).toLocaleString('en-US', { timeZone, dateStyle: 'medium', timeStyle: 'short' })}
            </span>
          </li>
        ))}
      </Section>
    </div>
  )
}

export default SuppliesOverviewPage
