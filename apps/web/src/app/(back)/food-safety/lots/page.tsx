import type { Metadata } from 'next'
import Link from 'next/link'

import { createLot, startTrace } from '@/app/(back)/food-safety/actions'
import FoodForm from '@/components/food-safety/FoodForm'
import { Empty, FoodHeader, Pill, RecordLink, Section, Table, Td, fmtDate, fmtTime } from '@/components/food-safety/ui'
import {
  FOOD_LIST_LIMIT,
  foodLocations,
  foodPage,
  listLots,
  listProducts,
  listSuppliers,
  listTraces,
  options
} from '@/lib/forgeFoodSafety'
import ListCapNote from '@/components/common/ListCapNote'
import { appPath } from '@/lib/appPath'
import { LOT_STATUSES, LOT_TYPES, lotStatusLabel, lotTypeLabel, supplierStatusLabel } from '@/lib/forgeFoodSafetyRules'

export const metadata: Metadata = { title: 'Lots and traceability' }

/** Slice 16: lots (received, WIP, finished), holds and releases, and mock / actual recall traces. */
const LotsPage = async ({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) => {
  const { organizationId, rights, timeZone } = await foodPage()
  const query = await searchParams
  const status = LOT_STATUSES.some(item => item.key === query.status) ? query.status : undefined
  const type = LOT_TYPES.some(item => item.key === query.type) ? query.type : undefined

  const [lots, traces, products, suppliers, locations] = await Promise.all([
    listLots(organizationId, rights, { status, type, query: query.q }),
    listTraces(organizationId, rights),
    rights.manage ? listProducts(organizationId) : Promise.resolve([]),
    rights.manage ? listSuppliers(organizationId) : Promise.resolve([]),
    rights.manage ? foodLocations(organizationId, rights.manage) : Promise.resolve([])
  ])

  return (
    <div className='flex flex-col gap-6'>
      <FoodHeader
        title='Lots & traceability'
        description='Every lot received, made and shipped, one step back to its suppliers and one step forward to its customers. Held lots cannot be used or shipped.'
        current='lots'
        rights={rights}
      />
      <form className='flex flex-wrap items-end gap-2 text-sm' action={appPath('/food-safety/lots')}>
        <label className='flex flex-col gap-1'>
          Lot number
          <input name='q' defaultValue={query.q || ''} className='bg-background rounded-md border px-3 py-2' />
        </label>
        <label className='flex flex-col gap-1'>
          Status
          <select name='status' defaultValue={status || ''} className='bg-background rounded-md border px-3 py-2'>
            <option value=''>Any</option>
            {LOT_STATUSES.map(item => (
              <option key={item.key} value={item.key}>
                {item.label}
              </option>
            ))}
          </select>
        </label>
        <label className='flex flex-col gap-1'>
          Type
          <select name='type' defaultValue={type || ''} className='bg-background rounded-md border px-3 py-2'>
            <option value=''>Any</option>
            {LOT_TYPES.map(item => (
              <option key={item.key} value={item.key}>
                {item.label}
              </option>
            ))}
          </select>
        </label>
        <button className='rounded-md border px-3 py-2'>Filter</button>
      </form>
      <Section title='Lots' name='lots'>
        <ListCapNote count={lots.length} limit={FOOD_LIST_LIMIT} what='lots' hint='Filter by status, type or lot number to see older ones.' />
        {lots.length ? (
          <Table
            head={['Lot', 'Type', 'Product / material', 'Supplier', 'Quantity', 'Date', 'Location', 'Status']}
            name='lots'
          >
            {lots.map((lot: any) => (
              <tr key={lot.id} className='border-b last:border-0' data-lot={lot.lot_number}>
                <Td>
                  <RecordLink href={'/food-safety/lots/' + lot.id}>{lot.lot_number}</RecordLink>
                </Td>
                <Td>{lotTypeLabel(lot.lot_type)}</Td>
                <Td>{lot.forge_food_products?.name || lot.material_name}</Td>
                <Td>
                  {lot.forge_food_suppliers
                    ? `${lot.forge_food_suppliers.name} (${supplierStatusLabel(lot.forge_food_suppliers.status)})`
                    : '—'}
                </Td>
                <Td>
                  {Number(lot.quantity).toLocaleString()} {lot.unit}
                </Td>
                <Td>{fmtDate(lot.produced_on)}</Td>
                <Td>{lot.locations?.name}</Td>
                <Td>
                  <Pill status={lot.status} label={lotStatusLabel(lot.status)} />
                </Td>
              </tr>
            ))}
          </Table>
        ) : (
          <Empty>No lots match.</Empty>
        )}
      </Section>

      {rights.manage ? (
        <Section title='Record a lot' name='new-lot'>
          <FoodForm
            name='lot'
            action={createLot}
            submitLabel='Record lot'
            columns={3}
            fields={[
              { name: 'lotNumber', label: 'Lot number', required: true, maxLength: 60 },
              {
                name: 'lotType',
                label: 'Type',
                type: 'select',
                required: true,
                emptyLabel: 'Pick',
                options: LOT_TYPES
              },
              {
                name: 'locationId',
                label: 'Location',
                type: 'select',
                required: true,
                emptyLabel: 'Pick',
                options: options(locations, row => row.name)
              },
              {
                name: 'productId',
                label: 'Product (WIP / finished)',
                type: 'select',
                options: options(products, row => row.name),
                emptyLabel: '—'
              },
              { name: 'materialName', label: 'Material (received)', placeholder: 'Rough rice, poly bags...' },
              {
                name: 'supplierId',
                label: 'Supplier (received)',
                type: 'select',
                options: options(suppliers, row => `${row.name} (${supplierStatusLabel(row.status)})`),
                emptyLabel: '—'
              },
              { name: 'supplierLotNumber', label: "Supplier's lot number" },
              { name: 'quantity', label: 'Quantity', type: 'number', step: 'any', required: true },
              { name: 'unit', label: 'Unit', required: true, placeholder: 'lb, cs, bags' },
              { name: 'producedOn', label: 'Received / produced on', type: 'date', required: true },
              { name: 'expiresOn', label: 'Expires on', type: 'date' },
              { name: 'notes', label: 'Notes', type: 'textarea' }
            ]}
          />
        </Section>
      ) : null}

      <Section title='Traces and mock recalls' name='traces'>
        {rights.manage && lots.length ? (
          <FoodForm
            name='trace'
            action={startTrace}
            submitLabel='Start trace'
            columns={3}
            initial={{ direction: 'both', kind: 'mock' }}
            fields={[
              {
                name: 'lotId',
                label: 'Start from lot',
                type: 'select',
                required: true,
                emptyLabel: 'Pick a lot',
                options: options(lots, row => row.lot_number)
              },
              {
                name: 'direction',
                label: 'Direction',
                type: 'select',
                required: true,
                options: [
                  { key: 'both', label: 'Both ways' },
                  { key: 'forward', label: 'Forward (where it went)' },
                  { key: 'backward', label: 'Back (what went into it)' }
                ]
              },
              {
                name: 'kind',
                label: 'Kind',
                type: 'select',
                required: true,
                options: [
                  { key: 'mock', label: 'Mock recall (exercise)' },
                  { key: 'actual', label: 'Actual recall' }
                ]
              }
            ]}
          />
        ) : null}
        {traces.length ? (
          <Table head={['Trace', 'Kind', 'Start lot', 'Started', 'Minutes', 'Result']} name='traces'>
            {traces.map((trace: any) => (
              <tr key={trace.id} className='border-b last:border-0'>
                <Td>
                  <RecordLink href={'/food-safety/lots/traces/' + trace.id}>{trace.trace_number}</RecordLink>
                </Td>
                <Td>{trace.kind === 'actual' ? 'Actual recall' : 'Mock recall'}</Td>
                <Td>{trace.forge_food_lots?.lot_number}</Td>
                <Td>{fmtTime(trace.started_at, timeZone)}</Td>
                <Td>{trace.summary?.minutes ?? '—'}</Td>
                <Td>
                  {trace.completed_at ? (
                    <Pill
                      status={trace.within_target ? 'ok' : 'overdue'}
                      label={trace.within_target ? 'Within target' : 'Over target'}
                    />
                  ) : (
                    <Pill status='due_soon' label='In progress' />
                  )}
                </Td>
              </tr>
            ))}
          </Table>
        ) : (
          <Empty>No traces yet. A mock recall at least yearly tests the recall plan.</Empty>
        )}
        <p className='text-textSecondary text-xs'>
          <Link href='/food-safety/lots?status=on_hold' className='hover:underline'>
            Show lots on hold
          </Link>
        </p>
      </Section>
    </div>
  )
}

export default LotsPage
