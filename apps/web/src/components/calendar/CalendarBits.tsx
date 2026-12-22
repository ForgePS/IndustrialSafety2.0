import Link from 'next/link'

import type { Category, DueTask, Shown } from '@/lib/forgeCalendar'
import type { View } from '@/lib/forgeCalendarRules'
import { clockTime, dayHeading, dayOf, longDay, parseDay, textOn, VIEWS, WEEKDAY_SHORT, whenText } from '@/lib/forgeCalendarRules'

/** Port slice 31a: the calendar's heading, view links, items and grids (server-rendered, links only). */

export const CalendarHeader = ({ title, description, children }: { title: string; description?: string; children?: React.ReactNode }) => (
  <div className='flex flex-wrap items-start justify-between gap-3'>
    <div>
      <h1 className='text-textPrimary text-3xl font-bold'>{title}</h1>
      {description ? <p className='text-textSecondary mt-2'>{description}</p> : null}
    </div>
    {children ? <div className='flex flex-wrap gap-2 print:hidden'>{children}</div> : null}
  </div>
)

export type Query = { view: View; date: string; category: string | null; location: string | null }

/** A calendar link that keeps the current filters. */
export const calendarHref = (query: Query, change: Partial<Query> = {}) => {
  const next = { ...query, ...change }
  const params = new URLSearchParams({ view: next.view, date: next.date })

  if (next.category) params.set('category', next.category)
  if (next.location) params.set('location', next.location)

  return '/calendar?' + params.toString()
}

export const ViewLinks = ({ query }: { query: Query }) => (
  <nav aria-label='Calendar view' className='flex rounded-md border'>
    {(Object.keys(VIEWS) as View[]).map(view => (
      <Link
        key={view}
        href={calendarHref(query, { view })}
        aria-current={query.view === view ? 'page' : undefined}
        className={'px-3 py-1.5 text-sm font-medium ' + (query.view === view ? 'bg-primary text-primary-foreground' : 'hover:bg-muted')}
      >
        {VIEWS[view]}
      </Link>
    ))}
  </nav>
)

export const eventHref = (item: Shown) => `/calendar/events/${item.event.id}?on=${encodeURIComponent(item.starts_at)}`

const chip = (category: Category | undefined) =>
  category ? { backgroundColor: category.color, color: textOn(category.color) } : { backgroundColor: 'var(--muted, #e5e7eb)', color: 'inherit' }

/** One occurrence as a small colored link, with its start time unless it runs all day or started before this day. */
export const EventChip = ({ item, category, day, timeZone }: { item: Shown; category?: Category; day: string; timeZone: string }) => {
  const timed = !item.event.all_day && dayOf(item.starts_at, timeZone) === day

  return (
    <Link href={eventHref(item)} className='block truncate rounded px-1.5 py-0.5 text-xs font-medium hover:opacity-90' style={chip(category)} data-event-chip={item.event.title} title={item.event.title}>
      {timed ? clockTime(item.starts_at, timeZone) + ' ' : ''}
      {item.event.title}
    </Link>
  )
}

export const TaskChip = ({ task }: { task: DueTask }) => (
  <Link
    href={'/tasks/' + task.id}
    className={'block truncate rounded border border-dashed px-1.5 py-0.5 text-xs hover:bg-muted ' + (task.status === 'completed' ? 'text-textSecondary line-through' : '')}
    data-task-chip={task.title}
    title={`Task ${task.task_number}: ${task.title}`}
  >
    Task due: {task.title}
  </Link>
)

const MORE_AFTER = 3

