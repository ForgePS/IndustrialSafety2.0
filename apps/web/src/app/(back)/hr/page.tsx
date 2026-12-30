import type { Metadata } from 'next'
import Link from 'next/link'
import { TbBriefcase, TbCalendarOff, TbClipboardCheck, TbUsers } from 'react-icons/tb'

import { Empty, HrHeader, HrTabs, Panel, Pill, Row, Rows, Stat, StatRow, Who } from '@/components/hr/HrBits'
import { HrFormButton } from '@/components/hr/HrForm'
import { offboardFields, onboardFields } from '@/components/hr/hrFields'
import { OutGrid, overlapping, ProgressLine, RequestToDecide } from '@/components/hr/HrPieces'
import {
  canHire,
  hrPage,
  isCurrent,
  listAbsences,
  listAttendance,
  listCases,
  listChecklists,
  listFiles,
  listHolidays,
  listJobs,
  listJourneys,
  listLeave,
  listProfiles,
  listReviews,
  personOptions,
  pointsByPerson
} from '@/lib/forgeHr'
import {
  addDays,
  attendanceStep,
  daysBetween,
  fileCategoryLabel,
  hours,
  journeyProgress,
  paperwork,
  RESTRICTED_CATEGORIES
} from '@/lib/forgeHrRules'
import { formatDate } from '@/lib/forgeSupplyRules'

import { startJourney } from './actions/onboarding'

export const metadata: Metadata = { title: 'Human Resources' }

