import type { Metadata } from 'next'
import Link from 'next/link'
import { Card, CardContent } from '@repo/ui/components/ui/card'

import { FoodHeader, Pill, RecordLink, Section, Table, Td, fmtTime } from '@/components/food-safety/ui'
import { foodOverview, foodPage } from '@/lib/forgeFoodSafety'
import { describeLimits, frequencyLabel } from '@/lib/forgeFoodSafetyRules'

export const metadata: Metadata = { title: 'Food Safety' }

const DUE_LABEL: Record<string, string> = {
  never: 'Never recorded',
  ok: 'On schedule',
  due_soon: 'Due now',
  overdue: 'Overdue'
}

/** Slice 16: Food Safety overview. Every number is counted from the records in the person's scope. */
const FoodSafetyPage = async () => {
  const { organizationId, rights, timeZone } = await foodPage()
  const overview = await foodOverview(organizationId, rights)

  const tiles: { label: string; value: number; href: string; bad?: boolean }[] = [
    {
      label: 'Monitoring overdue',
      value: overview.monitoringOverdue,
      href: '/food-safety/monitoring',
      bad: overview.monitoringOverdue > 0
    },
    {
      label: 'Open deviations',
      value: overview.openDeviations,
      href: '/food-safety/deviations',
      bad: overview.openDeviations > 0
    },
    {
      label: 'Lots on hold',
      value: overview.lotsOnHold,
      href: '/food-safety/lots?status=on_hold',
      bad: overview.lotsOnHold > 0
    },
    {
      label: 'Records past review deadline',
      value: overview.overdueReview,
      href: '/food-safety/monitoring#review',
      bad: overview.overdueReview > 0
    },
    { label: 'Records awaiting review', value: overview.unreviewed, href: '/food-safety/monitoring#review' },
    {
      label: 'Program tasks overdue',
      value: overview.tasksOverdue,
      href: '/food-safety/programs',
      bad: overview.tasksOverdue > 0
    },
    {
      label: 'Environmental positives (30 days)',
      value: overview.empPositive,
      href: '/food-safety/programs',
      bad: overview.empPositive > 0
    },
    { label: 'Plans awaiting approval', value: overview.plansInReview, href: '/food-safety/plans' },
    {
      label: 'Plans due for reanalysis',
      value: overview.reanalysisDue,
      href: '/food-safety/plans',
      bad: overview.reanalysisDue > 0
    },
    { label: 'Changes awaiting review', value: overview.changesPending, href: '/food-safety/changes?status=submitted' }
  ]

  const attention = overview.board
    .filter((row: any) => row.due !== 'ok')
    .sort((a: any, b: any) => (a.due === 'overdue' ? -1 : 1) - (b.due === 'overdue' ? -1 : 1))

  return (
    <div className='flex flex-col gap-6'>
      <FoodHeader
        title='Food Safety'
        description='Food safety plans under FSMA preventive controls with HACCP critical control points, monitoring and deviations, verification, lot traceability and recalls, prerequisite programs, suppliers and change control.'
        current='overview'
        rights={rights}
      />
      <div className='grid gap-3 sm:grid-cols-2 lg:grid-cols-5' data-food-kpis>
        {tiles.map(tile => (
          <Link key={tile.label} href={tile.href} data-kpi={tile.label}>
            <Card className='h-full hover:shadow-md'>
              <CardContent className='p-4'>
                <p className={'text-3xl font-bold ' + (tile.bad ? 'text-error' : 'text-textPrimary')}>{tile.value}</p>
                <p className='text-textSecondary text-sm'>{tile.label}</p>
              </CardContent>
            </Card>
          </Link>
        ))}
      </div>
      <Section title='Controls needing a reading' name='attention'>
        {attention.length ? (
          <Table
            head={['Control', 'Plan', 'Location', 'Limits', 'Frequency', 'Last reading', 'Status']}
            name='attention'
          >
            {attention.slice(0, 25).map((row: any) => (
              <tr key={row.id} className='border-b last:border-0' data-control={row.code}>
                <Td>
                  <strong>{row.code}</strong> {row.name}
                </Td>
                <Td>
                  <RecordLink href={'/food-safety/plans/' + row.plan_id}>{row.plan?.plan_number}</RecordLink>
                </Td>
                <Td>{row.plan?.locations?.name}</Td>
                <Td>{describeLimits(row)}</Td>
                <Td>{frequencyLabel(row.frequency_minutes)}</Td>
                <Td>{fmtTime(row.last?.recorded_at, timeZone)}</Td>
                <Td>
                  <Pill status={row.due} label={DUE_LABEL[row.due]} />
                </Td>
              </tr>
            ))}
          </Table>
        ) : (
          <p className='text-textSecondary text-sm'>
            {overview.board.length
              ? 'Every control is on schedule.'
              : 'No approved food safety plan yet. Start with a plan.'}
          </p>
        )}
      </Section>
    </div>
  )
}

export default FoodSafetyPage
