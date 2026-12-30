import type { ReactNode } from 'react'

import Link from 'next/link'
import { TbCheck, TbCircle, TbFileText, TbMinus, TbPlus } from 'react-icons/tb'

import { archiveFile } from '@/app/(back)/hr/actions/records'
import { cancelReview, saveGoal, signReview, skipSelfReview, startReview } from '@/app/(back)/hr/actions/reviews'
import { finishStep, reopenStep, skipStep } from '@/app/(back)/hr/actions/onboarding'
import { approveLeave, cancelLeave, denyLeave } from '@/app/(back)/hr/actions/timeOff'
import { appPath } from '@/lib/appPath'
import type {
  Balance,
  Goal,
  Holiday,
  HrFile,
  HrSession,
  Journey,
  JourneyStep,
  LeaveRequest,
  Person,
  Review,
  ReviewTemplate
} from '@/lib/forgeHr'
import {
  addDays,
  attendancePoints,
  type AttendanceRow,
  attendanceStep,
  daysBetween,
  daySpan,
  FILE_CATEGORIES,
  fileCategoryLabel,
  hours,
  journeyProgress,
  ownerLabel,
  RATINGS,
  ratingLabel,
  type ReviewQuestion,
  reviewStatusLabel,
  stepPhase,
  weekday,
  WEEKDAYS
} from '@/lib/forgeHrRules'
import { formatDate } from '@/lib/forgeSupplyRules'

import { Empty, Meter, Panel, Pill, Row, Rows, TableBox, type Tone, toneClass, Who } from './HrBits'
import { type Field, HrActionButton, HrFormButton } from './HrForm'
import HrUpload from './HrUpload'
import ReviewForm from './ReviewForm'

/** Slice 49: pieces used on several of the HR, My Team and My HR pages. */

export const REQUEST_TONES: Record<string, Tone> = {
  pending: 'amber',
  approved: 'green',
  denied: 'red',
  canceled: 'slate'
}
export const REQUEST_LABELS: Record<string, string> = {
  pending: 'Waiting',
  approved: 'Approved',
  denied: 'Not approved',
  canceled: 'Canceled'
}

const requestText = (request: LeaveRequest) =>
  `${daySpan(request.start_on, request.end_on)} · ${hours(request.total_hours)} h ${request.type?.name || ''}`

/** A waiting request with approve and deny, for HR and supervisors. */
export const RequestToDecide = ({
  request,
  person,
  conflicts,
  href
}: {
  request: LeaveRequest
  person: Person | null
  conflicts: string[]
  href?: string
}) => (
  <Row
    end={
      <>
        <HrActionButton label='Approve' action={approveLeave} values={{ id: request.id }} variant='tonal' size='sm' />
        <HrFormButton
          label='Deny'
          size='sm'
          variant='ghostDestructive'
          title='Deny this request'
          description='The employee sees what you write here.'
          fields={[{ name: 'note', label: 'Why', type: 'textarea', required: true }]}
          action={denyLeave}
          base={{ id: request.id }}
          submit='Deny request'
          danger
        />
      </>
    }
  >
    <Who name={person?.name || 'Someone'} href={href} detail={requestText(request)} />
    {request.note ? <p className='text-textSecondary mt-1 pl-12'>“{request.note}”</p> : null}
    {conflicts.length ? (
      <p className='mt-1 pl-12 text-xs text-amber-800 dark:text-amber-200'>Also out then: {conflicts.join(', ')}</p>
    ) : null}
  </Row>
)

/** Who in the same department is already approved for overlapping days. */
export const overlapping = (session: HrSession, request: LeaveRequest, approved: LeaveRequest[]) => {
  const person = session.person(request.personnel_id)

  return [
    ...new Set(
      approved
        .filter(
          other =>
            other.personnel_id !== request.personnel_id &&
            other.start_on <= request.end_on &&
            other.end_on >= request.start_on
        )
        .filter(
          other => person?.department_id && session.person(other.personnel_id)?.department_id === person.department_id
        )
        .map(other => session.name(other.personnel_id))
    )
  ]
}

