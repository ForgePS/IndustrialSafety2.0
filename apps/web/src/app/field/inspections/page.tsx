import type { Metadata } from 'next'
import Link from 'next/link'
import { redirect } from 'next/navigation'
import { TbChevronRight, TbPlus } from 'react-icons/tb'

import { fieldPage } from '@/lib/forgeField'
import { listFieldInspections } from '@/lib/forgeFieldInspections'
import { FIELD_INSPECTION_GROUPS, fieldInspectionPath } from '@/lib/forgeFieldRules'

export const metadata: Metadata = { title: 'Inspections' }

const day = (value: string | null | undefined) => (value ? new Date(value).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }) : '')

const STATUS: Record<string, string> = { draft: 'Not started', in_progress: 'In progress', returned: 'Returned for changes', submitted: 'Submitted', approved: 'Approved', closed: 'Closed' }

/**
 * Field slice F3: the inspections hub. Inspections the person runs or is assigned, at the chosen location: overdue,
 * due today, upcoming, and those completed in the last two weeks. "Start an inspection" needs inspections.create.
 */
const FieldInspectionsPage = async () => {
  const session = await fieldPage()
  const rows = await listFieldInspections(session)

  if (!rows) redirect('/field')

  const here = session.locationId ? rows.filter(row => row.location_id === session.locationId) : rows
  const canStart = session.view.permissions.has('inspections.create')

  return (
    <div className='flex flex-col gap-5'>
      <div className='flex items-start justify-between gap-3'>
        <div>
          <h1 className='text-textPrimary text-2xl font-extrabold'>Inspections</h1>
          <p className='text-textSecondary text-sm'>Yours{session.locationId ? ' at this location' : ''}</p>
        </div>
        {canStart ? (
          <Link href='/field/inspections/new' className='bg-primary inline-flex min-h-12 items-center gap-2 rounded-lg px-4 font-bold text-white' data-testid='field-inspection-new'>
            <TbPlus aria-hidden /> Start
          </Link>
        ) : null}
      </div>

      {FIELD_INSPECTION_GROUPS.map(group => {
        const list = here.filter(row => row.group === group.key)

        if (!list.length && group.key !== 'today') return null

        return (
          <section key={group.key} className='flex flex-col gap-2' data-inspection-group={group.key}>
            <h2 className={'text-lg font-bold ' + (group.key === 'overdue' ? 'text-red-700' : 'text-textPrimary')}>
              {group.label} <span className='text-textSecondary text-base font-semibold'>({list.length})</span>
            </h2>
            {list.length ? (
              <ul className='bg-backgroundPaper divide-divider border-divider divide-y overflow-hidden rounded-lg border'>
                {list.map((row: any) => (
                  <li key={row.id}>
                    <Link href={fieldInspectionPath(row.id)} className='hover:bg-actionHover flex min-h-16 items-center gap-3 px-4 py-3' data-inspection={row.inspection_number}>
                      <div className='min-w-0 flex-1'>
                        <p className='text-textPrimary truncate font-semibold'>{row.template_name_snapshot || 'Inspection'}</p>
                        <p className='text-textSecondary truncate text-sm'>
                          {[row.inspection_number, group.key === 'completed' ? `done ${day(row.completed_at)}` : day(row.inspection_date), session.locationId ? null : row.locations?.name]
                            .filter(Boolean)
                            .join(' · ')}
                        </p>
                      </div>
                      <span
                        className={
                          'shrink-0 rounded px-2 py-0.5 text-xs font-bold ' +
                          (row.result === 'fail' ? 'bg-red-600 text-white' : row.status === 'returned' ? 'bg-amber-500 text-white' : 'bg-slate-200 text-slate-800')
                        }
                      >
                        {group.key === 'completed' && row.result ? (row.result === 'fail' ? 'Failed' : row.result === 'pass' ? 'Passed' : 'Needs attention') : STATUS[row.status] || row.status}
                      </span>
                      <TbChevronRight className='text-textSecondary shrink-0 text-xl' aria-hidden />
                    </Link>
                  </li>
                ))}
              </ul>
            ) : (
              <p className='text-textSecondary text-sm'>Nothing due today.</p>
            )}
          </section>
        )
      })}
    </div>
  )
}

export default FieldInspectionsPage
