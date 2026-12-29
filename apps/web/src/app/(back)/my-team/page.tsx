import type { Metadata } from 'next'
import { TbCalendarOff, TbClipboardCheck, TbStar, TbUsers } from 'react-icons/tb'

import { Empty, HrHeader, Notice, Panel, Pill, Row, Rows, Stat, StatRow, Who } from '@/components/hr/HrBits'
import { HrFormButton } from '@/components/hr/HrForm'
import { attendanceFields, enterLeaveFields } from '@/components/hr/hrFields'
import { OutGrid, overlapping, ProgressLine, RequestToDecide, ReviewRows, StepList } from '@/components/hr/HrPieces'
import {
  hrPage,
  isCurrent,
  listAbsences,
  listAttendance,
  listHolidays,
  listJourneys,
  listLeave,
  listLeaveTypes,
  listReviews,
  personOptions,
  pointsByPerson
} from '@/lib/forgeHr'
import { addDays, attendanceStep, hours } from '@/lib/forgeHrRules'

import { enterLeave, recordAttendance } from '../hr/actions/timeOff'

export const metadata: Metadata = { title: 'My Team' }

/** Slice 49: a supervisor's page: requests to decide, who is out, onboarding steps and reviews to write. */
const MyTeamPage = async () => {
  const session = await hrPage('team')
  const { organizationId, today, me } = session
  const people = session.people.filter(person => session.team.has(person.id) && isCurrent(person))

  if (!people.length)
    return (
      <div className='flex flex-col gap-6'>
        <HrHeader eyebrow={session.organizationName} title='My Team' />
        <Notice tone='blue'>
          {me
            ? 'No one has you as their supervisor yet. HR sets the supervisor on each personnel file.'
            : 'Your sign-in isn’t linked to a personnel file yet. Ask HR to link it.'}
        </Notice>
      </div>
    )

  const ids = new Set(people.map(person => person.id))

  const [leave, absences, holidays, journeys, reviews, attendance, types] = await Promise.all([
    listLeave(organizationId, { status: ['pending', 'approved'], from: today }),
    listAbsences(organizationId),
    listHolidays(organizationId, today, addDays(today, 14)),
    listJourneys(organizationId, { status: 'active' }),
    listReviews(organizationId),
    listAttendance(organizationId, { countingOn: today }),
    listLeaveTypes(organizationId)
  ])

  const waiting = leave.filter(request => request.status === 'pending' && ids.has(request.personnel_id))
  const approved = leave.filter(request => request.status === 'approved')

  const away = absences.filter(
    item => item.status === 'open' && item.schedule === 'continuous' && ids.has(item.personnel_id)
  )

  const mine = journeys
    .filter(journey => ids.has(journey.personnel_id))
    .map(journey => ({ ...journey, steps: journey.steps.filter(step => step.owner === 'supervisor') }))

  const steps = mine.reduce((sum, journey) => sum + journey.steps.filter(step => step.status === 'open').length, 0)

  const toWrite = reviews.filter(
    review => review.reviewer_id === me?.id && ['self', 'manager', 'shared'].includes(review.status)
  )

  const points = pointsByPerson(attendance, today)

  const out = new Set([
    ...approved
      .filter(request => ids.has(request.personnel_id) && request.start_on <= today && request.end_on >= today)
      .map(request => request.personnel_id),
    ...away.filter(item => item.start_on <= today).map(item => item.personnel_id)
  ])

  const choices = personOptions(people)

  return (
    <div className='flex flex-col gap-6'>
      <HrHeader
        eyebrow={session.organizationName}
        title='My Team'
        description='Everyone who reports to you, and to the people under you.'
      >
        <HrFormButton
          label='Enter time off'
          title='Enter time off'
          description='For someone who called in or can’t use Forge. Approved as soon as you save it.'
          fields={enterLeaveFields(types, choices)}
          action={enterLeave}
        />
        <HrFormButton
          label='Record attendance'
          variant='default'
          title='Record attendance'
          fields={attendanceFields(today, choices)}
          action={recordAttendance}
          submit='Record'
        />
      </HrHeader>
      <StatRow>
        <Stat label='People' value={people.length} icon={<TbUsers />} tone='violet' />
        <Stat
          label='Requests to decide'
          value={waiting.length}
          icon={<TbCalendarOff />}
          tone={waiting.length ? 'amber' : 'green'}
        />
        <Stat
          label='Onboarding steps for you'
          value={steps}
          icon={<TbClipboardCheck />}
          tone={steps ? 'blue' : 'green'}
        />
        <Stat
          label='Reviews in progress'
          value={toWrite.length}
          icon={<TbStar />}
          tone={toWrite.some(review => review.due_on < today) ? 'red' : 'slate'}
        />
      </StatRow>
      {waiting.length ? (
        <Panel title='Time off to decide' flush>
          <Rows>
            {waiting.map(request => (
              <RequestToDecide
                key={request.id}
                request={request}
                person={session.person(request.personnel_id)}
                conflicts={overlapping(session, request, approved)}
                href={'/my-team/people/' + request.personnel_id}
              />
            ))}
          </Rows>
        </Panel>
      ) : null}
      <Panel title='Out in the next two weeks' flush>
        <OutGrid people={people} requests={leave} away={away} holidays={holidays} from={today} />
      </Panel>
      {mine
        .filter(journey => journey.steps.some(step => step.status === 'open'))
        .map(journey => (
          <Panel
            key={journey.id}
            title={`${journey.kind === 'onboarding' ? 'Welcome' : 'Wrap up with'} ${session.name(journey.personnel_id)}`}
            description='Your steps.'
          >
            <div className='mb-5 max-w-md'>
              <ProgressLine journey={journey} today={today} />
            </div>
            <StepList journey={journey} viewer='supervisor' today={today} personnelId={journey.personnel_id} />
          </Panel>
        ))}
      <div className='grid items-start gap-6 xl:grid-cols-2'>
        <Panel title='Reviews' flush>
          {toWrite.length ? (
            <ReviewRows reviews={toWrite} base='/my-team/reviews/' session={session} showPerson />
          ) : (
            <Empty title='None in progress'>Start one from a person’s page below.</Empty>
          )}
        </Panel>
        <Panel title='People' flush>
          <Rows>
            {people.map(person => {
              const total = points.get(person.id) || 0
              const { reached } = attendanceStep(total, session.settings)

              return (
                <Row
                  key={person.id}
                  end={
                    <>
                      {out.has(person.id) ? <Pill tone='blue'>Out today</Pill> : null}
                      {reached ? (
                        <Pill tone='red'>{reached.label}</Pill>
                      ) : total ? (
                        <Pill tone='amber'>{hours(total)} points</Pill>
                      ) : null}
                    </>
                  }
                >
                  <Who name={person.name} href={'/my-team/people/' + person.id} detail={person.job} />
                </Row>
              )
            })}
          </Rows>
        </Panel>
      </div>
    </div>
  )
}

export default MyTeamPage
