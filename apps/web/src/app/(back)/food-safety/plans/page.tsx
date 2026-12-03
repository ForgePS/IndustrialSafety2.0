import type { Metadata } from 'next'
import Link from 'next/link'
import { Button } from '@repo/ui/components/ui/button'

import { Empty, FoodHeader, Pill, RecordLink, Section, Table, Td, fmtDate } from '@/components/food-safety/ui'
import { foodPage, listPlans, todayIso } from '@/lib/forgeFoodSafety'
import { planStatusLabel } from '@/lib/forgeFoodSafetyRules'

export const metadata: Metadata = { title: 'Food safety plans' }

/** Slice 16: food safety plans in the person's locations, current versions first. */
const PlansPage = async ({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) => {
  const { organizationId, rights } = await foodPage()
  const query = await searchParams
  const includeClosed = query.closed === '1'
  const plans = await listPlans(organizationId, rights, { includeClosed })
  const today = todayIso()

  return (
    <div className='flex flex-col gap-6'>
      <FoodHeader
        title='Food safety plans'
        description='One written plan per facility: products, process flow, hazard analysis and preventive controls. Approved versions are locked; changes go through change control as a new version.'
        current='plans'
        rights={rights}
        actions={
          rights.manage ? (
            <Button asChild>
              <Link href='/food-safety/plans/new'>New plan</Link>
            </Button>
          ) : null
        }
      />
      <Section
        title={includeClosed ? 'All versions' : 'Current plans'}
        actions={
          <Link
            href={includeClosed ? '/food-safety/plans' : '/food-safety/plans?closed=1'}
            className='text-primary text-sm hover:underline'
          >
            {includeClosed ? 'Hide superseded and retired' : 'Show superseded and retired'}
          </Link>
        }
      >
        {plans.length ? (
          <Table head={['Plan', 'Version', 'Title', 'Location', 'Status', 'Approved', 'Reanalysis due']} name='plans'>
            {plans.map((plan: any) => (
              <tr key={plan.id} className='border-b last:border-0' data-plan={plan.title}>
                <Td>
                  <RecordLink href={'/food-safety/plans/' + plan.id}>{plan.plan_number}</RecordLink>
                </Td>
                <Td>v{plan.version}</Td>
                <Td>{plan.title}</Td>
                <Td>{plan.locations?.name}</Td>
                <Td>
                  <Pill status={plan.status} label={planStatusLabel(plan.status)} />
                </Td>
                <Td>{fmtDate(plan.approved_at)}</Td>
                <Td
                  className={
                    plan.status === 'approved' && plan.reanalysis_due_on && plan.reanalysis_due_on <= today
                      ? 'text-error font-semibold'
                      : ''
                  }
                >
                  {plan.status === 'approved' ? fmtDate(plan.reanalysis_due_on) : '—'}
                </Td>
              </tr>
            ))}
          </Table>
        ) : (
          <Empty>No food safety plans yet.</Empty>
        )}
      </Section>
    </div>
  )
}

export default PlansPage
