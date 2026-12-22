'use client'

import { useState, useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { toast } from '@repo/ui/utils/toast'

import { archiveCategory, cancelEvent, createTaskForEvent, saveCategory, saveEvent } from '@/app/(back)/calendar/actions'
import type { CategoryValues, EventValues } from '@/lib/forgeCalendarRules'
import { DEFAULT_REMINDER_OFFSET, MAX_DESCRIPTION, MAX_REPEAT_COUNT, MAX_TITLE, offsetText, REMINDER_OFFSETS, REPEATS } from '@/lib/forgeCalendarRules'

/** Port slice 31a: the calendar's forms and buttons. The server checks everything again. */

export const field = 'bg-background w-full rounded-md border px-3 py-2 text-sm'
const label = 'flex flex-col gap-1 text-sm font-medium'

type Choice = { id: string; name: string }

export const EventForm = ({
  id,
  initial,
  categories,
  locations,
  companyChoice
}: {
  id: string | null
  initial: EventValues
  categories: Choice[]
  locations: Choice[]

  /** Whether the person may add events for the whole company (no location). */
  companyChoice: boolean
}) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [values, setValues] = useState(initial)

  // A new event reminds the person adding it, 15 minutes before by default (as in 1.0).
  const [reminders, setReminders] = useState<number[]>(id ? [] : [DEFAULT_REMINDER_OFFSET])
  const set = (key: keyof EventValues) => (event: { target: { value: string } }) => setValues(current => ({ ...current, [key]: event.target.value }))

  return (
    <form
      className='flex max-w-3xl flex-col gap-4'
      data-event-form
      onSubmit={event => {
        event.preventDefault()
        startTransition(async () => {
          const result = await saveEvent(id, values, reminders)

          if (result.error) return void toast('error', result.error)
          toast('success', result.message || 'Saved.')
          router.push('/calendar/events/' + result.id)
          router.refresh()
        })
      }}
    >
      <label className={label}>
        Title
        <input name='title' value={values.title} onChange={set('title')} className={field} maxLength={MAX_TITLE} required />
      </label>
      <div className='grid gap-4 md:grid-cols-2'>
        <label className={label}>
          Category
          <select name='category_id' value={values.category_id} onChange={set('category_id')} className={field}>
            <option value=''>None</option>
            {categories.map(item => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </label>
        <label className={label}>
          Location
          <select name='location_id' value={values.location_id} onChange={set('location_id')} className={field} required={!companyChoice}>
            {companyChoice ? <option value=''>Whole company</option> : <option value=''>Choose a location</option>}
            {locations.map(item => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </label>
      </div>
      <label className='flex items-center gap-2 text-sm font-medium'>
        <input type='checkbox' name='all_day' checked={values.all_day} onChange={event => setValues(current => ({ ...current, all_day: event.target.checked }))} />
        All day
      </label>
      <div className='grid gap-4 md:grid-cols-2'>
        <label className={label}>
          Starts
          <input type='date' name='start_date' value={values.start_date} onChange={set('start_date')} className={field} required />
        </label>
        {values.all_day ? null : (
          <label className={label}>
            Start time
            <input type='time' name='start_time' value={values.start_time} onChange={set('start_time')} className={field} required />
          </label>
        )}
        <label className={label}>
          {values.all_day ? 'Last day' : 'Ends'}
          <input type='date' name='end_date' value={values.end_date} onChange={set('end_date')} className={field} />
        </label>
        {values.all_day ? null : (
          <label className={label}>
            End time
            <input type='time' name='end_time' value={values.end_time} onChange={set('end_time')} className={field} />
          </label>
        )}
      </div>
      <div className='grid gap-4 md:grid-cols-3'>
        <label className={label}>
          Repeats
          <select name='repeat' value={values.repeat} onChange={set('repeat')} className={field}>
            {Object.entries(REPEATS).map(([key, text]) => (
              <option key={key} value={key}>
                {text}
              </option>
            ))}
          </select>
        </label>
        {values.repeat !== 'none' ? (
          <>
            <label className={label}>
              Until (optional)
              <input type='date' name='repeat_until' value={values.repeat_until} onChange={set('repeat_until')} className={field} />
            </label>
            <label className={label}>
              Times (optional)
              <input type='number' name='repeat_count' min={1} max={MAX_REPEAT_COUNT} value={values.repeat_count} onChange={set('repeat_count')} className={field} />
            </label>
          </>
        ) : null}
      </div>
      <label className={label}>
        Description
        <textarea name='description' value={values.description} onChange={set('description')} className={field} rows={4} maxLength={MAX_DESCRIPTION} />
      </label>
      {id ? null : (
        <fieldset className='flex flex-col gap-2' data-reminder-choices>
          <legend className='mb-1 text-sm font-medium'>Remind me (in the app; change it later on the event’s page)</legend>
          <div className='flex flex-wrap gap-x-4 gap-y-2'>
            {REMINDER_OFFSETS.map(minutes => (
              <label key={minutes} className='flex items-center gap-2 text-sm'>
                <input
                  type='checkbox'
                  name='reminder'
                  value={minutes}
                  checked={reminders.includes(minutes)}
                  onChange={event => setReminders(current => (event.target.checked ? [...current, minutes] : current.filter(item => item !== minutes)))}
                />
                {offsetText(minutes)}
              </label>
            ))}
          </div>
        </fieldset>
      )}
      <div className='flex gap-2'>
        <Button type='submit' disabled={pending}>
          {id ? 'Save event' : 'Add event'}
        </Button>
        <Button type='button' variant='outline' disabled={pending} onClick={() => router.back()}>
          Back
        </Button>
      </div>
    </form>
  )
}

export const EventButtons = ({ id, canTask }: { id: string; canTask: boolean }) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()

  return (
    <div className='flex flex-wrap gap-2'>
      {canTask ? (
        <Button
          type='button'
          variant='outline'
          disabled={pending}
          data-create-task
          onClick={() =>
            startTransition(async () => {
              const result = await createTaskForEvent(id)

              if (result.error) return void toast('error', result.error)
              toast('success', result.message || 'Task created.')
              router.refresh()
            })
          }
        >
          Create a task for it
        </Button>
      ) : null}
      <Button
        type='button'
        variant='outline'
        disabled={pending}
        data-cancel-event
        onClick={() => {
          if (!window.confirm('Cancel this event? Every time it happens is cancelled.')) return
          startTransition(async () => {
            const result = await cancelEvent(id)

            if (result.error) return void toast('error', result.error)
            toast('success', result.message || 'Event cancelled.')
            router.push('/calendar')
            router.refresh()
          })
        }}
      >
        Cancel event
      </Button>
    </div>
  )
}

export const CategoryForm = ({ id, initial }: { id: string | null; initial: CategoryValues }) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [values, setValues] = useState(initial)

  return (
    <form
      className='flex flex-wrap items-end gap-2'
      data-category-form={id || 'new'}
      onSubmit={event => {
        event.preventDefault()
        startTransition(async () => {
          const result = await saveCategory(id, values)

          if (result.error) return void toast('error', result.error)
          toast('success', result.message || 'Saved.')
          if (!id) setValues(initial)
          router.refresh()
        })
      }}
    >
      <label className={label}>
        Name
        <input name='name' value={values.name} onChange={event => setValues(current => ({ ...current, name: event.target.value }))} className={field} maxLength={120} required />
      </label>
      <label className={label}>
        Color
        <input type='color' name='color' value={values.color} onChange={event => setValues(current => ({ ...current, color: event.target.value }))} className='h-9 w-14 rounded-md border' />
      </label>
      <label className={label}>
        Order
        <input type='number' name='sort_order' min={0} max={10000} value={values.sort_order} onChange={event => setValues(current => ({ ...current, sort_order: event.target.value }))} className={field + ' w-24'} />
      </label>
      <Button type='submit' size='sm' disabled={pending}>
        {id ? 'Save' : 'Add category'}
      </Button>
      {id ? (
        <Button
          type='button'
          size='sm'
          variant='outline'
          disabled={pending}
          data-archive-category
          onClick={() => {
            if (!window.confirm(`Archive "${initial.name}"? Its events keep going without a category.`)) return
            startTransition(async () => {
              const result = await archiveCategory(id)

              if (result.error) return void toast('error', result.error)
              toast('success', result.message || 'Archived.')
              router.refresh()
            })
          }}
        >
          Archive
        </Button>
      ) : null}
    </form>
  )
}
