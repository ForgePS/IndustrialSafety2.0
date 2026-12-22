import type { Metadata } from 'next'
import Link from 'next/link'
import { Button } from '@repo/ui/components/ui/button'

import { appPath } from '@/lib/appPath'

import { calendarHref, CalendarHeader, DayLists, MonthGrid, ViewLinks } from '@/components/calendar/CalendarBits'
import type { Query } from '@/components/calendar/CalendarBits'
import { calendarPage, eventsBetween, listCategories, locationNames, locationsFor, tasksDue } from '@/lib/forgeCalendar'
import { byDay, dayOf, isView, parseDay, shiftDay, viewRange, viewTitle } from '@/lib/forgeCalendarRules'

export const metadata: Metadata = { title: 'Calendar' }

const one = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value)

/**
 * Port slice 31a: the company calendar by month, week, day or the next two weeks, with the tasks due (from Tasks, as
 * the person's Tasks permission shows them). Filters by category and location; a location keeps the company's own events.
 */
const CalendarPage = async ({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) => {
  const page = await calendarPage()
  const params = await searchParams
  const today = dayOf(new Date(), page.timeZone)
  const asked = one(params.date)
  const [categories, locations, names] = await Promise.all([listCategories(page.organizationId), locationsFor(page.organizationId, page.rights.view), locationNames(page.organizationId)])
  const category = categories.find(item => item.id === one(params.category))?.id || null
  const location = locations.find(item => item.id === one(params.location))?.id || null
  const query: Query = { view: isView(one(params.view)) ? (one(params.view) as Query['view']) : 'month', date: asked && parseDay(asked) ? asked : today, category, location }
  const { days, from, to } = viewRange(query.view, query.date, page.timeZone)

  const [events, tasks] = await Promise.all([
    eventsBetween({ organizationId: page.organizationId, rights: page.rights, from, to, timeZone: page.timeZone, categoryId: category, locationId: location }),
    category ? [] : tasksDue({ organizationId: page.organizationId, userId: page.userId, permission: page.tasksPermission, from, to, locationId: location })
  ])

  const eventsByDay = byDay(events, days, page.timeZone)

  const tasksByDay = byDay(
    tasks.map(task => ({ ...task, starts_at: task.due_at, ends_at: task.due_at })),
    days,
    page.timeZone
  )

  const categoryMap = new Map(categories.map(item => [item.id, item]))

  return (
    <div className='flex flex-col gap-6'>
      <CalendarHeader title='Calendar' description='Safety meetings, training, inspections and deadlines, with the tasks due.'>
        {page.rights.manage ? (
          <Button asChild>
            <Link href={'/calendar/events/new?date=' + query.date} data-new-event>
              New event
            </Link>
          </Button>
        ) : null}
        {page.canCategories ? (
          <Button asChild variant='outline'>
            <Link href='/calendar/categories'>Categories</Link>
          </Button>
        ) : null}
      </CalendarHeader>
      <div className='flex flex-wrap items-center gap-3'>
        <div className='flex rounded-md border'>
          <Link href={calendarHref(query, { date: shiftDay(query.view, query.date, -1) })} className='hover:bg-muted px-3 py-1.5 text-sm' aria-label='Previous'>
            ‹
          </Link>
          <Link href={calendarHref(query, { date: today })} className='hover:bg-muted border-x px-3 py-1.5 text-sm'>
            Today
          </Link>
          <Link href={calendarHref(query, { date: shiftDay(query.view, query.date, 1) })} className='hover:bg-muted px-3 py-1.5 text-sm' aria-label='Next'>
            ›
          </Link>
        </div>
        <h2 className='text-xl font-semibold' data-view-title>
          {viewTitle(query.view, query.date)}
        </h2>
        <div className='ms-auto'>
          <ViewLinks query={query} />
        </div>
      </div>
      <form method='get' action={appPath('/calendar')} className='flex flex-wrap items-end gap-2 print:hidden' data-calendar-filters>
        <input type='hidden' name='view' value={query.view} />
        <input type='hidden' name='date' value={query.date} />
        <label className='flex flex-col gap-1 text-sm font-medium'>
          Category
          <select name='category' defaultValue={category || ''} className='bg-background rounded-md border px-3 py-2 text-sm'>
            <option value=''>All categories</option>
            {categories.map(item => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </label>
        {locations.length > 1 ? (
          <label className='flex flex-col gap-1 text-sm font-medium'>
            Location
            <select name='location' defaultValue={location || ''} className='bg-background rounded-md border px-3 py-2 text-sm'>
              <option value=''>All my locations</option>
              {locations.map(item => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        <Button type='submit' variant='outline' size='sm'>
          Show
        </Button>
      </form>
      {query.view === 'month' ? (
        <MonthGrid query={query} days={days} events={eventsByDay} tasks={tasksByDay} categories={categoryMap} today={today} timeZone={page.timeZone} />
      ) : (
        <DayLists days={days} events={eventsByDay} tasks={tasksByDay} categories={categoryMap} locations={names} today={today} timeZone={page.timeZone} skipEmpty={query.view === 'agenda'} />
      )}
      {categories.length ? (
        <ul className='text-textSecondary flex flex-wrap gap-3 text-xs' aria-label='Categories'>
          {categories.map(item => (
            <li key={item.id} className='flex items-center gap-1'>
              <span className='inline-block h-3 w-3 rounded-full' style={{ backgroundColor: item.color }} aria-hidden />
              {item.name}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}

export default CalendarPage
