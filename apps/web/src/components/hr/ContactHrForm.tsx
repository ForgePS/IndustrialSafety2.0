'use client'

import { useState } from 'react'

import { Button } from '@repo/ui/components/ui/button'

import { contactHr } from '@/app/(back)/hr/actions/cases'
import { CASE_KINDS } from '@/lib/forgeHrRules'

import { type Choice, type Field, FieldInput, useHrAction } from './HrForm'

const FIELDS = (people: Choice[]): Field[] => [
  {
    name: 'kind',
    label: 'What is this about?',
    type: 'select',
    required: true,
    half: true,
    options: CASE_KINDS.filter(kind => !['investigation', 'grievance'].includes(kind.key))
  },
  {
    name: 'about_id',
    label: 'Is it about someone here?',
    type: 'select',
    half: true,
    placeholder: 'No, or I’d rather not say',
    options: people,
    help: 'If they work in HR, they won’t see it.'
  },
  { name: 'title', label: 'Subject', required: true },
  { name: 'detail', label: 'What would you like HR to know?', type: 'textarea', rows: 7, required: true },
  {
    name: 'anonymous',
    label: 'Send without my name',
    type: 'check',
    help: 'Your name isn’t saved with the message, so HR can’t see who sent it or answer you here. What you write could still give away who you are.'
  }
]

/** Slice 49: a message to HR from an employee. */
const ContactHrForm = ({ people }: { people: Choice[] }) => {
  const fields = FIELDS(people)
  const [values, setValues] = useState<Record<string, string>>({})
  const { pending, send } = useHrAction()

  return (
    <form
      className='flex flex-col gap-5'
      data-contact-hr
      onSubmit={event => {
        event.preventDefault()
        send(contactHr, values, () => setValues({}))
      }}
    >
      <div className='grid gap-4 sm:grid-cols-2'>
        {fields.map(field => (
          <FieldInput
            key={field.name}
            field={field}
            value={values[field.name] || ''}
            onChange={value => setValues(current => ({ ...current, [field.name]: value }))}
            idPrefix='contact'
          />
        ))}
      </div>
      <div>
        <Button type='submit' disabled={pending}>
          {pending ? 'Sending…' : 'Send to HR'}
        </Button>
      </div>
    </form>
  )
}

export default ContactHrForm
