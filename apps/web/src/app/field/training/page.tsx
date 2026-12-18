import type { Metadata } from 'next'
import Link from 'next/link'
import { TbChevronRight } from 'react-icons/tb'

import FieldUnavailable from '@/components/field/FieldUnavailable'
import { fieldPage } from '@/lib/forgeField'
import { fieldTrainingAvailable } from '@/lib/forgeFieldForms'
import { fieldTrainingPath, groupTraining, TRAINING_STATUS_LABELS, type FieldTrainingRow } from '@/lib/forgeFieldFormsRules'
import { getMyTraining } from '@/lib/forgeTraining'

export const metadata: Metadata = { title: 'My training' }

const formatDay = (iso: string | null | undefined) =>
  iso ? new Date(`${String(iso).slice(0, 10)}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }) : ''

const list = 'bg-backgroundPaper divide-divider border-divider divide-y overflow-hidden rounded-lg border'

const Course = ({ row, overdue = false, done = false }: { row: FieldTrainingRow; overdue?: boolean; done?: boolean }) => {
  const course = row.forge_training_courses

  return (
    <li data-field-training={course?.title || 'Training'} data-field-training-status={overdue ? 'overdue' : row.status}>
      <Link href={fieldTrainingPath(row.id)} className='hover:bg-actionHover flex min-h-16 items-center gap-3 px-4 py-3'>
        <div className='min-w-0 flex-1'>
          <p className='text-textPrimary truncate font-semibold'>{course?.title || 'Training'}</p>
          <p className='text-textSecondary truncate text-sm'>
            {done ? (
              <span className='font-semibold text-green-700'>Completed</span>
            ) : overdue ? (
              <span className='font-semibold text-red-600'>Overdue · {formatDay(row.due_date)}</span>
            ) : (
              <>
                {TRAINING_STATUS_LABELS[row.status] || row.status}
                {row.due_date ? ` · due ${formatDay(row.due_date)}` : ''}
              </>
            )}
            {course?.duration_minutes ? ` · ${course.duration_minutes} min` : ''}
            {course?.course_code ? ` · ${course.course_code}` : ''}
          </p>
        </div>
        <TbChevronRight className='text-textSecondary shrink-0 text-xl' aria-hidden />
      </Link>
    </li>
  )
}

/**
 * Field slice F5: My training. Courses assigned to me (overdue first), each opening the course player, and what I
 * finished lately. Certifications and their expiry are on Me.
 */
const FieldTraining = async () => {
  const session = await fieldPage()

  if (!fieldTrainingAvailable(session)) return <FieldUnavailable title='My training' />

  const mine = await getMyTraining({ organizationId: session.organizationId, userId: session.userId })

  if (!mine.personnel) {
    return <FieldUnavailable title='My training' message='Your sign-in isn’t linked to an employee record, so there’s no training to show. Ask an administrator to link it.' />
  }

  const groups = groupTraining(mine.assignments as FieldTrainingRow[], session.todayIso)
  const open = groups.overdue.length + groups.due.length

  return (
    <div className='flex flex-col gap-6'>
      <div>
        <h1 className='text-textPrimary text-2xl font-extrabold'>My training</h1>
        <p className='text-textSecondary text-sm' data-testid='field-training-summary'>
          {open ? `${open} to do${groups.overdue.length ? `, ${groups.overdue.length} overdue` : ''}.` : 'Nothing to do right now.'}
        </p>
      </div>

      {groups.overdue.length ? (
        <section aria-labelledby='training-overdue' data-testid='field-training-overdue'>
          <h2 id='training-overdue' className='mb-2 text-sm font-bold uppercase tracking-wide text-red-600'>
            Overdue ({groups.overdue.length})
          </h2>
          <ul className={list}>
            {groups.overdue.map(row => (
              <Course key={row.id} row={row} overdue />
            ))}
          </ul>
        </section>
      ) : null}

      {groups.due.length ? (
        <section aria-labelledby='training-due' data-testid='field-training-due'>
          <h2 id='training-due' className='text-textSecondary mb-2 text-sm font-bold uppercase tracking-wide'>
            To do ({groups.due.length})
          </h2>
          <ul className={list}>
            {groups.due.map(row => (
              <Course key={row.id} row={row} />
            ))}
          </ul>
        </section>
      ) : null}

      {groups.done.length ? (
        <section aria-labelledby='training-done' data-testid='field-training-done'>
          <h2 id='training-done' className='text-textSecondary mb-2 text-sm font-bold uppercase tracking-wide'>
            Completed
          </h2>
          <ul className={list}>
            {groups.done.map(row => (
              <Course key={row.id} row={row} done />
            ))}
          </ul>
        </section>
      ) : null}

      <Link href='/field/me' className='text-primary min-h-11 py-2 text-sm font-semibold'>
        Certifications and expiry dates are on Me
      </Link>
    </div>
  )
}

export default FieldTraining
