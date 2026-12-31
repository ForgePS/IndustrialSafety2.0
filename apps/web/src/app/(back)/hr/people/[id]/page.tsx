import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'

import {
  Empty,
  Facts,
  Face,
  HrHeader,
  HrTabs,
  Notice,
  Panel,
  Pill,
  Row,
  Rows,
  SubTabs,
  TableBox
} from '@/components/hr/HrBits'
import { HrFormButton } from '@/components/hr/HrForm'
import {
  attendanceFields,
  enterLeaveFields,
  offboardFields,
  onboardFields,
  payFields,
  profileFields,
  scheduleFields
} from '@/components/hr/hrFields'
import {
  BalanceCards,
  FileList,
  GoalPanel,
  LedgerTable,
  PointsMeter,
  ProgressLine,
  RequestList,
  reviewStartFields,
  ReviewRows,
  StartReviewButton
} from '@/components/hr/HrPieces'
import HrUpload from '@/components/hr/HrUpload'
import { disciplineAccess } from '@/lib/forgeDiscipline'
import {
  currentPay,
  hrPage,
  type HrSession,
  isCurrent,
  listAttendance,
  listChecklists,
  listEnrollments,
  listFiles,
  listGoals,
  listJourneys,
  listPay,
  listPlans,
  listReviews,
  listReviewTemplates,
  loadProfile,
  type Person,
  personBalances,
  personOptions
} from '@/lib/forgeHr'
import {
  addDays,
  ATTENDANCE_KINDS,
  attendanceLabel,
  attendancePoints,
  attendanceStep,
  COVERAGES,
  coverageLabel,
  employmentTypeLabel,
  FILE_CATEGORIES,
  hours,
  money,
  paperwork,
  payReasonLabel,
  payText,
  RESTRICTED_CATEGORIES,
  tenure,
  WEEKDAYS
} from '@/lib/forgeHrRules'
import { formatDate } from '@/lib/forgeSupplyRules'

import { startJourney } from '../../actions/onboarding'
import { addPay, endEnrollment, enroll, voidPay } from '../../actions/pay'
import { saveProfile, saveSchedule } from '../../actions/records'
import { adjustBalance, enterLeave, recordAttendance, removeAttendance } from '../../actions/timeOff'

export const metadata: Metadata = { title: 'HR File' }

/** Slice 49: one employee's HR file. Each tab shows only to people whose right reaches this person. */
const HrPersonPage = async ({
  params,
  searchParams
}: {
  params: Promise<{ id: string }>
  searchParams: Promise<{ tab?: string }>
}) => {
  const session = await hrPage('view', 'timeOff', 'performance', 'payView')
  const [{ id }, { tab = 'overview' }] = await Promise.all([params, searchParams])
  const person = session.person(id)

  if (!person || !(['view', 'timeOff', 'performance', 'payView'] as const).some(right => session.can(right, person)))
    notFound()

  const tabs = [
    ...(session.can('view', person) ? [{ key: 'overview', label: 'Overview' }] : []),
    ...(session.can('timeOff', person)
      ? [
          { key: 'time-off', label: 'Time off' },
          { key: 'attendance', label: 'Attendance' }
        ]
      : []),
    ...(session.can('performance', person) ? [{ key: 'reviews', label: 'Reviews & goals' }] : []),
    ...(session.can('view', person) ? [{ key: 'files', label: 'Files' }] : []),
    ...(session.can('payView', person) ? [{ key: 'pay', label: 'Pay & benefits' }] : [])
  ].map(item => ({ ...item, href: `/hr/people/${id}?tab=${item.key}` }))

  const active = tabs.find(item => item.key === tab)?.key || tabs[0]!.key
  const personnel = session.access.effective.some(item => item.permissionKey === 'personnel.view' && item.allowed)

  return (
    <div className='flex flex-col gap-6'>
      <HrTabs rights={session.rights} active='people' />
      <div className='flex flex-wrap items-center gap-5'>
        <Face name={person.name} large />
        <div className='min-w-0 flex-1'>
          <HrHeader
            back={{ href: '/hr/people', label: 'People' }}
            title={person.name}
            description={
              <span className='flex flex-wrap items-center gap-2'>
                {[person.job, person.department, person.location].filter(Boolean).join(' · ')}
                {person.employment_status === 'leave' ? (
                  <Pill tone='amber'>On leave</Pill>
                ) : person.employment_status === 'terminated' ? (
                  <Pill tone='slate'>Left {formatDate(person.termination_date)}</Pill>
                ) : null}
              </span>
            }
          >
            {personnel ? (
              <Button asChild variant='outline'>
                <Link href={'/personnel/' + person.id}>Personnel file</Link>
              </Button>
            ) : null}
          </HrHeader>
        </div>
      </div>
      <SubTabs label={person.name} tabs={tabs} active={active} />
      {active === 'overview' ? <Overview session={session} person={person} /> : null}
      {active === 'time-off' ? <TimeOff session={session} person={person} /> : null}
      {active === 'attendance' ? <Attendance session={session} person={person} /> : null}
      {active === 'reviews' ? <Reviews session={session} person={person} /> : null}
      {active === 'files' ? <Files session={session} person={person} /> : null}
      {active === 'pay' ? <PayTab session={session} person={person} /> : null}
    </div>
  )
}

