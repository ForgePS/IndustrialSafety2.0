import type { Metadata } from 'next'
import Link from 'next/link'
import { TbCalendarPlus, TbMessage } from 'react-icons/tb'
import { Button } from '@repo/ui/components/ui/button'

import { Empty, Facts, HrHeader, Notice, Panel, Pill, Row, Rows } from '@/components/hr/HrBits'
import {
  BalanceCards,
  FileList,
  GoalPanel,
  PointsMeter,
  ProgressLine,
  RequestList,
  ReviewRows,
  StepList
} from '@/components/hr/HrPieces'
import HrUpload from '@/components/hr/HrUpload'
import {
  currentPay,
  hrPage,
  listAttendance,
  listEnrollments,
  listFiles,
  listGoals,
  listHolidays,
  listJourneys,
  listPay,
  listPlans,
  listReviews,
  personBalances
} from '@/lib/forgeHr'
import {
  addDays,
  attendanceLabel,
  coverageLabel,
  EMPLOYEE_UPLOAD_CATEGORIES,
  FILE_CATEGORIES,
  hours,
  money,
  payText,
  tenure
} from '@/lib/forgeHrRules'
import { formatDate } from '@/lib/forgeSupplyRules'

export const metadata: Metadata = { title: 'My HR' }

/** Slice 49: everything HR about the signed-in person, and what they still have to do. */
const MyHrPage = async () => {
  const session = await hrPage('self')
  const { me, organizationId, today } = session

  if (!me)
    return (
      <div className='flex flex-col gap-6'>
        <HrHeader eyebrow={session.organizationName} title='My HR' />
        <Notice>
          Your sign-in isn’t linked to a personnel file yet. Ask HR to link it, then your time off, reviews and files
          show here.
        </Notice>
      </div>
    )

  const [{ requests, balances }, journeys, reviews, goals, files, attendance, pay, plans, enrollments, holidays] =
    await Promise.all([
      personBalances(organizationId, me.id, today),
      listJourneys(organizationId, { personnelId: me.id, status: 'active' }),
      listReviews(organizationId, me.id),
      listGoals(organizationId, me.id),
      listFiles(organizationId, { personnelId: me.id }),
      listAttendance(organizationId, { personnelId: me.id }),
      listPay(organizationId, me.id),
      listPlans(organizationId),
      listEnrollments(organizationId, me.id),
      listHolidays(organizationId, today, addDays(today, 120))
    ])

  const onboarding = journeys.find(journey => journey.kind === 'onboarding')
  const steps = journeys.flatMap(journey => journey.steps.filter(step => step.owner === 'employee'))
  const shownReviews = reviews.filter(review => review.status !== 'canceled')
  const waiting = shownReviews.filter(review => review.status === 'self' || review.status === 'shared')
  const now = currentPay(pay, me.id, today)
  const upcoming = requests.filter(request => request.end_on >= today && request.status !== 'canceled')
  const counted = attendance.filter(row => !row.removed_at && row.counts_until > today)
  const benefits = enrollments.filter(item => !item.end_on || item.end_on >= today)

  return (
    <div className='flex flex-col gap-6'>
      <HrHeader
        eyebrow={session.organizationName}
        title={`Hello, ${me.name.split(' ')[0]}`}
        description={[
          me.job,
          me.department,
          tenure(me.hire_date, today) && `${tenure(me.hire_date, today)} with us`,
          session.name(me.supervisor_id) && `reports to ${session.name(me.supervisor_id)}`
        ]
          .filter(Boolean)
          .join(' · ')}
      >
        <Button asChild variant='outline'>
          <Link href='/my-hr/contact'>
            <TbMessage />
            Contact HR
          </Link>
        </Button>
        <Button asChild>
          <Link href='/my-hr/time-off'>
            <TbCalendarPlus />
            Ask for time off
          </Link>
        </Button>
      </HrHeader>

      {waiting.map(review => (
        <Notice key={review.id} tone='violet'>
          <span className='flex flex-wrap items-center justify-between gap-3'>
            {review.status === 'self'
              ? `Your self-review for ${review.name} is due ${formatDate(review.due_on)}.`
              : `${review.name} is ready for you to read and sign.`}
            <Link href={'/my-hr/reviews/' + review.id} className='font-semibold hover:underline'>
              {review.status === 'self' ? 'Start self-review' : 'Read and sign'} →
            </Link>
          </span>
        </Notice>
      ))}

      {steps.some(step => step.status === 'open') || onboarding ? (
        <Panel
          title={onboarding ? 'Getting started' : 'Before you go'}
          description={onboarding ? 'Your part of onboarding. HR and your supervisor have the rest.' : undefined}
        >
          <div className='mb-5 max-w-md'>
            <ProgressLine journey={{ ...(onboarding || journeys[0]!), steps }} today={today} />
          </div>
          {steps.length ? (
            <StepList
              journey={{ ...(onboarding || journeys[0]!), steps }}
              viewer='employee'
              today={today}
              personnelId={me.id}
            />
          ) : (
            <p className='text-sm'>Nothing for you to do. You’re all set.</p>
          )}
        </Panel>
      ) : null}

      <BalanceCards balances={balances} />

      <div className='grid items-start gap-6 xl:grid-cols-2'>
        <Panel
          title='My time off'
          flush
          action={
            <Link href='/my-hr/time-off' className='text-primary text-sm font-medium hover:underline'>
              See all
            </Link>
          }
        >
          {upcoming.length ? (
            <RequestList requests={upcoming.slice(0, 5)} mine today={today} />
          ) : (
            <Empty title='Nothing booked' />
          )}
        </Panel>
        <Panel title='Holidays coming up' flush>
          {holidays.length ? (
            <Rows>
              {holidays
                .filter(holiday => !holiday.location_id || holiday.location_id === me.location_id)
                .slice(0, 5)
                .map(holiday => (
                  <Row
                    key={holiday.id}
                    end={<span className='text-textSecondary'>{formatDate(holiday.holiday_on)}</span>}
                  >
                    {holiday.name}
                  </Row>
                ))}
            </Rows>
          ) : (
            <Empty title='None in the next four months' />
          )}
        </Panel>
        <Panel title='My reviews' flush>
          <ReviewRows reviews={shownReviews} base='/my-hr/reviews/' session={session} />
        </Panel>
        <GoalPanel goals={goals} personnelId={me.id} today={today} />
        <Panel title='My attendance'>
          <PointsMeter rows={attendance} session={session} />
          {counted.length ? (
            <ul className='mt-4 divide-y border-t text-sm'>
              {counted.map(row => (
                <li key={row.id} className='flex justify-between gap-3 py-2'>
                  <span>
                    {attendanceLabel(row.kind)}, {formatDate(row.event_on)}
                  </span>
                  <span className='text-textSecondary'>
                    {Number(row.points) ? `${hours(row.points)} until ${formatDate(row.counts_until)}` : 'No points'}
                  </span>
                </li>
              ))}
            </ul>
          ) : null}
        </Panel>
        <Panel
          title='My files'
          flush
          action={
            <HrUpload
              owner={{ personnel_id: me.id }}
              categories={FILE_CATEGORIES.filter(item => EMPLOYEE_UPLOAD_CATEGORIES.includes(item.key))}
              size='sm'
            />
          }
        >
          <FileList files={files.filter(file => file.employee_can_see)} today={today} />
        </Panel>
        <Panel title='My pay'>
          <details>
            <summary className='text-primary cursor-pointer text-sm font-medium'>Show my pay</summary>
            <div className='mt-4'>
              <Facts
                items={[
                  ['Pay', payText(now?.pay_type, now?.rate)],
                  ['Since', formatDate(now?.effective_on)]
                ]}
              />
            </div>
          </details>
        </Panel>
        <Panel title='My benefits' flush>
          {benefits.length ? (
            <Rows>
              {benefits.map(item => (
                <Row
                  key={item.id}
                  end={
                    item.coverage === 'waived' ? (
                      <Pill>Waived</Pill>
                    ) : (
                      <span className='text-textSecondary'>{money(item.employee_cost)} a paycheck</span>
                    )
                  }
                >
                  <p className='font-medium'>{plans.find(plan => plan.id === item.plan_id)?.name}</p>
                  <p className='text-textSecondary'>{coverageLabel(item.coverage)}</p>
                </Row>
              ))}
            </Rows>
          ) : (
            <Empty title='No benefits on file' />
          )}
        </Panel>
      </div>
    </div>
  )
}

export default MyHrPage
