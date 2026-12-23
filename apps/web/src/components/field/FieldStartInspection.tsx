'use client'

import { useState, useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { TbChevronRight } from 'react-icons/tb'

import OnlineOnly from '@/components/field/offline/OnlineOnly'
import { startFieldInspection } from '@/app/field/inspections/actions'

/** Field slice F3: pick a template (and a location when none is chosen) and start. */
const StartInspection = ({
  templates,
  locations,
  locationId
}: {
  templates: Array<{ id: string; name: string; description: string | null; questions: number }>
  locations: Array<{ id: string; name: string }>
  locationId: string | null
}) => {
  const router = useRouter()
  const [location, setLocation] = useState(locationId || (locations.length === 1 ? locations[0].id : ''))
  const [error, setError] = useState('')
  const [pending, start] = useTransition()
  const [query, setQuery] = useState('')
  const shown = templates.filter(template => template.name.toLowerCase().includes(query.trim().toLowerCase()))

  return (
    <div className='flex flex-col gap-4'>
      {!locationId && locations.length > 1 ? (
        <label className='flex flex-col gap-1 text-sm font-semibold'>
          Location
          <select className='border-divider bg-backgroundPaper min-h-12 rounded-lg border px-3 text-base' value={location} onChange={event => setLocation(event.target.value)}>
            <option value=''>Choose a location</option>
            {locations.map(option => (
              <option key={option.id} value={option.id}>
                {option.name}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      {templates.length > 8 ? (
        <input
          className='border-divider bg-backgroundPaper min-h-12 rounded-lg border px-3 text-base'
          placeholder='Find a checklist'
          aria-label='Find a checklist'
          value={query}
          onChange={event => setQuery(event.target.value)}
        />
      ) : null}
      {error ? (
        <p role='alert' className='rounded-lg bg-red-50 p-3 text-sm font-semibold text-red-700'>
          {error}
        </p>
      ) : null}
      <ul className='bg-backgroundPaper divide-divider border-divider divide-y overflow-hidden rounded-lg border'>
        {shown.map(template => (
          <li key={template.id}>
            <button
              type='button'
              disabled={pending}
              className='hover:bg-actionHover flex min-h-16 w-full items-center gap-3 px-4 py-3 text-left disabled:opacity-60'
              data-template={template.name}
              onClick={() =>
                start(async () => {
                  setError('')
                  if (!location) return setError('Choose a location first.')
                  const result = await startFieldInspection({ templateId: template.id, locationId: location })

                  if ('error' in result) setError(result.error || 'Unable to start the inspection.')
                  else router.push(`/field/inspections/${result.id}`)
                })
              }
            >
              <div className='min-w-0 flex-1'>
                <p className='text-textPrimary font-semibold'>{template.name}</p>
                <p className='text-textSecondary text-sm'>
                  {template.questions} {template.questions === 1 ? 'question' : 'questions'}
                  {template.description ? ` · ${template.description}` : ''}
                </p>
              </div>
              <TbChevronRight className='text-textSecondary shrink-0 text-xl' aria-hidden />
            </button>
          </li>
        ))}
      </ul>
      {!shown.length ? <p className='text-textSecondary text-sm'>No checklists match.</p> : null}
    </div>
  )
}

const FieldStartInspection = (props: Parameters<typeof StartInspection>[0]) => (
  <OnlineOnly reason='other'>
    <StartInspection {...props} />
  </OnlineOnly>
)

export default FieldStartInspection