type Props = { session: HrSession; person: Person }

const Overview = async ({ session, person }: Props) => {
  const { organizationId, today, settings } = session
  const manage = session.can('manage', person)

  const [profile, journeys, checklists] = await Promise.all([
    loadProfile(organizationId, person.id),
    listJourneys(organizationId, { personnelId: person.id }),
    manage ? listChecklists(organizationId) : []
  ])

  const forms = paperwork(profile, person.hire_date, today)
  const days = profile?.workdays || settings.workdays

  const lists = (kind: string) =>
    checklists
      .filter(list => list.kind === kind)
      .sort((a, b) => Number(b.is_default) - Number(a.is_default))
      .map(list => ({ key: list.id, label: list.name }))

  const busy = (kind: string) => journeys.some(journey => journey.kind === kind && journey.status === 'active')

  return (
    <div className='grid gap-6 xl:grid-cols-2'>
      <Panel title='Job'>
        <Facts
          items={[
            ['Employee number', person.employee_number],
            ['Employment type', employmentTypeLabel(person.employment_type)],
            [
              'Hired',
              person.hire_date
                ? `${formatDate(person.hire_date)} (${tenure(person.hire_date, today) || 'starting soon'})`
                : null
            ],
            ['Supervisor', session.name(person.supervisor_id)],
            ['Work email', person.work_email],
            ['Email', person.email],
            ['Phone', person.phone]
          ]}
        />
      </Panel>
      <Panel
        title='Work schedule'
        description='Used to count hours of time off and payroll hours.'
        action={
          manage ? (
            <HrFormButton
              label='Change'
              size='sm'
              title='Work schedule'
              fields={scheduleFields(profile, settings)}
              action={saveSchedule}
              base={{ personnel_id: person.id }}
            />
          ) : null
        }
      >
        <div className='flex gap-1.5'>
          {WEEKDAYS.map((day, index) => (
            <span
              key={day}
              className={
                'flex h-10 w-11 items-center justify-center rounded-md text-xs font-medium ' +
                (days.includes(index) ? 'bg-primary/15 text-primary' : 'bg-muted text-textSecondary')
              }
            >
              {day}
            </span>
          ))}
        </div>
        <p className='text-textSecondary mt-3 text-sm'>
          {hours(profile?.hours_per_day || settings.hours_per_day)} hours a day
          {profile?.workdays ? '' : ', the company schedule'}
        </p>
      </Panel>
      {manage ? (
        <Panel
          title='New hire forms'
          description='Dates only. Social Security, ID and bank numbers are never kept in Forge.'
          action={
            <HrFormButton
              label='Update dates'
              size='sm'
              title='New hire forms'
              fields={profileFields(profile)}
              action={saveProfile}
              base={{ personnel_id: person.id }}
            />
          }
          flush
        >
          <Rows>
            {forms.map(form => (
              <Row
                key={form.key}
                end={
                  form.done ? (
                    <Pill tone='green'>{formatDate(form.done)}</Pill>
                  ) : form.overdue ? (
                    <Pill tone='red'>Was due {formatDate(form.due)}</Pill>
                  ) : (
                    <Pill>Not recorded</Pill>
                  )
                }
              >
                {form.label}
              </Row>
            ))}
            {profile?.i9_reverify_on ? (
              <Row
                end={
                  <Pill tone={profile.i9_reverify_on <= today ? 'red' : 'amber'}>
                    By {formatDate(profile.i9_reverify_on)}
                  </Pill>
                }
              >
                I-9 recheck
              </Row>
            ) : null}
          </Rows>
        </Panel>
      ) : null}
      <Panel
        title='Onboarding and offboarding'
        flush
        action={
          manage && isCurrent(person) ? (
            <>
              {busy('onboarding') ? null : (
                <HrFormButton
                  label='Start onboarding'
                  size='sm'
                  title='Start onboarding'
                  fields={onboardFields(lists('onboarding'), undefined, person.hire_date)}
                  action={startJourney}
                  base={{ kind: 'onboarding', personnel_id: person.id }}
                  submit='Start'
                />
              )}
              {busy('offboarding') ? null : (
                <HrFormButton
                  label='Start offboarding'
                  size='sm'
                  title={`Start offboarding for ${person.name}`}
                  fields={offboardFields(today, lists('offboarding'))}
                  action={startJourney}
                  base={{ kind: 'offboarding', personnel_id: person.id }}
                  submit='Start'
                />
              )}
            </>
          ) : null
        }
      >
        {journeys.length ? (
          <Rows>
            {journeys.map(journey => (
              <Row
                key={journey.id}
                end={
                  journey.status === 'active' ? (
                    <div className='w-40'>
                      <ProgressLine journey={journey} today={today} />
                    </div>
                  ) : (
                    <Pill tone={journey.status === 'complete' ? 'green' : 'slate'}>
                      {journey.status === 'complete' ? 'Complete' : 'Canceled'}
                    </Pill>
                  )
                }
              >
                <Link href={'/hr/onboarding/' + journey.id} className='hover:text-primary font-medium hover:underline'>
                  {journey.name}
                </Link>
                <span className='text-textSecondary block text-xs'>
                  {journey.kind === 'onboarding' ? 'First day' : 'Last day'} {formatDate(journey.anchor_on)}
                </span>
              </Row>
            ))}
          </Rows>
        ) : (
          <Empty title='None on file' />
        )}
      </Panel>
    </div>
  )
}