export const RequestList = ({
  requests,
  mine = false,
  byHr = false,
  today,
  names
}: {
  requests: LeaveRequest[]
  mine?: boolean
  byHr?: boolean
  today: string
  names?: (id: string) => string
}) =>
  requests.length ? (
    <Rows>
      {requests.map(request => {
        const canCancel =
          request.status === 'pending' || (request.status === 'approved' && (byHr || request.start_on > today))

        return (
          <Row
            key={request.id}
            end={
              <>
                <Pill tone={REQUEST_TONES[request.status]}>{REQUEST_LABELS[request.status]}</Pill>
                {canCancel && (mine || byHr) ? (
                  <HrActionButton
                    label='Cancel'
                    size='sm'
                    variant='ghost'
                    action={cancelLeave}
                    values={{ id: request.id }}
                    ask='Cancel this time off?'
                  />
                ) : null}
              </>
            }
          >
            <p className='font-medium'>{names ? names(request.personnel_id) : requestText(request)}</p>
            <p className='text-textSecondary'>
              {names ? requestText(request) : request.note}
              {request.decision_note
                ? ` ${request.status === 'denied' ? 'Reason' : 'Note'}: ${request.decision_note}`
                : ''}
            </p>
          </Row>
        )
      })}
    </Rows>
  ) : (
    <Empty title='No time off yet' />
  )

export const BalanceCards = ({ balances }: { balances: Balance[] }) =>
  balances.length ? (
    <div className='grid gap-4 sm:grid-cols-2 xl:grid-cols-3'>
      {balances.map(({ type, available, booked, used, waiting, nextYear }) => {
        const total = available + booked + used + waiting

        return (
          <div key={type.id} className='bg-card rounded-lg p-5 shadow' data-balance={type.name}>
            <div className='flex items-center justify-between gap-2'>
              <span className='font-semibold'>{type.name}</span>
              <Pill tone={type.color}>{type.is_paid ? 'Paid' : 'Unpaid'}</Pill>
            </div>
            <p className='mt-3'>
              <span className={'text-3xl font-bold tabular-nums ' + (available < 0 ? 'text-destructive' : '')}>
                {hours(available)}
              </span>
              <span className='text-textSecondary text-sm'> hours left this year</span>
            </p>
            <div className='mt-3'>
              <Meter percent={total > 0 ? (available / total) * 100 : 0} label={`${type.name} left`} />
            </div>
            <p className='text-textSecondary mt-2 text-xs'>
              {hours(used)} used · {hours(booked)} booked{waiting ? ` · ${hours(waiting)} waiting` : ''}
            </p>
            {nextYear ? (
              <p className='text-textSecondary text-xs'>Plus {hours(nextYear)} hours asked for next year</p>
            ) : null}
          </div>
        )
      })}
    </div>
  ) : null

type Bar = { from: string; days: number; label: string; color: string; waiting: boolean }

/** One person's row as cells: a bar for each stretch out, and a single empty cell for every other day. */
const bars = (span: string[], off: LeaveRequest[], gone: { start_on: string; returned_on: string | null }[]) => {
  const cells: (Bar & { key: string })[] = []

  for (const day of span) {
    const request = off.find(item => item.start_on <= day && item.end_on >= day)
    const leave = !request && gone.some(item => item.start_on <= day && (!item.returned_on || item.returned_on > day))
    const key = request ? request.id : leave ? 'leave' : ''
    const last = cells[cells.length - 1]

    if (key && last?.key === key) last.days += 1
    else {
      const waiting = request?.status === 'pending'

      cells.push({
        key,
        from: day,
        days: 1,
        waiting,
        color: request?.type?.color || 'slate',
        label: request ? `${request.type?.name || 'Out'}${waiting ? ' (waiting)' : ''}` : leave ? 'On leave' : ''
      })
    }
  }

  return cells as Bar[]
}

