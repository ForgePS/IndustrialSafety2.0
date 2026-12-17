import type { Metadata } from 'next'
import Link from 'next/link'
import { Button } from '@repo/ui/components/ui/button'

import { Empty, FoodHeader, Pill, RecordLink, Section, Table, Td, fmtDate } from '@/components/food-safety/ui'
import { FOOD_LIST_LIMIT, foodPage, listChanges } from '@/lib/forgeFoodSafety'
import ListCapNote from '@/components/common/ListCapNote'
import { CHANGE_STATUSES, changeStatusLabel, changeTypeLabel, impactLabel } from '@/lib/forgeFoodSafetyRules'

export const metadata: Metadata = { title: 'Change control' }

/** Slice 16: management of change for recipes, process steps, limits, equipment, suppliers and packaging. */
const ChangesPage = async ({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) => {
  const { organizationId, rights } = await foodPage()
  const query = await searchParams

  const status = CHANGE_STATUSES.some(item => item.key === query.status)
    ? query.status
    : query.status === 'all'
      ? undefined
      : 'active'

  const changes = await listChanges(organizationId, rights, status)
  const filters = [{ key: 'active', label: 'In progress' }, ...CHANGE_STATUSES, { key: 'all', label: 'All' }]

  return (
    <div className='flex flex-col gap-6'>
      <FoodHeader
        title='Change control'
        description='Every change that can affect food safety is requested, assessed, approved by someone else, implemented and verified. Changes that touch the plan produce a new plan version.'
        current='changes'
        rights={rights}
        actions={
          rights.manage ? (
            <Button asChild>
              <Link href='/food-safety/changes/new'>Request a change</Link>
            </Button>
          ) : null
        }
      />
      <nav aria-label='Filter changes' className='flex flex-wrap gap-2 text-sm'>
        {filters.map(item => (
          <Link
            key={item.key}
            href={'/food-safety/changes?status=' + item.key}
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
      <Section title='Changes' name='changes'>
        <ListCapNote count={changes.length} limit={FOOD_LIST_LIMIT} what='changes' hint='Filter by status to see older ones.' />
        {changes.length ? (
          <Table head={['Number', 'Title', 'Type', 'Impact', 'Plan', 'Location', 'Target', 'Status']} name='changes'>
            {changes.map((row: any) => (
              <tr key={row.id} className='border-b last:border-0' data-change={row.title}>
                <Td>
                  <RecordLink href={'/food-safety/changes/' + row.id}>{row.change_number}</RecordLink>
                </Td>
                <Td>{row.title}</Td>
                <Td>{changeTypeLabel(row.change_type)}</Td>
                <Td>{impactLabel(row.impact)}</Td>
                <Td>
                  {row.forge_food_plans ? `${row.forge_food_plans.plan_number} v${row.forge_food_plans.version}` : '—'}
                </Td>
                <Td>{row.locations?.name}</Td>
                <Td>{fmtDate(row.target_date)}</Td>
                <Td>
                  <Pill status={row.status} label={changeStatusLabel(row.status)} />
                </Td>
              </tr>
            ))}
          </Table>
        ) : (
          <Empty>No change requests here.</Empty>
        )}
      </Section>
    </div>
  )
}

export default ChangesPage