const TimeOff = async ({ session, person }: Props) => {
  const { types, ledger, requests, balances } = await personBalances(session.organizationId, person.id, session.today)
  const self = person.id === session.me?.id

  return (
    <>
      <BalanceCards balances={balances} />
      <Panel
        title='Requests'
        flush
        action={
          self || !isCurrent(person) ? null : (
            <>
              <HrFormButton
                label='Adjust balance'
                size='sm'
                title='Adjust a balance'
                fields={[
                  {
                    name: 'leave_type_id',
                    label: 'Kind',
                    type: 'select',
                    required: true,
                    half: true,
                    options: types.filter(type => type.tracks_balance).map(type => ({ key: type.id, label: type.name }))
                  },
                  {
                    name: 'hours',
                    label: 'Hours',
                    type: 'number',
                    required: true,
                    half: true,
                    help: 'Use a minus sign to take hours away.'
                  },
                  { name: 'note', label: 'Reason', required: true }
                ]}
                action={adjustBalance}
                base={{ personnel_id: person.id }}
              />
              <HrFormButton
                label='Enter time off'
                size='sm'
                variant='default'
                title={`Time off for ${person.name}`}
                description='Approved as soon as you save it.'
                fields={enterLeaveFields(types, undefined, true)}
                action={enterLeave}
                base={{ personnel_id: person.id }}
              />
            </>
          )
        }
      >
        <RequestList requests={[...requests].reverse()} byHr={!self} mine={self} today={session.today} />
      </Panel>
      <Panel title='Balance history' flush>
        <LedgerTable entries={ledger} types={types} />
      </Panel>
    </>
  )
}

