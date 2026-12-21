import type { Metadata } from 'next'
import Link from 'next/link'
import { redirect } from 'next/navigation'
import { TbChevronRight } from 'react-icons/tb'

import { fieldPage } from '@/lib/forgeField'
import { listMyFieldActions } from '@/lib/forgeFieldActions'
import { CAPA_STATUS_LABELS, dueDay, fieldActionPath } from '@/lib/forgeFieldRules'

export const metadata: Metadata = { title: 'My corrective actions' }

const day = (value: string | null | undefined) => (value ? new Date(value).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }) : '')

/** Field slice F3: corrective actions assigned to the person, overdue first; then those waiting for verification. */
const FieldActionsPage = async () => {
  const session = await fieldPage()
  const rows = await listMyFieldActions(session)

  if (!rows) redirect('/field')

  const todo = rows.filter(row => row.status !== 'pending_verification')
  const waiting = rows.filter(row => row.status === 'pending_verification')

  const list = (items: any[]) => (
    <ul className='bg-backgroundPaper divide-divider border-divider divide-y overflow-hidden rounded-lg border'>
      {items.map(row => {
        const due = dueDay(row.due_at)
        const overdue = Boolean(due) && due! < session.todayIso && row.status !== 'pending_verification'

        return (
          <li key={row.id}>
            <Link href={fieldActionPath(row.id)} className='hover:bg-actionHover flex min-h-16 items-center gap-3 px-4 py-3' data-action={row.action_number}>
              <div className='min-w-0 flex-1'>
                <p className='text-textPrimary truncate font-semibold'>{row.title}</p>
                <p className='text-textSecondary truncate text-sm'>{[row.action_number, due ? `due ${day(row.due_at)}` : null, row.locations?.name].filter(Boolean).join(' · ')}</p>
              </div>
              <span className={'shrink-0 rounded px-2 py-0.5 text-xs font-bold ' + (overdue ? 'bg-red-600 text-white' : 'bg-slate-200 text-slate-800')}>
                {overdue ? 'Overdue' : CAPA_STATUS_LABELS[row.status] || row.status}
              </span>
              <TbChevronRight className='text-textSecondary shrink-0 text-xl' aria-hidden />
            </Link>
          </li>
        )
      })}
    </ul>
  )

  return (
    <div className='flex flex-col gap-5'>
      <div>
        <h1 className='text-textPrimary text-2xl font-extrabold'>My corrective actions</h1>
        <p className='text-textSecondary text-sm'>Assigned to you</p>
      </div>
      <section className='flex flex-col gap-2'>
        <h2 className='text-textPrimary text-lg font-bold'>To do ({todo.length})</h2>
        {todo.length ? list(todo) : <p className='text-textSecondary text-sm'>Nothing assigned to you.</p>}
      </section>
      {waiting.length ? (
        <section className='flex flex-col gap-2'>
          <h2 className='text-textPrimary text-lg font-bold'>Waiting for verification ({waiting.length})</h2>
          {list(waiting)}
        </section>
      ) : null}
    </div>
  )
}

export default FieldActionsPage
