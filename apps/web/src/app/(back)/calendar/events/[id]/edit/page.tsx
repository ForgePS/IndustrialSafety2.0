import type { Metadata } from 'next'
import { notFound } from 'next/navigation'

import { CalendarHeader } from '@/components/calendar/CalendarBits'
import { EventForm } from '@/components/calendar/CalendarForms'
import { calendarPage, canManage, companyWide, listCategories, loadEvent, locationsFor } from '@/lib/forgeCalendar'
import { eventValues, isUuid } from '@/lib/forgeCalendarRules'

export const metadata: Metadata = { title: 'Edit event' }

/** Port slice 31a: change an event. A repeating event changes every time it happens, as in 1.0. */
const EditEventPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const page = await calendarPage()
  const { id } = await params

  if (!isUuid(id)) notFound()
  const event = await loadEvent(page.organizationId, id, page.rights)

  if (!event || !canManage(page.rights, event.location_id)) notFound()
  const [categories, locations] = await Promise.all([listCategories(page.organizationId), locationsFor(page.organizationId, page.rights.manage)])

  return (
    <div className='flex flex-col gap-6'>
      <CalendarHeader title='Edit event' description={event.repeat !== 'none' ? 'Changes apply every time it happens. Times are in the company’s time zone.' : 'Times are in the company’s time zone.'} />
      <EventForm id={event.id} initial={eventValues(event, page.timeZone)} categories={categories} locations={locations} companyChoice={companyWide(page.rights.manage)} />
    </div>
  )
}

export default EditEventPage