const Attendance = async ({ session, person }: Props) => {
  const rows = await listAttendance(session.organizationId, { personnelId: person.id })
  const { reached } = attendanceStep(attendancePoints(rows, session.today), session.settings)

  const { canManage } = await disciplineAccess({
    organizationId: session.organizationId,
    userId: session.userId,
    access: session.access,
    person: { ...person, organization_id: session.organizationId }
  })

  const self = person.id === session.me?.id

  return (
    <>
      <Panel
        title='Points'
        action={
          self || !isCurrent(person) ? null : (
            <HrFormButton
              label='Record attendance'
              size='sm'
              variant='default'
              title={`Attendance for ${person.name}`}
              fields={attendanceFields(session.today)}
              action={recordAttendance}
              base={{ personnel_id: person.id }}
              submit='Record'
            />
          )
        }
      >
        <PointsMeter rows={rows} session={session} />
        {reached && canManage && !self ? (
          <div className='mt-4 flex flex-wrap items-center gap-3'>
            <Button asChild size='sm'>
              <Link href={`/personnel/${person.id}/discipline/new?action=${reached.action}&category=attendance`}>
                Record the {reached.label.toLowerCase()}
              </Link>
            </Button>
            <span className='text-textSecondary text-sm'>
              Check for protected leave first. The decision is yours; points only say it is due.
            </span>
          </div>
        ) : null}
      </Panel>
      <Panel title='History' flush>
        {rows.length ? (
          <Rows>
            {rows.map(row => (
              <Row
                key={row.id}
                end={
                  <>
                    {row.removed_at ? (
                      <Pill>Removed</Pill>
                    ) : Number(row.points) ? (
                      <Pill tone={row.counts_until > session.today ? 'amber' : 'slate'}>
                        {hours(row.points)}{' '}
                        {row.counts_until > session.today
                          ? `until ${formatDate(row.counts_until)}`
                          : 'no longer counts'}
                      </Pill>
                    ) : (
                      <Pill tone='green'>{row.protected_leave ? 'Protected' : 'Excused'}</Pill>
                    )}
                    {row.removed_at || self ? null : (
                      <HrFormButton
                        label='Remove'
                        size='sm'
                        variant='ghost'
                        title='Remove this entry'
                        description='It stays in the history, marked removed.'
                        fields={[{ name: 'note', label: 'Reason', required: true }]}
                        action={removeAttendance}
                        base={{ id: row.id }}
                        submit='Remove'
                      />
                    )}
                  </>
                }
              >
                <p className={'font-medium ' + (row.removed_at ? 'line-through' : '')}>
                  {attendanceLabel(row.kind)}
                  {row.minutes ? ` (${row.minutes} min)` : ''}
                </p>
                <p className='text-textSecondary'>
                  {formatDate(row.event_on)}
                  {row.note ? `: ${row.note}` : ''}
                  {row.removed_reason ? ` · Removed: ${row.removed_reason}` : ''}
                </p>
              </Row>
            ))}
          </Rows>
        ) : (
          <Empty title='Nothing recorded'>
            {ATTENDANCE_KINDS.map(kind => kind.label.toLowerCase()).join(', ')} entries show here.
          </Empty>
        )}
      </Panel>
    </>
  )
}