/** Slice 49: what needs doing today in HR, who is out, and who is joining or leaving. */
const HrHomePage = async () => {
  const session = await hrPage('view')
  const { organizationId, today, rights } = session
  const people = session.reachable('view')
  const ids = new Set(people.map(person => person.id))
  const soon = addDays(today, 30)

  const [journeys, checklists, leave, absences, holidays, jobs, reviews, files, profiles, attendance, cases] =
    await Promise.all([
      listJourneys(organizationId, { status: 'active' }),
      rights.manage ? listChecklists(organizationId) : [],
      listLeave(organizationId, { status: ['pending', 'approved'], from: today }),
      listAbsences(organizationId),
      listHolidays(organizationId, today, addDays(today, 60)),
      rights.hiring ? listJobs(organizationId) : [],
      rights.performance ? listReviews(organizationId) : [],
      listFiles(organizationId, { expiringBy: soon }),
      rights.manage ? listProfiles(organizationId) : [],
      rights.timeOff ? listAttendance(organizationId, { countingOn: today }) : [],
      listCases(session)
    ])

  const active = journeys.filter(journey => ids.has(journey.personnel_id))
  const away = absences.filter(item => item.status === 'open' && ids.has(item.personnel_id))
  const approved = leave.filter(request => request.status === 'approved')

  const waiting = leave.filter(
    request =>
      request.status === 'pending' &&
      session.can('timeOff', session.person(request.personnel_id)) &&
      request.personnel_id !== session.me?.id
  )

  const outToday = new Set([
    ...approved
      .filter(request => request.start_on <= today && request.end_on >= today && ids.has(request.personnel_id))
      .map(request => request.personnel_id),
    ...away.filter(item => item.start_on <= today && item.schedule === 'continuous').map(item => item.personnel_id)
  ])

  const open = jobs.filter(job => job.status === 'open' && canHire(session, job))

  const lateReviews = reviews.filter(
    review =>
      ['self', 'manager', 'shared'].includes(review.status) &&
      review.due_on < today &&
      session.can('performance', session.person(review.personnel_id))
  )

  const expiring = files.filter(file => {
    const person = session.person(file.personnel_id)

    return (
      person &&
      isCurrent(person) &&
      ids.has(person.id) &&
      (session.can('manage', person) || !RESTRICTED_CATEGORIES.includes(file.category))
    )
  })

  const profileOf = new Map(profiles.map(profile => [profile.personnel_id, profile]))

  // New hire forms matter for people who started since HR began tracking them: the last 90 days, or a profile on file.
  const missing = people
    .filter(person => session.can('manage', person) && person.hire_date && daysBetween(person.hire_date, today) <= 90)
    .map(person => ({
      person,
      late: paperwork(profileOf.get(person.id) || null, person.hire_date, today).filter(item => item.overdue)
    }))
    .filter(row => row.late.length)

  const recheck = profiles.filter(
    profile =>
      profile.i9_reverify_on &&
      profile.i9_reverify_on <= addDays(today, 90) &&
      ids.has(profile.personnel_id) &&
      isCurrent(session.person(profile.personnel_id)!)
  )

  const steps = [...pointsByPerson(attendance, today)]
    .map(([id, points]) => ({
      person: session.person(id),
      points,
      step: attendanceStep(points, session.settings).reached
    }))
    .filter(row => row.step && row.person && session.can('timeOff', row.person))

  const overdue = active.reduce((sum, journey) => sum + journeyProgress(journey.steps, today).overdue, 0)
  const choices = personOptions(people.filter(person => session.can('manage', person)))

  const kind = (name: string) =>
    checklists
      .filter(list => list.kind === name)
      .sort((a, b) => Number(b.is_default) - Number(a.is_default))
      .map(list => ({ key: list.id, label: list.name }))

  const todo = [
    ...missing.map(({ person, late }) => ({
      key: 'form' + person.id,
      person,
      href: `/hr/people/${person.id}`,
      text: `${late.map(item => item.label).join(', ')} overdue`,
      tone: 'red' as const,
      tag: 'New hire forms'
    })),
    ...recheck.map(profile => ({
      key: 'i9' + profile.personnel_id,
      person: session.person(profile.personnel_id)!,
      href: `/hr/people/${profile.personnel_id}`,
      text: `Recheck by ${formatDate(profile.i9_reverify_on)}`,
      tone: 'red' as const,
      tag: 'I-9'
    })),
    ...steps.map(row => ({
      key: 'pts' + row.person!.id,
      person: row.person!,
      href: `/hr/people/${row.person!.id}?tab=attendance`,
      text: `${hours(row.points)} points`,
      tone: 'amber' as const,
      tag: row.step!.label
    })),
    ...expiring.map(file => ({
      key: file.id,
      person: session.person(file.personnel_id)!,
      href: `/hr/people/${file.personnel_id}?tab=files`,
      text: `${file.name} ${file.expires_on! < today ? 'expired' : 'expires'} ${formatDate(file.expires_on)}`,
      tone: file.expires_on! < today ? ('red' as const) : ('amber' as const),
      tag: fileCategoryLabel(file.category)
    })),
    ...lateReviews.map(review => ({
      key: review.id,
      person: session.person(review.personnel_id)!,
      href: `/hr/reviews/${review.id}`,
      text: `${review.name} was due ${formatDate(review.due_on)}`,
      tone: 'amber' as const,
      tag: 'Review'
    })),
    ...away
      .filter(item => item.expected_return_on && item.expected_return_on <= addDays(today, 7))
      .map(item => ({
        key: item.id,
        person: session.person(item.personnel_id)!,
        href: '/hr/time-off/leaves',
        text: `Expected back ${formatDate(item.expected_return_on)}`,
        tone: 'blue' as const,
        tag: 'Leave'
      }))
  ]

  return (
    <div className='flex flex-col gap-6'>
      <HrHeader
        eyebrow={session.organizationName}
        title='Human Resources'
        description='What needs you today, who is out, and who is joining or leaving.'
      >
        {rights.manage && checklists.length ? (
          <>
            <HrFormButton
              label='Start offboarding'
              title='Start offboarding'
              fields={offboardFields(today, kind('offboarding'), choices)}
              action={startJourney}
              base={{ kind: 'offboarding' }}
              submit='Start'
            />
            <HrFormButton
              label='Start onboarding'
              variant='default'
              title='Start onboarding'
              description='For someone already in Personnel. People hired through Hiring start on their own.'
              fields={onboardFields(kind('onboarding'), choices)}
              action={startJourney}
              base={{ kind: 'onboarding' }}
              submit='Start'
            />
          </>
        ) : null}
      </HrHeader>
      <HrTabs rights={rights} active='home' />

      <StatRow>
        <Stat
          label='Employees'
          value={people.length}
          detail={`${people.filter(person => person.hire_date && daysBetween(person.hire_date, today) <= 90).length} started in the last 90 days`}
          icon={<TbUsers />}
          tone='violet'
          href='/hr/people'
        />
        <Stat
          label='Out today'
          value={outToday.size}
          detail={
            waiting.length
              ? `${waiting.length} ${waiting.length === 1 ? 'request' : 'requests'} to decide`
              : 'No requests waiting'
          }
          icon={<TbCalendarOff />}
          tone={waiting.length ? 'amber' : 'blue'}
          href={rights.timeOff ? '/hr/time-off' : undefined}
        />
        <Stat
          label='Onboarding and offboarding'
          value={active.length}
          detail={overdue ? `${overdue} ${overdue === 1 ? 'step' : 'steps'} overdue` : 'All steps on time'}
          icon={<TbClipboardCheck />}
          tone={overdue ? 'amber' : 'green'}
          href='/hr/onboarding'
        />
        {rights.hiring ? (
          <Stat
            label='Open jobs'
            value={open.length}
            detail={`${open.reduce((sum, job) => sum + job.openings, 0)} to hire`}
            icon={<TbBriefcase />}
            tone='blue'
            href='/hr/hiring'
          />
        ) : null}
      </StatRow>

      <div className='grid gap-6 xl:grid-cols-2'>
        <Panel title='Needs attention' flush>
          {todo.length || cases.some(item => item.status === 'open') ? (
            <Rows>
              {cases.some(item => item.status === 'open') ? (
                <Row end={<Pill tone='red'>Cases</Pill>}>
                  <Link href='/hr/cases' className='hover:text-primary font-medium hover:underline'>
                    {cases.filter(item => item.status === 'open').length} new HR{' '}
                    {cases.filter(item => item.status === 'open').length === 1 ? 'case' : 'cases'} to read
                  </Link>
                </Row>
              ) : null}
              {todo.slice(0, 12).map(item => (
                <Row key={item.key} end={<Pill tone={item.tone}>{item.tag}</Pill>}>
                  <Who name={item.person.name} href={item.href} detail={item.text} />
                </Row>
              ))}
              {todo.length > 12 ? (
                <Row>{todo.length - 12} more. Open People and filter by “Needs attention”.</Row>
              ) : null}
            </Rows>
          ) : (
            <Empty title='All caught up'>
              Overdue forms, expiring licenses, late reviews and attendance steps show here.
            </Empty>
          )}
        </Panel>

        <Panel title='Time off to decide' flush>
          {waiting.length ? (
            <Rows>
              {waiting.slice(0, 8).map(request => (
                <RequestToDecide
                  key={request.id}
                  request={request}
                  person={session.person(request.personnel_id)}
                  conflicts={overlapping(session, request, approved)}
                  href={`/hr/people/${request.personnel_id}?tab=time-off`}
                />
              ))}
            </Rows>
          ) : (
            <Empty title='Nothing waiting'>
              {rights.timeOff
                ? 'New requests go to the supervisor first, and show here too.'
                : 'Supervisors and time off managers decide requests.'}
            </Empty>
          )}
        </Panel>
      </div>

      <Panel title='Out in the next two weeks' flush>
        <OutGrid
          people={people}
          requests={leave}
          away={away.filter(item => item.schedule === 'continuous')}
          holidays={holidays}
          from={today}
        />
      </Panel>

      <div className='grid gap-6 xl:grid-cols-2'>
        <Panel title='Joining and leaving' flush>
          {active.length ? (
            <Rows>
              {active.slice(0, 8).map(journey => (
                <Row
                  key={journey.id}
                  end={
                    <div className='w-44'>
                      <ProgressLine journey={journey} today={today} />
                    </div>
                  }
                >
                  <Who
                    name={session.name(journey.personnel_id)}
                    href={'/hr/onboarding/' + journey.id}
                    detail={
                      journey.kind === 'onboarding'
                        ? `${journey.anchor_on > today ? 'Starts' : 'Started'} ${formatDate(journey.anchor_on)}`
                        : `Last day ${formatDate(journey.anchor_on)}`
                    }
                  />
                </Row>
              ))}
            </Rows>
          ) : (
            <Empty title='No one is joining or leaving' />
          )}
        </Panel>
        <Panel title='Coming up' flush>
          {holidays.length || people.some(person => anniversary(person.hire_date, today)) ? (
            <Rows>
              {holidays.slice(0, 4).map(holiday => (
                <Row key={holiday.id} end={<Pill tone='green'>Holiday</Pill>}>
                  <span className='font-medium'>{holiday.name}</span>
                  <span className='text-textSecondary block text-xs'>{formatDate(holiday.holiday_on)}</span>
                </Row>
              ))}
              {people
                .map(person => ({ person, next: anniversary(person.hire_date, today) }))
                .filter(row => row.next)
                .sort((a, b) => a.next!.day.localeCompare(b.next!.day))
                .slice(0, 6)
                .map(({ person, next }) => (
                  <Row
                    key={person.id}
                    end={
                      <Pill tone='violet'>
                        {next!.years} {next!.years === 1 ? 'year' : 'years'}
                      </Pill>
                    }
                  >
                    <Who
                      name={person.name}
                      href={'/hr/people/' + person.id}
                      detail={`Work anniversary ${formatDate(next!.day)}`}
                    />
                  </Row>
                ))}
            </Rows>
          ) : (
            <Empty title='Nothing in the next 30 days' />
          )}
        </Panel>
      </div>
    </div>
  )
}

/** The next work anniversary when it falls within 30 days. */
const anniversary = (hired: string | null, today: string) => {
  if (!hired) return null
  const year = Number(today.slice(0, 4))

  for (const candidate of [year, year + 1]) {
    const day = `${candidate}-${hired.slice(5) === '02-29' ? '02-28' : hired.slice(5)}`
    const years = candidate - Number(hired.slice(0, 4))

    if (years > 0 && day >= today && day <= addDays(today, 30)) return { day, years }
  }

  return null
}

export default HrHomePage