/** Two weeks across, people down: who is out and when. */
export const OutGrid = ({
  people,
  requests,
  away,
  holidays,
  from,
  days = 14
}: {
  people: Person[]
  requests: LeaveRequest[]

  /** Leaves of absence, without saying why. */
  away: { personnel_id: string; start_on: string; expected_return_on: string | null; returned_on: string | null }[]
  holidays: Holiday[]
  from: string
  days?: number
}) => {
  const span = Array.from({ length: days }, (_, index) => addDays(from, index))
  const last = span[span.length - 1]!

  const rows = people
    .map(person => ({
      person,
      off: requests.filter(
        request => request.personnel_id === person.id && request.start_on <= last && request.end_on >= from
      ),
      gone: away.filter(
        item =>
          item.personnel_id === person.id && item.start_on <= last && (!item.returned_on || item.returned_on > from)
      )
    }))
    .filter(row => row.off.length || row.gone.length)

  if (!rows.length) return <Empty title='Everyone is in'>No time off in the next {days} days.</Empty>

  return (
    <div className='relative overflow-x-auto' data-out-grid>
      <table
        className={'w-full table-fixed border-collapse text-sm ' + (days > 14 ? 'min-w-[1080px]' : 'min-w-[760px]')}
      >
        <thead>
          <tr>
            <th className='w-52 px-5 py-2 text-left font-semibold'>Out</th>
            {span.map(day => {
              const holiday = holidays.find(item => item.holiday_on === day && !item.location_id)

              return (
                <th
                  key={day}
                  title={holiday?.name}
                  className={
                    'px-0.5 py-2 text-center text-xs font-medium ' +
                    (day === from
                      ? 'text-primary'
                      : weekday(day) % 6 === 0 || holiday
                        ? 'text-textSecondary/60'
                        : 'text-textSecondary')
                  }
                >
                  {WEEKDAYS[weekday(day)]}
                  <span className='block text-sm font-semibold'>{Number(day.slice(8))}</span>
                  {holiday ? <span className='sr-only'>{holiday.name}</span> : null}
                </th>
              )
            })}
          </tr>
        </thead>
        <tbody>
          {rows.map(({ person, off, gone }) => (
            <tr key={person.id} className='border-t'>
              <td className='px-5 py-2'>
                <Who name={person.name} detail={person.job} />
              </td>
              {bars(span, off, gone).map(bar => (
                <td
                  key={bar.from}
                  colSpan={bar.days}
                  className={'px-0.5 py-2 ' + (!bar.label && weekday(bar.from) % 6 === 0 ? 'bg-muted/50' : '')}
                >
                  {bar.label ? (
                    <span
                      title={`${person.name}: ${bar.label}`}
                      className={
                        'flex h-8 items-center overflow-hidden whitespace-nowrap rounded-md px-1.5 text-xs font-medium ' +
                        (bar.waiting
                          ? 'border-2 border-dashed border-amber-500 text-amber-800 dark:text-amber-200'
                          : toneClass(bar.color))
                      }
                    >
                      <span className={bar.days > 1 ? 'truncate' : 'sr-only'}>{bar.label}</span>
                    </span>
                  ) : null}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Onboarding
// ---------------------------------------------------------------------------

export const ProgressLine = ({ journey, today }: { journey: Journey; today: string }) => {
  const progress = journeyProgress(journey.steps, today)

  return (
    <div className='w-full min-w-40'>
      <Meter percent={progress.percent} tone={progress.overdue ? 'amber' : 'violet'} label='Steps finished' />
      <p className='text-textSecondary mt-1 text-xs'>
        {progress.done} of {progress.total} done
        {progress.overdue ? (
          <span className='font-medium text-amber-800 dark:text-amber-200'> · {progress.overdue} overdue</span>
        ) : null}
      </p>
    </div>
  )
}

/** A journey's steps by phase. Each viewer gets buttons only for the steps that are theirs. */
export const StepList = ({
  journey,
  viewer,
  today,
  personnelId
}: {
  journey: Pick<Journey, 'kind' | 'anchor_on' | 'status'> & { steps: JourneyStep[] }
  viewer: 'hr' | 'supervisor' | 'employee'
  today: string
  personnelId: string
}) => {
  const phases = [...new Set(journey.steps.map(step => stepPhase(step.due_on, journey.anchor_on, journey.kind)))]

  const where = (step: JourneyStep) => {
    if (step.step_kind === 'document')
      return viewer === 'employee' ? { href: '/documents/acknowledgments', label: 'Read and sign' } : null
    if (step.step_kind === 'training')
      return viewer === 'employee' ? { href: '/my-training', label: 'Open My Training' } : null
    if (step.step_kind === 'equipment') return { href: '/personnel/' + personnelId, label: 'Personnel file' }

    return null
  }

  return (
    <div className='flex flex-col gap-6' data-steps>
      {phases.map(phase => (
        <section key={phase}>
          <h3 className='text-textSecondary mb-2 text-sm font-semibold'>{phase}</h3>
          <ul className='divide-y rounded-lg border'>
            {journey.steps
              .filter(step => stepPhase(step.due_on, journey.anchor_on, journey.kind) === phase)
              .map(step => {
                const open = step.status === 'open'
                const late = open && step.due_on < today
                const theirs = viewer === 'hr' || step.owner === viewer
                const automatic = ['document', 'training'].includes(step.step_kind)
                const link = open && theirs ? where(step) : null

                const canFinish =
                  open &&
                  journey.status === 'active' &&
                  theirs &&
                  (viewer !== 'employee' || step.step_kind === 'task') &&
                  (!automatic || viewer === 'hr')

                return (
                  <li
                    key={step.id}
                    className='flex flex-wrap items-start gap-3 px-4 py-3 text-sm'
                    data-step={step.title}
                  >
                    <span
                      className={
                        'mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full ' +
                        (step.status === 'done'
                          ? 'bg-emerald-500 text-white'
                          : step.status === 'skipped'
                            ? 'bg-muted'
                            : late
                              ? 'text-amber-600'
                              : 'text-textSecondary')
                      }
                    >
                      {step.status === 'done' ? (
                        <TbCheck />
                      ) : step.status === 'skipped' ? (
                        <TbMinus />
                      ) : (
                        <TbCircle className='text-xl' />
                      )}
                      <span className='sr-only'>
                        {step.status === 'done' ? 'Done' : step.status === 'skipped' ? 'Skipped' : 'To do'}
                      </span>
                    </span>
                    <div className='min-w-0 flex-1 basis-44'>
                      <p className={'font-medium ' + (open ? '' : 'text-textSecondary')}>{step.title}</p>
                      {open && step.detail ? <p className='text-textSecondary'>{step.detail}</p> : null}
                      <p className='text-textSecondary mt-0.5 text-xs'>
                        {viewer === 'employee' ? '' : ownerLabel(step.owner) + ' · '}
                        {step.status === 'done'
                          ? `Done ${formatDate(step.done_on)}`
                          : step.status === 'skipped'
                            ? `Skipped: ${step.note}`
                            : `Due ${formatDate(step.due_on)}`}
                        {automatic && open ? ' · finishes on its own when it’s completed' : ''}
                      </p>
                    </div>
                    <div className='flex flex-wrap items-center gap-2'>
                      {late ? <Pill tone='amber'>Overdue</Pill> : null}
                      {link ? (
                        <Link href={link.href} className='text-primary px-1 text-sm font-medium hover:underline'>
                          {link.label}
                        </Link>
                      ) : null}
                      {open && step.step_kind === 'upload' && theirs && journey.status === 'active' ? (
                        <HrUpload
                          owner={{ personnel_id: personnelId, step_id: step.id }}
                          categories={[...FILE_CATEGORIES]}
                          category={step.upload_category || 'other'}
                          label='Upload'
                          size='sm'
                          variant='tonal'
                        />
                      ) : null}
                      {canFinish ? (
                        step.step_kind === 'form' ? (
                          <HrFormButton
                            label='Done'
                            size='sm'
                            variant='tonal'
                            title={step.title}
                            description='Record the date only. Keep Social Security, ID and bank numbers out of Forge.'
                            fields={[
                              { name: 'done_on', label: 'Date completed', type: 'date', required: true, value: today }
                            ]}
                            action={finishStep}
                            base={{ id: step.id }}
                            submit='Mark done'
                          />
                        ) : (
                          <HrActionButton
                            label='Done'
                            size='sm'
                            variant='tonal'
                            action={finishStep}
                            values={{ id: step.id }}
                          />
                        )
                      ) : null}
                      {viewer === 'hr' && journey.status === 'active' && open ? (
                        <HrFormButton
                          label='Skip'
                          size='sm'
                          variant='ghost'
                          title='Skip this step'
                          fields={[{ name: 'note', label: 'Why it isn’t needed', required: true }]}
                          action={skipStep}
                          base={{ id: step.id }}
                          submit='Skip step'
                        />
                      ) : null}
                      {viewer === 'hr' && journey.status === 'active' && !open && !automatic ? (
                        <HrActionButton
                          label='Reopen'
                          size='sm'
                          variant='ghost'
                          action={reopenStep}
                          values={{ id: step.id }}
                        />
                      ) : null}
                    </div>
                  </li>
                )
              })}
          </ul>
        </section>
      ))}
    </div>
  )
}

// ---------------------------------------------------------------------------
// Attendance
// ---------------------------------------------------------------------------

export const PointsMeter = ({ rows, session }: { rows: AttendanceRow[]; session: HrSession }) => {
  const points = attendancePoints(rows, session.today)
  const { reached, next } = attendanceStep(points, session.settings)
  const top = next?.at || reached?.at || 1

  return (
    <div>
      <p>
        <span className='text-3xl font-bold tabular-nums'>{hours(points)}</span>
        <span className='text-textSecondary text-sm'>
          {' '}
          {points === 1 ? 'point' : 'points'} in the last {session.settings.attendance_months} months
        </span>
      </p>
      <div className='mt-3'>
        <Meter
          percent={(points / top) * 100}
          tone={reached ? 'red' : points ? 'amber' : 'green'}
          label='Attendance points'
        />
      </div>
      <p className='text-textSecondary mt-2 text-sm'>
        {reached ? <strong className='text-destructive'>{reached.label} step reached. </strong> : null}
        {next && points
          ? `${hours(next.at - points)} more to ${next.label.toLowerCase()}.`
          : points
            ? ''
            : 'Nothing is counting right now.'}
      </p>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Files
// ---------------------------------------------------------------------------

const EXPIRY = (file: HrFile, today: string) =>
  !file.expires_on ? null : file.expires_on < today ? (
    <Pill tone='red'>Expired {formatDate(file.expires_on)}</Pill>
  ) : daysBetween(today, file.expires_on) <= 30 ? (
    <Pill tone='amber'>Expires {formatDate(file.expires_on)}</Pill>
  ) : (
    <span className='text-textSecondary text-xs'>Good to {formatDate(file.expires_on)}</span>
  )

export const FileList = ({
  files,
  today,
  canArchive = false
}: {
  files: HrFile[]
  today: string
  canArchive?: boolean
}) =>
  files.length ? (
    <Rows>
      {files.map(file => (
        <Row
          key={file.id}
          end={
            <>
              {EXPIRY(file, today)}
              {canArchive ? (
                <HrActionButton
                  label='Archive'
                  size='sm'
                  variant='ghost'
                  action={archiveFile}
                  values={{ id: file.id }}
                  ask={`Archive ${file.name}?`}
                />
              ) : null}
            </>
          }
        >
          <span className='flex items-center gap-3'>
            <TbFileText className='text-textSecondary shrink-0 text-xl' />
            <span className='min-w-0'>
              <a
                href={appPath('/hr/files/' + file.id)}
                target='_blank'
                rel='noreferrer'
                className='hover:text-primary block truncate font-medium hover:underline'
              >
                {file.name}
              </a>
              <span className='text-textSecondary text-xs'>
                {fileCategoryLabel(file.category)} · added {formatDate(file.created_at)}
                {file.employee_can_see && canArchive ? ' · employee can see it' : ''}
              </span>
            </span>
          </span>
        </Row>
      ))}
    </Rows>
  ) : (
    <Empty title='No files yet' />
  )

// ---------------------------------------------------------------------------
// Goals and reviews
// ---------------------------------------------------------------------------

const goalFields = (goal?: Goal): Field[] => [
  {
    name: 'title',
    label: 'Goal',
    required: true,
    value: goal?.title,
    placeholder: 'e.g. Earn the forklift trainer card'
  },
  { name: 'detail', label: 'Details', type: 'textarea', rows: 3, value: goal?.detail },
  { name: 'due_on', label: 'Due', type: 'date', half: true, value: goal?.due_on },
  {
    name: 'progress',
    label: 'Progress (%)',
    type: 'number',
    half: true,
    value: goal?.progress ?? 0,
    help: '100 marks it done.'
  },
  ...(goal ? [{ name: 'drop', label: 'Remove this goal', type: 'check' } as Field] : [])
]

export const GoalPanel = ({ goals, personnelId, today }: { goals: Goal[]; personnelId: string; today: string }) => (
  <Panel
    title='Goals'
    flush
    action={
      <HrFormButton
        label={
          <>
            <TbPlus /> Add goal
          </>
        }
        size='sm'
        title='New goal'
        fields={goalFields()}
        action={saveGoal}
        base={{ personnel_id: personnelId }}
        submit='Add goal'
      />
    }
  >
    {goals.length ? (
      <Rows>
        {goals.map(goal => (
          <Row
            key={goal.id}
            end={
              <HrFormButton
                label='Update'
                size='sm'
                variant='ghostPrimary'
                title='Update goal'
                fields={goalFields(goal)}
                action={saveGoal}
                base={{ id: goal.id }}
              />
            }
          >
            <p className='font-medium'>{goal.title}</p>
            {goal.detail ? <p className='text-textSecondary'>{goal.detail}</p> : null}
            <div className='mt-2 flex max-w-md items-center gap-3'>
              <Meter percent={goal.progress} tone={goal.status === 'done' ? 'green' : 'violet'} label={goal.title} />
              <span className='text-textSecondary whitespace-nowrap text-xs'>
                {goal.progress}%{goal.due_on ? ` · due ${formatDate(goal.due_on)}` : ''}
                {goal.due_on && goal.due_on < today && goal.status !== 'done' ? ' · late' : ''}
              </span>
            </div>
          </Row>
        ))}
      </Rows>
    ) : (
      <Empty title='No goals yet'>One or two clear goals are easier to keep than ten.</Empty>
    )}
  </Panel>
)

export const REVIEW_TONES: Record<string, Tone> = {
  self: 'blue',
  manager: 'violet',
  shared: 'amber',
  complete: 'green',
  canceled: 'slate'
}

export const ReviewRows = ({
  reviews,
  base,
  session,
  showPerson = false
}: {
  reviews: Review[]
  base: string
  session: HrSession
  showPerson?: boolean
}) =>
  reviews.length ? (
    <Rows>
      {reviews.map(review => (
        <Row
          key={review.id}
          end={
            <>
              {review.overall && review.status !== 'self' && review.status !== 'manager' ? (
                <span className='font-semibold tabular-nums'>{Number(review.overall).toFixed(1)} / 5</span>
              ) : null}
              {['self', 'manager', 'shared'].includes(review.status) && review.due_on < session.today ? (
                <Pill tone='red'>Overdue</Pill>
              ) : null}
              <Pill tone={REVIEW_TONES[review.status]}>{reviewStatusLabel(review.status)}</Pill>
            </>
          }
        >
          {showPerson ? (
            <Who
              name={session.name(review.personnel_id)}
              href={base + review.id}
              detail={`${review.name} · ${session.name(review.reviewer_id)} · due ${formatDate(review.due_on)}`}
            />
          ) : (
            <>
              <Link href={base + review.id} className='hover:text-primary font-medium hover:underline'>
                {review.name}
              </Link>
              <p className='text-textSecondary text-xs'>
                {formatDate(review.period_start)} to {formatDate(review.period_end)} · due {formatDate(review.due_on)}
              </p>
            </>
          )}
        </Row>
      ))}
    </Rows>
  ) : (
    <Empty title='No reviews yet' />
  )

export const reviewStartFields = (
  templates: ReviewTemplate[],
  today: string,
  reviewers?: { key: string; label: string }[],
  reviewer?: string | null
): Field[] => [
  {
    name: 'template_id',
    label: 'Review form',
    type: 'select',
    required: true,
    options: templates.map(item => ({ key: item.id, label: item.name })),
    value: templates.length === 1 ? templates[0]!.id : ''
  },
  ...(reviewers
    ? [
        {
          name: 'reviewer_id',
          label: 'Written by',
          type: 'select',
          options: reviewers,
          value: reviewer || '',
          required: true
        } as Field
      ]
    : []),
  { name: 'period_start', label: 'Period from', type: 'date', half: true, required: true, value: addDays(today, -365) },
  { name: 'period_end', label: 'Period to', type: 'date', half: true, required: true, value: today },
  { name: 'due_on', label: 'Due', type: 'date', half: true, required: true, value: addDays(today, 21) }
]

export const StartReviewButton = ({ personnelId, fields }: { personnelId: string; fields: Field[] }) => (
  <HrFormButton
    label='Start a review'
    size='sm'
    title='Start a review'
    fields={fields}
    action={startReview}
    base={{ personnel_id: personnelId }}
    submit='Start review'
  />
)

const Answer = ({ question, answer, who }: { question: ReviewQuestion; answer: any; who: string }) =>
  answer?.rating || answer?.text ? (
    <div className='bg-muted/50 rounded-lg px-4 py-3'>
      <span className='text-textSecondary text-xs'>{who}</span>
      {question.kind === 'rating' && answer.rating ? (
        <p className='flex items-center gap-2 font-medium'>
          <span className='text-primary text-lg font-bold'>{answer.rating}</span>
          {RATINGS[answer.rating - 1]?.label}
        </p>
      ) : null}
      {answer.text ? <p className='whitespace-pre-wrap'>{answer.text}</p> : null}
    </div>
  ) : null

/** One review, for whoever is looking: the employee, the reviewer or HR. */
export const ReviewView = ({
  review,
  session,
  viewer
}: {
  review: Review
  session: HrSession
  viewer: 'employee' | 'reviewer' | 'hr'
}) => {
  const employee = session.name(review.personnel_id)
  const questions = review.questions as ReviewQuestion[]

  const writes =
    viewer !== 'employee' && (viewer === 'reviewer' || session.can('performance', session.person(review.personnel_id)))

  const finished = review.status === 'shared' || review.status === 'complete'
  const inPerson = writes && review.status === 'shared' && !session.person(review.personnel_id)?.auth_user_id
  const steps = ['self', 'manager', 'shared', 'complete']
  const at = steps.indexOf(review.status)

  const notice: ReactNode =
    review.status === 'canceled'
      ? 'This review was canceled.'
      : review.status === 'self' && viewer !== 'employee'
        ? `${employee} is filling in their self-review.`
        : review.status === 'manager' && viewer === 'employee'
          ? 'Your supervisor is writing this review. You will be told when it is ready.'
          : null

  return (
    <div className='flex flex-col gap-6'>
      {at >= 0 ? (
        <ol className='grid gap-2 sm:grid-cols-4' aria-label='Progress'>
          {['Self-review', 'Supervisor writes', 'Employee signs', 'Complete'].map((label, index) => (
            <li
              key={label}
              aria-current={index === at ? 'step' : undefined}
              className={
                'border-t-4 pt-2 text-sm ' +
                (index < at || review.status === 'complete'
                  ? 'border-emerald-500'
                  : index === at
                    ? 'border-primary font-semibold'
                    : 'border-neutral/20 text-textSecondary')
              }
            >
              {label}
            </li>
          ))}
        </ol>
      ) : null}

      {notice ? (
        <Panel title={reviewStatusLabel(review.status)}>
          <p className='text-sm'>{notice}</p>
          {review.status === 'self' && writes ? (
            <div className='mt-4'>
              <HrActionButton
                label='Go ahead without it'
                action={skipSelfReview}
                values={{ id: review.id }}
                ask={`Skip ${employee}'s self-review?`}
              />
            </div>
          ) : null}
        </Panel>
      ) : null}

      {(review.status === 'self' && viewer === 'employee') || (review.status === 'manager' && writes) ? (
        <Panel
          title={review.status === 'self' ? 'Your self-review' : `Your review of ${employee}`}
          description={
            review.status === 'self'
              ? 'Only you see this until you send it.'
              : `${employee} sees this only after you share it.`
          }
        >
          <ReviewForm
            reviewId={review.id}
            mode={review.status === 'self' ? 'self' : 'manager'}
            questions={questions}
            answers={review.status === 'self' ? review.self_answers : review.manager_answers}
            selfAnswers={review.status === 'manager' ? review.self_answers : undefined}
            summary={review.summary || ''}
            employee={employee}
          />
        </Panel>
      ) : null}

      {finished ? (
        <Panel
          title='The review'
          description={`By ${session.name(review.reviewer_id)}`}
          action={
            review.overall ? (
              <span className='text-right'>
                <span className='text-primary text-2xl font-bold'>{Number(review.overall).toFixed(1)}</span>
                <span className='text-textSecondary block text-xs'>
                  {ratingLabel(String(Math.round(Number(review.overall))))}
                </span>
              </span>
            ) : null
          }
        >
          <div className='flex flex-col gap-5 text-sm'>
            {review.summary ? <p className='whitespace-pre-wrap text-base'>{review.summary}</p> : null}
            {questions.map(question => (
              <div key={question.key}>
                <h3 className='mb-2 font-semibold'>{question.prompt}</h3>
                <div className='grid gap-3 md:grid-cols-2'>
                  <Answer
                    question={question}
                    answer={review.manager_answers[question.key]}
                    who={session.name(review.reviewer_id)}
                  />
                  <Answer question={question} answer={review.self_answers[question.key]} who={employee} />
                </div>
              </div>
            ))}
          </div>
        </Panel>
      ) : null}

      {review.status === 'shared' && (viewer === 'employee' || inPerson) ? (
        <Panel
          title='Sign the review'
          description='Signing means it has been read and talked about. It doesn’t have to mean agreement.'
        >
          <HrFormButton
            label={viewer === 'employee' ? 'Read and sign' : `${employee} signs here`}
            variant='default'
            title='Sign the review'
            fields={[
              { name: 'employee_comment', label: 'Comments (optional)', type: 'textarea' },
              { name: 'signed_name', label: 'Full name', required: true },
              {
                name: 'read',
                label:
                  viewer === 'employee'
                    ? 'I have read this review'
                    : `${employee} has read this review and is signing it`,
                type: 'check',
                required: true
              }
            ]}
            action={signReview}
            base={{ id: review.id }}
            submit='Sign'
          />
        </Panel>
      ) : null}

      {review.status === 'complete' ? (
        <Panel title='Signed'>
          <p className='text-sm'>
            {review.signed_name}, {formatDate(review.signed_at)}
          </p>
          {review.employee_comment ? (
            <p className='text-textSecondary mt-2 whitespace-pre-wrap text-sm'>“{review.employee_comment}”</p>
          ) : null}
        </Panel>
      ) : null}

      {viewer === 'hr' && !['complete', 'canceled'].includes(review.status) ? (
        <div>
          <HrActionButton
            label='Cancel this review'
            variant='ghostDestructive'
            action={cancelReview}
            values={{ id: review.id }}
            ask='Cancel this review? It stays on file as canceled.'
          />
        </div>
      ) : null}
    </div>
  )
}

export const LedgerTable = ({
  entries,
  types
}: {
  entries: { id: string; entry_on: string; hours: number; kind: string; note: string | null; leave_type_id: string }[]
  types: { id: string; name: string }[]
}) => {
  const labels: Record<string, string> = {
    accrual: 'Earned',
    adjustment: 'Adjusted',
    used: 'Taken',
    returned: 'Given back',
    carryover_loss: 'Not carried over'
  }

  return entries.length ? (
    <TableBox>
      <thead>
        <tr>
          <th>Date</th>
          <th>Kind</th>
          <th>What</th>
          <th className='text-right'>Hours</th>
        </tr>
      </thead>
      <tbody>
        {entries.map(entry => (
          <tr key={entry.id}>
            <td className='whitespace-nowrap'>{formatDate(entry.entry_on)}</td>
            <td>{types.find(type => type.id === entry.leave_type_id)?.name || 'Archived'}</td>
            <td>
              {labels[entry.kind]}
              {entry.note ? <span className='text-textSecondary'>: {entry.note}</span> : null}
            </td>
            <td
              className={'text-right font-medium tabular-nums ' + (Number(entry.hours) < 0 ? 'text-destructive' : '')}
            >
              {Number(entry.hours) > 0 ? '+' : ''}
              {hours(entry.hours)}
            </td>
          </tr>
        ))}
      </tbody>
    </TableBox>
  ) : (
    <Empty title='Nothing entered yet' />
  )
}