const Reviews = async ({ session, person }: Props) => {
  const [reviews, goals, templates] = await Promise.all([
    listReviews(session.organizationId, person.id),
    listGoals(session.organizationId, person.id),
    listReviewTemplates(session.organizationId)
  ])

  const reviewers = personOptions(session.people.filter(item => isCurrent(item) && item.id !== person.id))

  return (
    <>
      <Panel
        title='Reviews'
        flush
        action={
          person.id !== session.me?.id && isCurrent(person) ? (
            <StartReviewButton
              personnelId={person.id}
              fields={reviewStartFields(templates, session.today, reviewers, person.supervisor_id)}
            />
          ) : null
        }
      >
        <ReviewRows reviews={reviews} base='/hr/reviews/' session={session} />
      </Panel>
      <GoalPanel goals={goals} personnelId={person.id} today={session.today} />
    </>
  )
}

const Files = async ({ session, person }: Props) => {
  const files = await listFiles(session.organizationId, { personnelId: person.id })
  const manage = session.can('manage', person)
  const general = files.filter(file => !RESTRICTED_CATEGORIES.includes(file.category))

  return (
    <>
      <Panel
        title='Employee file'
        flush
        action={
          manage ? (
            <HrUpload
              owner={{ personnel_id: person.id }}
              categories={FILE_CATEGORIES.filter(item => item.key !== 'case' && item.key !== 'resume')}
              canShare
              size='sm'
            />
          ) : null
        }
      >
        <FileList files={general} today={session.today} canArchive={manage} />
      </Panel>
      {manage ? (
        <Panel
          title='Kept separately'
          description='I-9, tax and medical files. Only people who manage HR records see these.'
          flush
        >
          <FileList
            files={files.filter(file => RESTRICTED_CATEGORIES.includes(file.category))}
            today={session.today}
            canArchive
          />
        </Panel>
      ) : null}
    </>
  )
}

