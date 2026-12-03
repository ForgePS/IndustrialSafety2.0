import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { createServiceRoleClient } from '@repo/supabase/server'

import { completeTrace } from '@/app/(back)/food-safety/actions'
import FoodForm from '@/components/food-safety/FoodForm'
import { Empty, Facts, FoodHeader, Pill, RecordLink, Section, Table, Td, fmtTime } from '@/components/food-safety/ui'
import { covers, foodPage, loadSettings, traceFrom } from '@/lib/forgeFoodSafety'
import { lotStatusLabel, lotTypeLabel, recallSummary } from '@/lib/forgeFoodSafetyRules'

export const metadata: Metadata = { title: 'Trace' }

/**
 * Slice 16: a mock or actual recall trace. While it runs, the page shows the live trace through the genealogy
 * and shipments; completing it stores what it found and how long it took.
 */
const TracePage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params
  const { organizationId, rights, timeZone } = await foodPage()

  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound()

  const { data: trace } = await (createServiceRoleClient() as any)
    .from('forge_food_trace_exercises')
    .select('*, forge_food_lots(id, lot_number, location_id)')
    .eq('organization_id', organizationId)
    .eq('id', id)
    .maybeSingle()

  if (!trace || !covers(rights.view, trace.forge_food_lots?.location_id)) notFound()

  const settings = await loadSettings(organizationId)
  const live = trace.completed_at ? null : await traceFrom(organizationId, rights, trace.start_lot_id, trace.direction)
  const now = new Date().toISOString()

  const summary =
    trace.summary ||
    recallSummary({
      lots: live!.lots,
      shipments: live!.shipments,
      startedAt: trace.started_at,
      completedAt: now,
      targetMinutes: trace.target_minutes
    })

  const lots = trace.completed_at ? trace.summary.lots : live!.lots

  return (
    <div className='flex flex-col gap-6'>
      <FoodHeader
        title={`${trace.kind === 'actual' ? 'Recall trace' : 'Mock recall'} ${trace.trace_number}`}
        current='lots'
        rights={rights}
      />
      <Section title='Trace' name='trace'>
        <div className='flex items-center gap-2'>
          {trace.completed_at ? (
            <Pill
              status={trace.within_target ? 'ok' : 'overdue'}
              label={trace.within_target ? 'Completed within target' : 'Completed over target'}
            />
          ) : (
            <Pill status='due_soon' label='In progress' />
          )}
        </div>
        <Facts
          items={[
            [
              'Start lot',
              <RecordLink key='l' href={'/food-safety/lots/' + trace.start_lot_id}>
                {trace.forge_food_lots?.lot_number}
              </RecordLink>
            ],
            [
              'Direction',
              trace.direction === 'both' ? 'Both ways' : trace.direction === 'forward' ? 'Forward' : 'Back'
            ],
            ['Started', fmtTime(trace.started_at, timeZone)],
            ['Completed', fmtTime(trace.completed_at, timeZone)],
            ['Minutes', `${summary.minutes} of ${trace.target_minutes || settings.mockRecallTargetMinutes} target`],
            ['Lots found', summary.lotCount],
            ['Still in the plant', summary.lotsInPlant],
            ['Shipments', summary.shipmentCount],
            ['Notes', trace.notes]
          ]}
        />
        {trace.summary?.hidden_lots || live?.hiddenCount ? (
          <p className='text-warning text-sm'>
            {trace.summary?.hidden_lots || live?.hiddenCount} more lot(s) at locations outside your access are part of
            this trace.
          </p>
        ) : null}
        {!trace.completed_at && rights.manage ? (
          <FoodForm
            name='complete-trace'
            action={completeTrace.bind(null, trace.id)}
            submitLabel='Complete trace'
            columns={1}
            confirm='Complete the trace? The result is stored as it stands now.'
            fields={[{ name: 'notes', label: 'Notes (gaps found, people involved)', type: 'textarea' }]}
          />
        ) : null}
      </Section>
      <Section title='Customers to contact' name='customers'>
        {summary.customers.length ? (
          <Table head={['Customer', 'Shipments', 'Quantity']} name='customers'>
            {summary.customers.map((row: any) => (
              <tr key={row.customer} className='border-b last:border-0' data-customer={row.customer}>
                <Td>{row.customer}</Td>
                <Td>{row.shipments}</Td>
                <Td>
                  {Object.entries(row.quantities)
                    .map(([unit, quantity]) => `${Number(quantity).toLocaleString()} ${unit}`)
                    .join(', ')}
                </Td>
              </tr>
            ))}
          </Table>
        ) : (
          <Empty>No shipments reached customers.</Empty>
        )}
      </Section>
      <Section title='Lots in the trace' name='trace-lots'>
        <Table head={['Lot', 'Steps from start', 'Type', 'Status']} name='trace-lots'>
          {lots.map((row: any) => (
            <tr key={row.id} className='border-b last:border-0' data-trace-lot={row.lot_number}>
              <Td>
                <RecordLink href={'/food-safety/lots/' + row.id}>{row.lot_number}</RecordLink>
              </Td>
              <Td>{row.depth === 0 ? 'Start' : row.depth > 0 ? `${row.depth} forward` : `${-row.depth} back`}</Td>
              <Td>{row.lot_type ? lotTypeLabel(row.lot_type) : '—'}</Td>
              <Td>{lotStatusLabel(row.status)}</Td>
            </tr>
          ))}
        </Table>
      </Section>
    </div>
  )
}

export default TracePage
