import type { Metadata } from 'next'
import Link from 'next/link'
import { TbAlertTriangle } from 'react-icons/tb'

import NotificationInbox from '@/app/(back)/notifications/NotificationInbox'
import { fieldPage, loadFieldAlerts } from '@/lib/forgeField'
import { listInbox } from '@/lib/forgeNotifications'

export const metadata: Metadata = { title: 'Alerts' }

/** Field slice F1: the bell. Emergency alerts waiting on the person, then their notifications. */
const FieldAlerts = async ({ searchParams }: { searchParams: Promise<{ filter?: string }> }) => {
  const session = await fieldPage()
  const { filter } = await searchParams
  const unreadOnly = filter === 'unread'
  const [alerts, items] = await Promise.all([loadFieldAlerts(session), listInbox(session.userId, { limit: 100, unreadOnly })])

  return (
    <div className='flex flex-col gap-4'>
      <h1 className='text-textPrimary text-2xl font-extrabold'>Alerts</h1>
      {alerts.emergencies.map(alert => (
        <Link key={alert.id} href={`/field/emergency/alerts/${alert.id}`} className='flex min-h-16 items-center gap-3 rounded-lg bg-red-600 p-4 text-white'>
          <TbAlertTriangle className='shrink-0 text-2xl' aria-hidden />
          <span className='font-bold'>
            {alert.is_drill ? 'Drill: ' : ''}
            {alert.headline}
          </span>
        </Link>
      ))}
      <NotificationInbox items={JSON.parse(JSON.stringify(items))} unreadOnly={unreadOnly} />
    </div>
  )
}

export default FieldAlerts