const PayTab = async ({ session, person }: Props) => {
  const [pay, plans, enrollments] = await Promise.all([
    listPay(session.organizationId, person.id),
    listPlans(session.organizationId),
    listEnrollments(session.organizationId, person.id)
  ])

  const self = person.id === session.me?.id
  const manage = session.can('payManage', person) && !self
  const now = currentPay(pay, person.id, session.today)
  const next = [...pay].reverse().find(row => !row.voided_at && row.effective_on > session.today)
  const planOf = (id: string) => plans.find(plan => plan.id === id)

  const open = plans.filter(
    plan => !plan.archived_at && !enrollments.some(item => item.plan_id === plan.id && !item.end_on)
  )

  return (
    <>
      {self ? <Notice tone='blue'>This is your own pay. Someone else with pay access has to change it.</Notice> : null}
      <Panel
        title='Pay'
        flush
        action={
          manage && isCurrent(person) ? (
            <HrFormButton
              label={now ? 'Change pay' : 'Add pay'}
              size='sm'
              variant='default'
              title={now ? 'Change pay' : 'Add pay'}
              fields={payFields(session.today, undefined, now)}
              action={addPay}
              base={{ personnel_id: person.id }}
            />
          ) : null
        }
      >
        <div className='flex flex-wrap gap-8 px-5 py-4'>
          <p>
            <span className='text-textSecondary block text-xs'>Now</span>
            <span className='text-2xl font-bold'>{payText(now?.pay_type, now?.rate)}</span>
          </p>
          {next ? (
            <p>
              <span className='text-textSecondary block text-xs'>From {formatDate(next.effective_on)}</span>
              <span className='text-2xl font-bold'>{payText(next.pay_type, next.rate)}</span>
            </p>
          ) : null}
        </div>
        {pay.length ? (
          <TableBox>
            <thead>
              <tr>
                <th>From</th>
                <th>Pay</th>
                <th>Change</th>
                <th>Reason</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {pay.map(row => {
                const before = pay.find(item => !item.voided_at && item.effective_on < row.effective_on)

                const change =
                  before && before.pay_type === row.pay_type
                    ? ((Number(row.rate) - Number(before.rate)) / Number(before.rate)) * 100
                    : null

                return (
                  <tr key={row.id} className={row.voided_at ? 'text-textSecondary line-through' : ''}>
                    <td className='whitespace-nowrap'>{formatDate(row.effective_on)}</td>
                    <td className='whitespace-nowrap font-medium'>{payText(row.pay_type, row.rate)}</td>
                    <td>{change === null || row.voided_at ? '' : `${change >= 0 ? '+' : ''}${change.toFixed(1)}%`}</td>
                    <td>
                      {payReasonLabel(row.reason)}
                      {row.note ? `: ${row.note}` : ''}
                      {row.void_reason ? ` (voided: ${row.void_reason})` : ''}
                    </td>
                    <td className='text-right'>
                      {manage && !row.voided_at ? (
                        <HrFormButton
                          label='Void'
                          size='sm'
                          variant='ghost'
                          title='Void this pay entry'
                          description='It stays in the history, crossed out, and the entry before it applies again.'
                          fields={[{ name: 'note', label: 'Reason', required: true }]}
                          action={voidPay}
                          base={{ id: row.id }}
                          submit='Void entry'
                          danger
                        />
                      ) : null}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </TableBox>
        ) : null}
      </Panel>
      <Panel
        title='Benefits'
        flush
        action={
          manage && open.length && isCurrent(person) ? (
            <HrFormButton
              label='Enroll'
              size='sm'
              title='Enroll in a benefit'
              description='Costs are per paycheck. Leave them blank to use the plan’s.'
              fields={[
                {
                  name: 'plan_id',
                  label: 'Plan',
                  type: 'select',
                  required: true,
                  options: open.map(plan => ({
                    key: plan.id,
                    label:
                      plan.name +
                      (plan.waiting_days &&
                      person.hire_date &&
                      addDays(person.hire_date, plan.waiting_days) > session.today
                        ? ` (from ${formatDate(addDays(person.hire_date, plan.waiting_days))})`
                        : '')
                  }))
                },
                {
                  name: 'coverage',
                  label: 'Coverage',
                  type: 'select',
                  required: true,
                  half: true,
                  options: [...COVERAGES]
                },
                {
                  name: 'start_on',
                  label: 'Starts on',
                  type: 'date',
                  required: true,
                  half: true,
                  value: session.today
                },
                { name: 'employee_cost', label: 'Employee pays', type: 'number', step: '0.01', half: true },
                { name: 'employer_cost', label: 'Company pays', type: 'number', step: '0.01', half: true }
              ]}
              action={enroll}
              base={{ personnel_id: person.id }}
              submit='Enroll'
            />
          ) : null
        }
      >
        {enrollments.length ? (
          <Rows>
            {enrollments.map(item => (
              <Row
                key={item.id}
                end={
                  <>
                    <span className='text-textSecondary text-right text-xs'>
                      Employee {money(item.employee_cost)}
                      <br />
                      Company {money(item.employer_cost)}
                    </span>
                    {item.end_on ? (
                      <Pill>Ended {formatDate(item.end_on)}</Pill>
                    ) : (
                      <Pill tone={item.coverage === 'waived' ? 'slate' : 'green'}>
                        {item.coverage === 'waived' ? 'Waived' : 'Enrolled'}
                      </Pill>
                    )}
                    {manage && !item.end_on ? (
                      <HrFormButton
                        label='End'
                        size='sm'
                        variant='ghost'
                        title='End this enrollment'
                        fields={[
                          { name: 'end_on', label: 'Last day', type: 'date', required: true, value: session.today }
                        ]}
                        action={endEnrollment}
                        base={{ id: item.id }}
                        submit='End enrollment'
                      />
                    ) : null}
                  </>
                }
              >
                <p className='font-medium'>{planOf(item.plan_id)?.name}</p>
                <p className='text-textSecondary'>
                  {coverageLabel(item.coverage)}, from {formatDate(item.start_on)}
                </p>
              </Row>
            ))}
          </Rows>
        ) : (
          <Empty title='Not enrolled in anything' />
        )}
      </Panel>
    </>
  )
}

export default HrPersonPage
