'use client'

import { useState, useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { toast } from '@repo/ui/utils/toast'

import { addEventReminder, addReminder, cancelReminder } from '@/app/(back)/reminders/actions'
import type { ReminderValues } from '@/lib/forgeCalendarRules'
import { CHANNELS, DEFAULT_REMINDER_OFFSET, MAX_REMINDER_TITLE, offsetText, REMINDER_OFFSETS } from '@/lib/forgeCalendarRules'

/** Port slice 31b: reminder forms and buttons. The server checks everything again. */

const field = 'bg-background w-full rounded-md border px-3 py-2 text-sm'
const label = 'flex flex-col gap-1 text-sm font-medium'

type Choice = { id: string; name: string }

/** "Remind me" on an event's page. */
export const EventReminderForm = ({ eventId }: { eventId: string }) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [minutes, setMinutes] = useState(String(DEFAULT_REMINDER_OFFSET))
  const [channel, setChannel] = useState('in_app')

  return (
    <form
      className='flex flex-wrap items-end gap-2'
      data-event-reminder-form
      onSubmit={event => {
        event.preventDefault()
        startTransition(async () => {
          const result = await addEventReminder(eventId, Number(minutes), channel)

          if (result.error) return void toast('error', result.error)
          toast('success', result.message || 'Reminder set.')
          router.refresh()
        })
      }}
    >
      <label className={label}>
        When
        <select name='minutes' value={minutes} onChange={event => setMinutes(event.target.value)} className={field}>
          {REMINDER_OFFSETS.map(item => (
            <option key={item} value={item}>
              {offsetText(item)}
            </option>
          ))}
        </select>
      </label>
      <label className={label}>
        How
        <select name='channel' value={channel} onChange={event => setChannel(event.target.value)} className={field}>
          {Object.entries(CHANNELS).map(([key, text]) => (
            <option key={key} value={key}>
              {text}
            </option>
          ))}
        </select>
      </label>
      <Button type='submit' size='sm' variant='outline' disabled={pending}>
        Remind me
      </Button>
    </form>
  )
}

/** Cancel (for the person who set it) or stop reminding me (for anyone else it reminds). */
export const CancelReminderButton = ({ id, mine }: { id: string; mine: boolean }) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()

  return (
    <Button
      type='button'
      size='sm'
      variant='outline'
      disabled={pending}
      data-cancel-reminder={id}
      onClick={() =>
        startTransition(async () => {
          const result = await cancelReminder(id)

          if (result.error) return void toast('error', result.error)
          toast('success', result.message || 'Done.')
          router.refresh()
        })
      }
    >
      {mine ? 'Cancel' : 'Stop reminding me'}
    </Button>
  )
}

/** A reminder at a set time, about a task or on its own (the Reminders page). */
export const ReminderForm = ({ initial, tasks, people, me }: { initial: ReminderValues; tasks: Choice[]; people: Choice[] | null; me: string }) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [values, setValues] = useState(initial)
  const set = (key: keyof ReminderValues) => (event: { target: { value: string } }) => setValues(current => ({ ...current, [key]: event.target.value }))

  return (
    <form
      className='flex max-w-3xl flex-col gap-4'
      data-reminder-form
      onSubmit={event => {
        event.preventDefault()
        startTransition(async () => {
          const result = await addReminder(values)

          if (result.error) return void toast('error', result.error)
          toast('success', result.message || 'Reminder set.')
          setValues(initial)
          router.refresh()
        })
      }}
    >
      <label className={label}>
        Title
        <input name='title' value={values.title} onChange={set('title')} className={field} maxLength={MAX_REMINDER_TITLE} placeholder='Optional when it is about a task' />
      </label>
      {tasks.length ? (
        <label className={label}>
          About a task
          <select name='task_id' value={values.task_id} onChange={set('task_id')} className={field}>
            <option value=''>No task</option>
            {tasks.map(item => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      <div className='grid gap-4 md:grid-cols-3'>
        <label className={label}>
          Day
          <input type='date' name='date' value={values.date} onChange={set('date')} className={field} required />
        </label>
        <label className={label}>
          Time
          <input type='time' name='time' value={values.time} onChange={set('time')} className={field} required />
        </label>
        <label className={label}>
          How
          <select name='channel' value={values.channel} onChange={set('channel')} className={field}>
            {Object.entries(CHANNELS).map(([key, text]) => (
              <option key={key} value={key}>
                {text}
              </option>
            ))}
          </select>
        </label>
      </div>
      {people ? (
        <label className={label}>
          Remind
          <select
            name='recipient_user_ids'
            multiple
            value={values.recipient_user_ids}
            onChange={event => setValues(current => ({ ...current, recipient_user_ids: [...event.target.selectedOptions].map(option => option.value) }))}
            className={field + ' min-h-32'}
          >
            {people.map(item => (
              <option key={item.id} value={item.id}>
                {item.id === me ? `${item.name} (me)` : item.name}
              </option>
            ))}
          </select>
          <span className='text-textSecondary text-xs font-normal'>Hold Ctrl (or ⌘) to choose more than one person.</span>
        </label>
      ) : null}
      <div>
        <Button type='submit' disabled={pending}>
          Set reminder
        </Button>
      </div>
    </form>
  )
}