/** The month grid: whole weeks, each day with up to three items and a link to the rest. */
export const MonthGrid = ({
  query,
  days,
  events,
  tasks,
  categories,
  today,
  timeZone
}: {
  query: Query
  days: string[]
  events: Map<string, Shown[]>
  tasks: Map<string, DueTask[]>
  categories: Map<string, Category>
  today: string
  timeZone: string
}) => {
  const month = parseDay(query.date)!.month

  return (
    <div className='overflow-x-auto rounded-md border' data-month-grid>
      <div className='grid min-w-[700px] grid-cols-7'>
        {WEEKDAY_SHORT.map(name => (
          <div key={name} className='bg-muted/50 border-b p-2 text-center text-xs font-semibold'>
            {name}
          </div>
        ))}
        {days.map(day => {
          const items = events.get(day) || []
          const due = tasks.get(day) || []
          const extra = items.length + due.length - MORE_AFTER
          const parsed = parseDay(day)!

          return (
            <div key={day} className={'min-h-28 border-b border-r p-1 ' + (parsed.month !== month ? 'bg-muted/30 text-textSecondary' : '')} data-day={day}>
              <Link
                href={calendarHref(query, { view: 'day', date: day })}
                className={'mb-1 inline-flex h-6 min-w-6 items-center justify-center rounded-full px-1 text-xs font-semibold hover:underline ' + (day === today ? 'bg-primary text-primary-foreground' : '')}
                aria-label={longDay(day)}
              >
                {parsed.day}
              </Link>
              <div className='flex flex-col gap-0.5'>
                {items.slice(0, MORE_AFTER).map(item => (
                  <EventChip key={item.event.id + item.starts_at} item={item} category={categories.get(item.event.category_id || '')} day={day} timeZone={timeZone} />
                ))}
                {due.slice(0, Math.max(0, MORE_AFTER - items.length)).map(task => (
                  <TaskChip key={task.id} task={task} />
                ))}
                {extra > 0 ? (
                  <Link href={calendarHref(query, { view: 'day', date: day })} className='text-primary text-xs hover:underline'>
                    {extra} more
                  </Link>
                ) : null}
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}

/** Days as lists (the week, day and agenda views). The agenda skips empty days. */
export const DayLists = ({
  days,
  events,
  tasks,
  categories,
  locations,
  today,
  timeZone,
  skipEmpty
}: {
  days: string[]
  events: Map<string, Shown[]>
  tasks: Map<string, DueTask[]>
  categories: Map<string, Category>
  locations: Map<string, string>
  today: string
  timeZone: string
  skipEmpty: boolean
}) => {
  const shown = skipEmpty ? days.filter(day => (events.get(day) || []).length || (tasks.get(day) || []).length) : days

  if (!shown.length) return <p className='text-textSecondary'>Nothing is on the calendar for these days.</p>

  return (
    <div className='flex flex-col gap-4' data-day-lists>
      {shown.map(day => {
        const items = events.get(day) || []
        const due = tasks.get(day) || []

        return (
          <section key={day} className='rounded-md border' data-day={day}>
            <h2 className={'border-b px-3 py-2 text-sm font-semibold ' + (day === today ? 'text-primary' : '')}>
              {dayHeading(day)}
              {day === today ? ' · Today' : ''}
            </h2>
            {items.length || due.length ? (
              <ul className='divide-y'>
                {items.map(item => {
                  const category = categories.get(item.event.category_id || '')

                  return (
                    <li key={item.event.id + item.starts_at} className='flex flex-wrap items-center gap-3 px-3 py-2 text-sm' data-event-row={item.event.title}>
                      <span className='inline-block h-3 w-3 shrink-0 rounded-full' style={{ backgroundColor: category?.color || '#9ca3af' }} aria-hidden />
                      <Link href={eventHref(item)} className='text-primary font-medium hover:underline'>
                        {item.event.title}
                      </Link>
                      <span className='text-textSecondary'>{whenText(item, item.event.all_day, timeZone)}</span>
                      {category ? <span className='text-textSecondary'>{category.name}</span> : null}
                      <span className='text-textSecondary'>{item.event.location_id ? locations.get(item.event.location_id) || 'A location' : 'Whole company'}</span>
                    </li>
                  )
                })}
                {due.map(task => (
                  <li key={task.id} className='flex flex-wrap items-center gap-3 px-3 py-2 text-sm' data-task-row={task.title}>
                    <span className='inline-block h-3 w-3 shrink-0 rounded-full border border-dashed' aria-hidden />
                    <Link href={'/tasks/' + task.id} className={'text-primary hover:underline ' + (task.status === 'completed' ? 'line-through' : '')}>
                      Task {task.task_number}: {task.title}
                    </Link>
                    <span className='text-textSecondary'>Due {clockTime(task.due_at, timeZone)}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className='text-textSecondary px-3 py-2 text-sm'>Nothing scheduled.</p>
            )}
          </section>
        )
      })}
    </div>
  )
}
