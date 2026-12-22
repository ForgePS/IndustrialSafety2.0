import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'

import { CalendarHeader } from '@/components/calendar/CalendarBits'
import { EventButtons } from '@/components/calendar/CalendarForms'
import { CancelReminderButton, EventReminderForm } from '@/components/calendar/ReminderForms'
import { calendarPage, canManage, linkedTask, listCategories, loadEvent, locationNames, userNames } from '@/lib/forgeCalendar'
import { eventRemindersFor } from '@/lib/forgeCalendarReminders'
import { CHANNELS, clockTime, dayOf, isUuid, longDay, occurrences, offsetText, repeatText, whenText } from '@/lib/forgeCalendarRules'

export const metadata: Metadata = { title: 'Event' }

/**
 * Port slice 31a: one event. Opened from the calendar with ?on=<start> it shows that occurrence's time; otherwise the
 * first one's. Managers at its location change or cancel it and can make a task for it.
 */
const EventPage = async ({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) => {
  const page = await calendarPage()
  const { id } = await params
  const query = await searchParams

  if (!isUuid(id)) notFound()
  const event = await loadEvent(page.organizationId, id, page.rights)

  if (!event) notFound()
  const on = typeof query.on === 'string' && !Number.isNaN(Date.parse(query.on)) ? new Date(query.on) : null

  // The occurrence asked for, when the event really happens then.
  const occurrence = (on && occurrences(event, on, new Date(on.getTime() + 1), page.timeZone, 1).find(item => item.starts_at === on.toISOString())) || { starts_at: event.starts_at, ends_at: event.ends_at }

  const [categories, names, people, task, reminders] = await Promise.all([
    listCategories(page.organizationId),
    locationNames(page.organizationId),
    userNames([event.created_by]),
    linkedTask(page.organizationId, page.userId, page.tasksPermission, event.task_id),
    eventRemindersFor({ organizationId: page.organizationId, userId: page.userId, eventId: event.id })
  ])

  const category = categories.find(item => item.id === event.category_id)
  const manage = canManage(page.rights, event.location_id)

  return (
    <div className='flex flex-col gap-6' data-event={event.id}>
      <CalendarHeader title={event.title} description={whenText(occurrence, event.all_day, page.timeZone)}>
        {manage ? (
          <Button asChild variant='outline'>
            <Link href={`/calendar/events/${event.id}/edit`}>Edit</Link>
          </Button>
        ) : null}
        <Button asChild variant='outline'>
          <Link href={`/calendar?view=month&date=${dayOf(occurrence.starts_at, page.timeZone)}`}>Back to the calendar</Link>
        </Button>
      </CalendarHeader>
      <dl className='grid max-w-3xl gap-x-6 gap-y-3 text-sm sm:grid-cols-[10rem_1fr]'>
        <dt className='text-textSecondary'>Category</dt>
        <dd className='flex items-center gap-2'>
          {category ? <span className='inline-block h-3 w-3 rounded-full' style={{ backgroundColor: category.color }} aria-hidden /> : null}
          {category?.name || 'None'}
        </dd>
        <dt className='text-textSecondary'>Location</dt>
        <dd>{event.location_id ? names.get(event.location_id) || 'A location' : 'Whole company'}</dd>
        <dt className='text-textSecondary'>Repeats</dt>
        <dd data-repeat>{repeatText(event)}</dd>
        {event.repeat !== 'none' ? (
          <>
            <dt className='text-textSecondary'>First time</dt>
            <dd>{whenText(event, event.all_day, page.timeZone)}</dd>
          </>
        ) : null}
        <dt className='text-textSecondary'>Task</dt>
        <dd data-linked-task>
          {task ? (
            <Link href={'/tasks/' + task.id} className='text-primary hover:underline'>
              {task.task_number}: {task.title}
            </Link>
          ) : event.task_id ? (
            'A task you can’t see'
          ) : (
            'None'
          )}
        </dd>
        <dt className='text-textSecondary'>Added by</dt>
        <dd>{(event.created_by && people.get(event.created_by)) || 'Forge 1.0'}</dd>
      </dl>
      {event.description ? <p className='max-w-3xl whitespace-pre-wrap text-sm'>{event.description}</p> : null}
      {manage ? <EventButtons id={event.id} canTask={!event.task_id && page.canCreateTask} /> : null}
      <section className='flex max-w-3xl flex-col gap-3 border-t pt-4' data-event-reminders>
        <h2 className='text-lg font-semibold'>Your reminders</h2>
        {reminders.length ? (
          <ul className='divide-y rounded-md border'>
            {reminders.map(item => (
              <li key={item.id} className='flex flex-wrap items-center justify-between gap-3 px-3 py-2 text-sm' data-reminder={item.kind === 'before' ? offsetText(item.offset_minutes ?? 0) : 'at'}>
                <span>
                  <span className='font-medium'>{item.kind === 'before' ? offsetText(item.offset_minutes ?? 0) : 'At a set time'}</span>
                  <span className='text-textSecondary'>
                    {' '}
                    · {CHANNELS[item.channel]} · next {item.next_at ? `${longDay(dayOf(item.next_at, page.timeZone))}, ${clockTime(item.next_at, page.timeZone)}` : '—'}
                  </span>
                </span>
                <CancelReminderButton id={item.id} mine={item.created_by === page.userId} />
              </li>
            ))}
          </ul>
        ) : (
          <p className='text-textSecondary text-sm'>No reminders for you about this event.</p>
        )}
        <EventReminderForm eventId={event.id} />
      </section>
    </div>
  )
}

export default EventPage
