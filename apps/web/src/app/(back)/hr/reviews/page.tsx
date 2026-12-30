import type { Metadata } from 'next'
import Link from 'next/link'
import { Button } from '@repo/ui/components/ui/button'

import { Empty, HrHeader, HrTabs, Meter, Panel, Stat, StatRow } from '@/components/hr/HrBits'
import { HrFormButton } from '@/components/hr/HrForm'
import { reviewStartFields, ReviewRows } from '@/components/hr/HrPieces'
import { everyone, hrPage, listGoals, listReviews, listReviewTemplates, structureChoices } from '@/lib/forgeHr'
import { EMPLOYMENT_TYPES, RATINGS } from '@/lib/forgeHrRules'

import { startCycle } from '../actions/reviews'

export const metadata: Metadata = { title: 'Reviews' }

/** Slice 49: performance reviews across the people the viewer reaches. */
const ReviewsPage = async () => {
  const session = await hrPage('performance')
  const { organizationId, today } = session

  const [all, templates, goals, choices] = await Promise.all([
    listReviews(organizationId),
    listReviewTemplates(organizationId),
    listGoals(organizationId),
    structureChoices(organizationId)
  ])

  const reaches = (id: string) => session.can('performance', session.person(id)) && id !== session.me?.id
  const reviews = all.filter(review => reaches(review.personnel_id) && review.status !== 'canceled')
  const open = reviews.filter(review => review.status !== 'complete')
  const done = reviews.filter(review => review.status === 'complete')

  const year = done.filter(
    review => review.period_end >= `${Number(today.slice(0, 4)) - 1}${today.slice(4)}` && review.overall
  )

  const spread = RATINGS.map(rating => ({
    ...rating,
    count: year.filter(review => Math.round(Number(review.overall)) === Number(rating.key)).length
  }))

  const most = Math.max(1, ...spread.map(item => item.count))
  const mine = goals.filter(goal => reaches(goal.personnel_id))

  return (
    <div className='flex flex-col gap-6'>
      <HrHeader
        eyebrow={session.organizationName}
        title='Reviews'
        description='The employee reflects, their supervisor writes, they talk, and the employee signs.'
      >
        {everyone(session.rights.performance) ? (
          <Button asChild variant='ghostPrimary'>
            <Link href='/hr/settings/reviews'>Review forms</Link>
          </Button>
        ) : null}
        <HrFormButton
          label='Start reviews'
          variant='default'
          title='Start reviews for a group'
          description='Each person’s supervisor writes their review. For one person, open their HR file.'
          fields={[
            { name: 'name', label: 'Name', required: true, value: `${today.slice(0, 4)} annual reviews` },
            ...reviewStartFields(templates, today),
            { name: 'heading', label: 'Who', type: 'heading' },
            {
              name: 'location_id',
              label: 'Location',
              type: 'select',
              placeholder: 'All locations',
              options: choices.locations,
              half: true
            },
            {
              name: 'department_id',
              label: 'Department',
              type: 'select',
              placeholder: 'All departments',
              options: choices.departments,
              half: true
            },
            {
              name: 'employment_type',
              label: 'Employment type',
              type: 'select',
              placeholder: 'All types',
              options: [...EMPLOYMENT_TYPES],
              half: true
            }
          ]}
          action={startCycle}
          submit='Start reviews'
        />
      </HrHeader>
      <HrTabs rights={session.rights} active='reviews' />
      <StatRow>
        <Stat label='In progress' value={open.length} tone='violet' />
        <Stat
          label='Overdue'
          value={open.filter(review => review.due_on < today).length}
          tone={open.some(review => review.due_on < today) ? 'red' : 'green'}
        />
        <Stat label='Waiting for a signature' value={open.filter(review => review.status === 'shared').length} />
        <Stat
          label='Goals on track'
          value={`${mine.filter(goal => goal.status === 'done' || !goal.due_on || goal.due_on >= today).length} of ${mine.length}`}
        />
      </StatRow>
      <div className='grid items-start gap-6 xl:grid-cols-[2fr_1fr]'>
        <Panel title='In progress' flush>
          <ReviewRows reviews={open} base='/hr/reviews/' session={session} showPerson />
        </Panel>
        <Panel title='Ratings' description='Completed in the last 12 months.'>
          {year.length ? (
            <ul className='flex flex-col gap-3 text-sm'>
              {[...spread].reverse().map(item => (
                <li key={item.key}>
                  <span className='mb-1 flex justify-between'>
                    {item.key}: {item.label}
                    <strong>{item.count}</strong>
                  </span>
                  <Meter percent={(item.count / most) * 100} label={item.label} />
                </li>
              ))}
            </ul>
          ) : (
            <Empty title='None completed yet' />
          )}
        </Panel>
      </div>
      {done.length ? (
        <Panel title='Completed' flush>
          <ReviewRows reviews={done.slice(0, 50)} base='/hr/reviews/' session={session} showPerson />
        </Panel>
      ) : null}
    </div>
  )
}

export default ReviewsPage
