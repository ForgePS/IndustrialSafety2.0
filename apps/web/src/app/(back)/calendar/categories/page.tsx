import type { Metadata } from 'next'
import { redirect } from 'next/navigation'

import { CalendarHeader } from '@/components/calendar/CalendarBits'
import { CategoryForm } from '@/components/calendar/CalendarForms'
import { calendarPage, listCategories } from '@/lib/forgeCalendar'

export const metadata: Metadata = { title: 'Calendar categories' }

/** Port slice 31a: the company's calendar categories, for company-wide calendar managers. */
const CategoriesPage = async () => {
  const page = await calendarPage()

  if (!page.canCategories) redirect('/calendar')
  const categories = await listCategories(page.organizationId)

  return (
    <div className='flex flex-col gap-6'>
      <CalendarHeader title='Calendar categories' description='Colors for the kinds of event. Archiving one leaves its events without a category.' />
      <ul className='flex flex-col gap-3' data-categories>
        {categories.map(item => (
          <li key={item.id} className='rounded-md border p-3' data-category={item.name}>
            <CategoryForm id={item.id} initial={{ name: item.name, color: item.color, sort_order: String(item.sort_order) }} />
          </li>
        ))}
      </ul>
      <section className='flex flex-col gap-3'>
        <h2 className='text-lg font-semibold'>Add a category</h2>
        <CategoryForm id={null} initial={{ name: '', color: '#696cff', sort_order: '100' }} />
      </section>
    </div>
  )
}

export default CategoriesPage
