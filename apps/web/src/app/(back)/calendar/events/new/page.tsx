import type { Metadata } from 'next'
import { redirect } from 'next/navigation'

import { CalendarHeader } from '@/components/calendar/CalendarBits'
import { EventForm } from '@/components/calendar/CalendarForms'
import { calendarPage, companyWide, listCategories, locationsFor } from '@/lib/forgeCalendar'
import { dayOf, parseDay } from '@/lib/forgeCalendarRules'

export const metadata: Metadata = { title: 'New event' }

/** Port slice 31a: add an event, on the day the calendar was showing. */
const NewEventPage = async ({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) => {
  const page = await calendarPage()

  if (!page.rights.manage) redirect('/calendar')
  const params = await searchParams
  const asked = typeof params.date === 'string' && parseDay(params.date) ? params.date : dayOf(new Date(), page.timeZone)
  const [categories, locations] = await Promise.all([listCategories(page.organizationId), locationsFor(page.organizationId, page.rights.manage)])
  const company = companyWide(page.rights.manage)

  return (
    <div className='flex flex-col gap-6'>
      <CalendarHeader title='New event' description='Times are in the company’s time zone.' />
      <EventForm
        id={null}
        initial={{
          title: '',
          description: '',
          location_id: !company && locations.length === 1 ? locations[0].id : '',
          category_id: '',
          all_day: false,
          start_date: asked,
          start_time: '09:00',
          end_date: asked,
          end_time: '10:00',
          repeat: 'none',
          repeat_until: '',
          repeat_count: ''
        }}
        categories={categories}
        locations={locations}
        companyChoice={company}
      />
    </div>
  )
}

export default NewEventPage
