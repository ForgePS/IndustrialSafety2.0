import type { Metadata } from 'next'
import Link from 'next/link'
import { Button } from '@repo/ui/components/ui/button'

import { CalendarHeader } from '@/components/calendar/CalendarBits'
import { CancelReminderButton, ReminderForm } from '@/components/calendar/ReminderForms'
import { calendarPage, userNames } from '@/lib/forgeCalendar'
import { memberChoices, remindersFor } from '@/lib/forgeCalendarReminders'
import type { Reminder } from '@/lib/forgeCalendarReminders'
import { addDays, CHANNELS, clockTime, dayOf, longDay, offsetText, REMINDER_STATUSES } from '@/lib/forgeCalendarRules'
import { getScopedTasks } from '@/lib/forgeTasks'

export const metadata: Metadata = { title: 'Reminders' }

const STATUS_FILTERS = { pending: 'Pending', sent: 'Sent', cancelled: 'Cancelled', all: 'All' } as const

/**
 * Port slice 31b: the person's reminders: the ones they set and the ones that remind them, before events (set on the
 * event's page) or at a set time (set here, about a task or on their own). Calendar managers can remind others.
 */
const RemindersPage = async ({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) => {
  const page = await calendarPage()
  const params = await searchParams
  const asked = typeof params.status === 'string' && Object.hasOwn(STATUS_FILTERS, params.status) ? (params.status as keyof typeof STATUS_FILTERS) : 'pending'

  const [reminders, tasks, people] = await Promise.all([
    remindersFor({ organizationId: page.organizationId, userId: page.userId, status: asked === 'all' ? null : asked }),
    page.tasksPermission ? (getScopedTasks({ organizationId: page.organizationId, userId: page.userId, permission: page.tasksPermission }) as Promise<any[]>) : Promise.resolve([] as any[]),
    page.rights.manage ? memberChoices(page.organizationId) : Promise.resolve(null)
  ])

  const names = await userNames(reminders.flatMap(item => [...item.recipient_user_ids, item.created_by]))
  const when = (instant: string | null) => (instant ? `${longDay(dayOf(instant, page.timeZone))}, ${clockTime(instant, page.timeZone)}` : '—')
  const tomorrow = addDays(dayOf(new Date(), page.timeZone), 1)

  const taskChoices = tasks
    .filter(task => !['completed', 'canceled'].includes(task.status) && !task.archived_at)
    .sort((a, b) => String(a.due_at || '9999').localeCompare(String(b.due_at || '9999')))
    .slice(0, 300)
    .map(task => ({ id: task.id as string, name: `${task.task_number}: ${task.title}` }))

  const what = (item: (typeof reminders)[number]) => {
    const title = item.title || item.about.event?.title || item.about.task?.title || 'Reminder'

    if (item.about.event) return { title, href: `/calendar/events/${item.about.event.id}${item.occurrence_at ? '?on=' + encodeURIComponent(item.occurrence_at) : ''}`, kind: 'Event' }
    if (item.about.task) return { title, href: `/tasks/${item.about.task.id}`, kind: `Task ${item.about.task.task_number}` }

    return { title, href: null, kind: null }
  }

  const timing = (item: Reminder) => (item.kind === 'before' ? `${offsetText(item.offset_minutes ?? 0)} each time` : 'At a set time')

  return (
    <div className='flex flex-col gap-6'>
      <CalendarHeader title='Reminders' description='Reminders you set and the ones that remind you. Set reminders before an event on its page.'>
        <Button asChild variant='outline'>
          <Link href='/calendar'>Calendar</Link>
        </Button>
      </CalendarHeader>
      <nav aria-label='Reminder status' className='flex w-fit rounded-md border'>
        {Object.entries(STATUS_FILTERS).map(([key, text]) => (
          <Link
            key={key}
            href={'/reminders?status=' + key}
            aria-current={asked === key ? 'page' : undefined}
            className={'px-3 py-1.5 text-sm font-medium ' + (asked === key ? 'bg-primary text-primary-foreground' : 'hover:bg-muted')}
          >
            {text}
          </Link>
        ))}
      </nav>
      {reminders.length ? (
        <div className='overflow-x-auto rounded-md border'>
          <table className='w-full text-sm' data-reminders>
            <thead className='bg-muted/50 text-left'>
              <tr>
                <th className='p-2'>Reminder</th>
                <th className='p-2'>Timing</th>
                <th className='p-2'>{asked === 'pending' ? 'Next' : 'Last sent'}</th>
                <th className='p-2'>How</th>
                <th className='p-2'>Who</th>
                <th className='p-2'>Status</th>
                <th className='p-2' />
              </tr>
            </thead>
            <tbody className='divide-y'>
              {reminders.map(item => {
                const about = what(item)

                return (
                  <tr key={item.id} data-reminder-row={about.title}>
                    <td className='p-2'>
                      {about.href ? (
                        <Link href={about.href} className='text-primary font-medium hover:underline'>
                          {about.title}
                        </Link>
                      ) : (
                        <span className='font-medium'>{about.title}</span>
                      )}
                      {about.kind ? <span className='text-textSecondary block text-xs'>{about.kind}</span> : null}
                    </td>
                    <td className='p-2'>{timing(item)}</td>
                    <td className='p-2'>{item.status === 'pending' ? when(item.next_at) : when(item.last_sent_at)}</td>
                    <td className='p-2'>{CHANNELS[item.channel]}</td>
                    <td className='p-2'>
                      {item.recipient_user_ids.map(id => (id === page.userId ? 'Me' : names.get(id) || 'Someone')).join(', ')}
                      {item.created_by && item.created_by !== page.userId ? <span className='text-textSecondary block text-xs'>Set by {names.get(item.created_by) || 'someone'}</span> : null}
                    </td>
                    <td className='p-2'>{REMINDER_STATUSES[item.status]}</td>
                    <td className='p-2 text-right'>{item.status === 'pending' ? <CancelReminderButton id={item.id} mine={item.created_by === page.userId} /> : null}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <p className='text-textSecondary'>{asked === 'pending' ? 'No reminders are waiting.' : 'No reminders here.'}</p>
      )}
      <section className='flex flex-col gap-3'>
        <h2 className='text-lg font-semibold'>Set a reminder</h2>
        <ReminderForm
          initial={{ title: '', date: tomorrow, time: '08:00', channel: 'in_app', event_id: '', task_id: '', recipient_user_ids: [page.userId] }}
          tasks={taskChoices}
          people={people}
          me={page.userId}
        />
      </section>
    </div>
  )
}

export default RemindersPage
