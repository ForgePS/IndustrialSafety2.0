import type { Metadata } from 'next'
import { notFound } from 'next/navigation'

import { Empty, Face, HrHeader, Panel, Pill, Row, Rows } from '@/components/hr/HrBits'
import { HrFormButton } from '@/components/hr/HrForm'
import { attendanceFields, enterLeaveFields } from '@/components/hr/hrFields'
import {
  BalanceCards,
  GoalPanel,
  PointsMeter,
  RequestList,
  reviewStartFields,
  ReviewRows,
  StartReviewButton
} from '@/components/hr/HrPieces'
import { hrPage, listAttendance, listGoals, listReviews, listReviewTemplates, personBalances } from '@/lib/forgeHr'
import { attendanceLabel, hours, tenure } from '@/lib/forgeHrRules'
import { formatDate } from '@/lib/forgeSupplyRules'

import { enterLeave, recordAttendance } from '../../../hr/actions/timeOff'

export const metadata: Metadata = { title: 'Team Member' }

/** Slice 49: what a supervisor sees about one person on their team. No pay, files, cases or reasons for leave. */
const TeamMemberPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const session = await hrPage('team')
  const { id } = await params
  const person = session.person(id)

  if (!person || !session.team.has(id)) notFound()

  const [{ types, requests, balances }, attendance, reviews, goals, templates] = await Promise.all([
    personBalances(session.organizationId, id, session.today),
    listAttendance(session.organizationId, { personnelId: id }),
    listReviews(session.organizationId, id),
    listGoals(session.organizationId, id),
    listReviewTemplates(session.organizationId)
  ])

  const entries = attendance.filter(row => !row.removed_at)

  return (
    <div className='flex flex-col gap-6'>
      <div className='flex flex-wrap items-center gap-5'>
        <Face name={person.name} large />
        <div className='min-w-0 flex-1'>
          <HrHeader
            back={{ href: '/my-team', label: 'My Team' }}
            title={person.name}
            description={[
              person.job,
              person.department,
              tenure(person.hire_date, session.today) && `${tenure(person.hire_date, session.today)} with us`,
              person.phone
            ]
              .filter(Boolean)
              .join(' · ')}
          >
            <HrFormButton
              label='Enter time off'
              title={`Time off for ${person.name}`}
              description='Approved as soon as you save it.'
              fields={enterLeaveFields(types)}
              action={enterLeave}
              base={{ personnel_id: id }}
            />
            <HrFormButton
              label='Record attendance'
              title={`Attendance for ${person.name}`}
              fields={attendanceFields(session.today)}
              action={recordAttendance}
              base={{ personnel_id: id }}
              submit='Record'
            />
          </HrHeader>
        </div>
      </div>
      <BalanceCards balances={balances} />
      <div className='grid items-start gap-6 xl:grid-cols-2'>
        <Panel title='Time off' flush>
          <RequestList requests={[...requests].reverse().slice(0, 20)} today={session.today} />
        </Panel>
        <Panel title='Attendance'>
          <PointsMeter rows={attendance} session={session} />
          <div className='mt-4 border-t'>
            {entries.length ? (
              <Rows>
                {entries.slice(0, 15).map(row => (
                  <Row
                    key={row.id}
                    end={
                      Number(row.points) ? (
                        <Pill tone='amber'>{hours(row.points)}</Pill>
                      ) : (
                        <Pill tone='green'>No points</Pill>
                      )
                    }
                  >
                    {attendanceLabel(row.kind)}, {formatDate(row.event_on)}
                  </Row>
                ))}
              </Rows>
            ) : (
              <Empty title='Nothing recorded' />
            )}
          </div>
        </Panel>
        <Panel
          title='Reviews'
          flush
          action={<StartReviewButton personnelId={id} fields={reviewStartFields(templates, session.today)} />}
        >
          <ReviewRows
            reviews={reviews.filter(review => review.reviewer_id === session.me?.id && review.status !== 'canceled')}
            base='/my-team/reviews/'
            session={session}
          />
        </Panel>
        <GoalPanel goals={goals} personnelId={id} today={session.today} />
      </div>
    </div>
  )
}

export default TeamMemberPage
