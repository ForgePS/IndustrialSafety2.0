import type { Metadata } from 'next'
import { notFound } from 'next/navigation'

import { addLotInput, addShipment, changeLotStatus, voidShipment } from '@/app/(back)/food-safety/actions'
import FoodForm from '@/components/food-safety/FoodForm'
import {
  ActivityList,
  Empty,
  Facts,
  FoodHeader,
  Pill,
  RecordLink,
  Section,
  Table,
  Td,
  fmtDate,
  fmtTime
} from '@/components/food-safety/ui'
import { foodPage, listActivity, listLots, loadLot, options } from '@/lib/forgeFoodSafety'
import {
  allergenLabel,
  deviationStatusLabel,
  lotStatusLabel,
  lotTypeLabel,
  shippable,
  supplierStatusLabel
} from '@/lib/forgeFoodSafetyRules'

export const metadata: Metadata = { title: 'Lot' }

const MOVES: Record<string, { key: string; label: string }[]> = {
  pending: [
    { key: 'released', label: 'Release' },
    { key: 'on_hold', label: 'Put on hold' },
    { key: 'rejected', label: 'Reject' },
    { key: 'destroyed', label: 'Destroy' }
  ],
  released: [
    { key: 'on_hold', label: 'Put on hold' },
    { key: 'rejected', label: 'Reject' },
    { key: 'destroyed', label: 'Destroy' }
  ],
  on_hold: [
    { key: 'released', label: 'Release' },
    { key: 'rejected', label: 'Reject' },
    { key: 'destroyed', label: 'Destroy' }
  ],
  rejected: [{ key: 'destroyed', label: 'Destroy' }],
  destroyed: []
}

