import type { Metadata } from 'next'
import Link from 'next/link'
import { TbAlertTriangle, TbChevronRight } from 'react-icons/tb'

import FieldWorkList from '@/components/field/FieldWorkList'
import { fieldPage, loadFieldAlerts, loadMyWork } from '@/lib/forgeField'
import { availableFieldLinks, FIELD_QUICK_ACTIONS, groupWork, matchesFieldLocation } from '@/lib/forgeFieldRules'

export const metadata: Metadata = { title: { absolute: 'Forge Field' } }

const greeting = (name: string | null) => {
  const first = (name || '').trim().split(/\s+/)[0]

  return first ? `Hi, ${first}` : 'Hi'
}

/** Field slice F1: Home. Emergency alerts first, then what's due now, then shortcuts into the person's modules. */
const FieldHome = async () => {
  const session = await fieldPage()
  const [work, alerts] = await Promise.all([loadMyWork(session), loadFieldAlerts(session)])
  const items = work.items.filter(item => matchesFieldLocation(item, session.locationId))
  const groups = groupWork(items, session.todayIso)
  const now = [...groups.overdue, ...groups.today]
  const actions = availableFieldLinks(FIELD_QUICK_ACTIONS, session.view)
  const name = (session.user as any).user_metadata?.full_name || (session.user as any).user_metadata?.name || null

  return (
    <div className='flex flex-col gap-6'>
      {alerts.emergencies.map(alert => (
        <Link
          key={alert.id}
          href={`/field/emergency/alerts/${alert.id}`}
          className='flex items-center gap-3 rounded-lg bg-red-600 p-4 text-white'
          data-testid='field-emergency'
        >
          <TbAlertTriangle className='shrink-0 text-3xl' aria-hidden />
          <div className='min-w-0 flex-1'>
            <p className='text-xs font-semibold uppercase tracking-wide'>{alert.is_drill ? 'Drill' : 'Emergency alert'} · respond now</p>
            <p className='font-bold'>{alert.headline}</p>
          </div>
          <TbChevronRight className='shrink-0 text-xl' aria-hidden />
        </Link>
      ))}

      <section aria-labelledby='field-now'>
        <h1 className='text-textPrimary text-2xl font-extrabold'>{greeting(name)}</h1>
        <p id='field-now' className='text-textSecondary mb-3 text-sm' data-testid='field-summary'>
          {groups.overdue.length ? `${groups.overdue.length} overdue · ` : ''}
          {groups.today.length} due today · {items.length} open in My Work
        </p>
        {now.length ? (
          <FieldWorkList items={now.slice(0, 5)} todayIso={session.todayIso} />
        ) : (
          <p className='bg-backgroundPaper border-divider text-textSecondary rounded-lg border p-4 text-sm'>Nothing overdue or due today.</p>
        )}
        {items.length > Math.min(now.length, 5) ? (
          <Link href='/field/work' className='text-primary mt-2 inline-block min-h-11 py-2 text-sm font-semibold'>
            See all my work
          </Link>
        ) : null}
      </section>

      <section aria-labelledby='field-actions'>
        <h2 id='field-actions' className='text-textPrimary mb-3 text-lg font-bold'>
          Quick actions
        </h2>
        <ul className='grid grid-cols-2 gap-3 sm:grid-cols-3'>
          {actions.map(action => (
            <li key={action.key}>
              <Link
                href={action.href}
                data-field-action={action.key}
                className={
                  'flex min-h-20 flex-col justify-center rounded-lg border p-3 ' +
                  (action.key === 'report' ? 'border-transparent bg-primary text-white' : 'bg-backgroundPaper border-divider text-textPrimary hover:border-primary')
                }
              >
                <span className='font-bold leading-tight'>{action.label}</span>
                {action.description ? <span className={'mt-0.5 text-xs ' + (action.key === 'report' ? 'opacity-90' : 'text-textSecondary')}>{action.description}</span> : null}
              </Link>
            </li>
          ))}
        </ul>
      </section>

      {work.failed.length ? (
        <p role='status' className='text-textSecondary text-xs'>
          Some work couldn&apos;t be loaded ({work.failed.join(', ')}). Pull down to refresh, or open the full site.
        </p>
      ) : null}
    </div>
  )
}

export default FieldHome
