import type { Metadata } from 'next'
import Link from 'next/link'

import { createDeviation } from '@/app/(back)/food-safety/actions'
import FoodForm from '@/components/food-safety/FoodForm'
import { Empty, FoodHeader, Pill, RecordLink, Section, Table, Td, fmtTime } from '@/components/food-safety/ui'
import { FOOD_LIST_LIMIT, foodPage, listDeviations, listLots, listPlans, options } from '@/lib/forgeFoodSafety'
import ListCapNote from '@/components/common/ListCapNote'
import { DEVIATION_STATUSES, deviationStatusLabel, dispositionLabel } from '@/lib/forgeFoodSafetyRules'

export const metadata: Metadata = { title: 'Food safety deviations' }

/** Slice 16: deviations (21 CFR 117.150 corrective actions) — automatic from monitoring, or recorded here. */
const DeviationsPage = async ({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) => {
  const { organizationId, rights, timeZone } = await foodPage()
  const query = await searchParams

  const status =
    query.status && DEVIATION_STATUSES.some(item => item.key === query.status)
      ? query.status
      : query.status === 'all'
        ? undefined
        : 'active'

  const [deviations, plans, lots] = await Promise.all([
    listDeviations(organizationId, rights, status),
    rights.manage ? listPlans(organizationId, { ...rights, view: rights.manage }) : Promise.resolve([]),
    rights.manage ? listLots(organizationId, { ...rights, view: rights.manage }) : Promise.resolve([])
  ])

  const approved = plans.filter((plan: any) => plan.status === 'approved')
  const filters = [{ key: 'active', label: 'Open & corrected' }, ...DEVIATION_STATUSES, { key: 'all', label: 'All' }]

  return (
    <div className='flex flex-col gap-6'>
      <FoodHeader
        title='Deviations'
        description='A reading outside a critical limit opens a deviation automatically. Record the correction, root cause and disposition of the affected food; someone else reviews and closes it.'
        current='deviations'
        rights={rights}
      />
      <nav aria-label='Filter deviations' className='flex flex-wrap gap-2 text-sm'>
        {filters.map(item => (
          <Link
            key={item.key}
            href={'/food-safety/deviations?status=' + item.key}
            aria-current={(status || 'all') === item.key ? 'page' : undefined}
            className={
              'rounded-full border px-3 py-1 ' +
              ((status || 'all') === item.key ? 'border-primary text-primary' : 'text-textSecondary')
            }
          >
            {item.label}
          </Link>
        ))}
      </nav>
      <Section title='Deviations' name='deviations'>
        <ListCapNote count={deviations.length} limit={FOOD_LIST_LIMIT} what='deviations' hint='Filter by status to see older ones.' />
        {deviations.length ? (
          <Table
            head={['Number', 'Found', 'Plan / control', 'Location', 'What happened', 'Disposition', 'Status']}
            name='deviations'
          >
            {deviations.map((row: any) => (
              <tr key={row.id} className='border-b last:border-0' data-deviation={row.deviation_number}>
                <Td>
                  <RecordLink href={'/food-safety/deviations/' + row.id}>{row.deviation_number}</RecordLink>
                </Td>
                <Td>{fmtTime(row.detected_at, timeZone)}</Td>
                <Td>
                  {row.forge_food_plans?.plan_number}{' '}
                  {row.forge_food_controls ? '· ' + row.forge_food_controls.code : ''}
                </Td>
                <Td>{row.locations?.name}</Td>
                <Td>{row.description.slice(0, 160)}</Td>
                <Td>{dispositionLabel(row.disposition)}</Td>
                <Td>
                  <Pill status={row.status} label={deviationStatusLabel(row.status)} />
                </Td>
              </tr>
            ))}
          </Table>
        ) : (
          <Empty>No deviations here.</Empty>
        )}
      </Section>
      {rights.manage && approved.length ? (
        <Section title='Record a deviation' name='new-deviation'>
          <p className='text-textSecondary text-sm'>
            For problems found outside monitoring: a failed pre-op, an observation, a customer complaint. Lots you pick
            go on hold.
          </p>
          <FoodForm
            name='deviation'
            action={createDeviation}
            submitLabel='Record deviation'
            fields={[
              {
                name: 'planId',
                label: 'Plan',
                type: 'select',
                required: true,
                emptyLabel: 'Pick a plan',
                options: options(approved, row => `${row.plan_number} ${row.title} (${row.locations?.name})`)
              },
              { name: 'detectedAt', label: 'Found at (if not now)', type: 'datetime' },
              { name: 'description', label: 'What happened', type: 'textarea', required: true },
              { name: 'immediateAction', label: 'Immediate action taken', type: 'textarea' },
              {
                name: 'lotIds',
                label: 'Affected lots (they go on hold)',
                type: 'checkboxes',
                options: options(
                  lots.filter((lot: any) => ['pending', 'released', 'on_hold'].includes(lot.status)),
                  row => `${row.lot_number} · ${row.forge_food_products?.name || row.material_name}`
                )
              }
            ]}
          />
        </Section>
      ) : null}
    </div>
  )
}

export default DeviationsPage