/** Slice 16: one lot — what went into it, what it went into, where it shipped, holds and monitoring. */
const LotPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params
  const { organizationId, rights, timeZone } = await foodPage()
  const found = await loadLot(organizationId, rights, id)

  if (!found) notFound()

  const { lot, inputs, outputs, shipments, deviations, openDeviations, logs, canManage, canApprove } = found

  const [activity, candidates] = await Promise.all([
    listActivity(organizationId, 'lot', lot.id),
    canManage && (lot.lot_type === 'wip' || lot.lot_type === 'finished')
      ? listLots(organizationId, rights, { status: 'released' })
      : Promise.resolve([])
  ])

  const moves = (MOVES[lot.status] || []).filter(
    move => !(move.key === 'released' && lot.status === 'on_hold' && !canApprove)
  )

  const describe = (row: any) =>
    row
      ? `${row.lot_number} · ${row.forge_food_products?.name || row.material_name || lotTypeLabel(row.lot_type)}`
      : 'Lot you can’t see'

  return (
    <div className='flex flex-col gap-6'>
      <FoodHeader title={`Lot ${lot.lot_number}`} current='lots' rights={rights} />
      <Section title='Lot' name='lot'>
        <div className='flex items-center gap-2'>
          <Pill status={lot.status} label={lotStatusLabel(lot.status)} />
          {lot.status_reason ? <span className='text-sm'>{lot.status_reason}</span> : null}
        </div>
        <Facts
          items={[
            ['Type', lotTypeLabel(lot.lot_type)],
            ['Product / material', lot.forge_food_products?.name || lot.material_name],
            [
              'Allergens',
              lot.forge_food_products
                ? lot.forge_food_products.allergens.map(allergenLabel).join(', ') || 'None declared'
                : '—'
            ],
            [
              'Supplier',
              lot.forge_food_suppliers
                ? `${lot.forge_food_suppliers.name} (${supplierStatusLabel(lot.forge_food_suppliers.status)})`
                : '—'
            ],
            ["Supplier's lot", lot.supplier_lot_number],
            ['Quantity', `${Number(lot.quantity).toLocaleString()} ${lot.unit}`],
            [
              lot.lot_type === 'ingredient' || lot.lot_type === 'packaging' ? 'Received' : 'Produced',
              fmtDate(lot.produced_on)
            ],
            ['Expires', fmtDate(lot.expires_on)],
            ['Location', lot.locations?.name],
            ['Notes', lot.notes]
          ]}
        />
        {openDeviations ? (
          <p className='text-error text-sm font-semibold'>
            Part of {openDeviations} open deviation(s): it can&apos;t be released until they close.
          </p>
        ) : null}
        {canManage && moves.length ? (
          <details>
            <summary className='text-primary cursor-pointer text-sm'>Change status</summary>
            <div className='mt-3'>
              <FoodForm
                name='lot-status'
                action={changeLotStatus.bind(null, lot.id)}
                submitLabel='Update status'
                columns={1}
                fields={[
                  {
                    name: 'status',
                    label: 'New status',
                    type: 'select',
                    required: true,
                    emptyLabel: 'Pick',
                    options: moves
                  },
                  {
                    name: 'reason',
                    label: 'Reason',
                    type: 'textarea',
                    help: 'Required for a hold, a rejection, destruction and releasing a held lot.'
                  }
                ]}
              />
            </div>
          </details>
        ) : null}
      </Section>

      <Section title='One step back: inputs' name='inputs'>
        {inputs.length ? (
          <ul className='flex flex-col gap-1 text-sm'>
            {inputs.map((row: any) => (
              <li key={row.id} data-input={row.lot?.lot_number}>
                {row.lot ? (
                  <RecordLink href={'/food-safety/lots/' + row.input_lot_id}>{describe(row.lot)}</RecordLink>
                ) : (
                  describe(null)
                )}
                {row.quantity ? ` · ${Number(row.quantity).toLocaleString()} used` : ''}
              </li>
            ))}
          </ul>
        ) : (
          <Empty>
            {lot.lot_type === 'ingredient' || lot.lot_type === 'packaging'
              ? 'Received from the supplier above.'
              : 'No inputs recorded.'}
          </Empty>
        )}
        {candidates.length ? (
          <FoodForm
            name='lot-input'
            action={addLotInput.bind(null, lot.id)}
            submitLabel='Add input'
            resetOnSuccess
            fields={[
              {
                name: 'inputLotId',
                label: 'Input lot (released only)',
                type: 'select',
                required: true,
                emptyLabel: 'Pick',
                options: options(
                  candidates.filter((row: any) => row.id !== lot.id),
                  describe
                )
              },
              { name: 'quantity', label: 'Quantity used', type: 'number', step: 'any' }
            ]}
          />
        ) : null}
      </Section>

      <Section title='One step forward: used in and shipped to' name='outputs'>
        {outputs.length ? (
          <ul className='flex flex-col gap-1 text-sm'>
            {outputs.map((row: any) => (
              <li key={row.id}>
                Used in{' '}
                {row.lot ? (
                  <RecordLink href={'/food-safety/lots/' + row.output_lot_id}>{describe(row.lot)}</RecordLink>
                ) : (
                  describe(null)
                )}
                {row.quantity ? ` · ${Number(row.quantity).toLocaleString()} ${lot.unit}` : ''}
              </li>
            ))}
          </ul>
        ) : null}
        {shipments.length ? (
          <Table head={['Shipped', 'Customer', 'Quantity', 'Reference', 'Destination', '']} name='shipments'>
            {shipments.map((row: any) => (
              <tr
                key={row.id}
                className={'border-b last:border-0 ' + (row.voided_at ? 'line-through opacity-60' : '')}
                data-shipment={row.customer_name}
              >
                <Td>{fmtDate(row.shipped_on)}</Td>
                <Td>{row.customer_name}</Td>
                <Td>
                  {Number(row.quantity).toLocaleString()} {row.unit}
                </Td>
                <Td>{row.reference}</Td>
                <Td>{row.destination}</Td>
                <Td>
                  {!row.voided_at && canManage ? (
                    <details>
                      <summary className='text-textSecondary cursor-pointer text-xs'>Void</summary>
                      <FoodForm
                        name={'void-shipment-' + row.id}
                        action={voidShipment.bind(null, lot.id, row.id)}
                        submitLabel='Void shipment'
                        destructive
                        columns={1}
                        fields={[{ name: 'reason', label: 'Reason', required: true }]}
                      />
                    </details>
                  ) : row.voided_at ? (
                    'Voided: ' + row.void_reason
                  ) : null}
                </Td>
              </tr>
            ))}
          </Table>
        ) : !outputs.length ? (
          <Empty>Not used or shipped yet.</Empty>
        ) : null}
        {canManage && shippable(lot) ? (
          <FoodForm
            name='shipment'
            action={addShipment.bind(null, lot.id)}
            submitLabel='Record shipment'
            resetOnSuccess
            columns={3}
            initial={{ unit: lot.unit }}
            fields={[
              { name: 'customerName', label: 'Customer', required: true },
              { name: 'shippedOn', label: 'Shipped on', type: 'date', required: true },
              { name: 'quantity', label: 'Quantity', type: 'number', step: 'any', required: true },
              { name: 'unit', label: 'Unit', required: true },
              { name: 'reference', label: 'BOL / order' },
              { name: 'destination', label: 'Destination' }
            ]}
          />
        ) : null}
      </Section>

      <Section title='Deviations and monitoring' name='lot-quality'>
        {deviations.length ? (
          <ul className='flex flex-col gap-1 text-sm'>
            {deviations.map((row: any) => (
              <li key={row.id}>
                <RecordLink href={'/food-safety/deviations/' + row.id}>{row.deviation_number}</RecordLink> ·{' '}
                {deviationStatusLabel(row.status)} · {row.description.slice(0, 120)}
              </li>
            ))}
          </ul>
        ) : (
          <Empty>No deviations.</Empty>
        )}
        {logs.length ? (
          <Table head={['Taken', 'Control', 'Reading', 'Result']} name='lot-logs'>
            {logs.map((row: any) => (
              <tr key={row.id} className='border-b last:border-0'>
                <Td>{fmtTime(row.recorded_at, timeZone)}</Td>
                <Td>{row.forge_food_controls?.code}</Td>
                <Td>
                  {row.numeric_value !== null
                    ? `${Number(row.numeric_value)} ${row.forge_food_controls?.unit || ''}`
                    : row.passed
                      ? 'Pass'
                      : 'Fail'}
                </Td>
                <Td>
                  <Pill
                    status={row.within_limits ? 'ok' : 'overdue'}
                    label={row.within_limits ? 'Within limits' : 'Outside limit'}
                  />
                </Td>
              </tr>
            ))}
          </Table>
        ) : null}
      </Section>

      <Section title='Activity' name='activity'>
        <ActivityList items={activity} timeZone={timeZone} />
      </Section>
    </div>
  )
}

export default LotPage
