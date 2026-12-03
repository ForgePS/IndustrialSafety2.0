'use client'

import { useEffect, useRef, useState } from 'react'

import { field } from '@/components/messaging/format'
import type { PickerPerson } from '@/lib/forgeMessagingServer'

/**
 * Port slice 26: search for people and pick them. The search runs on the server, because a company can have thousands
 * of people. With max 1, picking someone replaces the last pick.
 */
const PeoplePicker = ({
  label,
  selected,
  onChange,
  search,
  max,
  locked = []
}: {
  label: string
  selected: PickerPerson[]
  onChange: (people: PickerPerson[]) => void
  search: (query: string) => Promise<PickerPerson[]>
  max?: number

  /** People who can't be removed. */
  locked?: string[]
}) => {
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<PickerPerson[] | null>(null)
  const [failed, setFailed] = useState(false)
  const latest = useRef(0)

  useEffect(() => {
    const request = ++latest.current

    if (!query.trim()) {
      setResults(null)
      setFailed(false)

      return
    }

    const timer = setTimeout(async () => {
      try {
        const found = await search(query)

        // Ignore answers to earlier searches.
        if (request !== latest.current) return
        setResults(found)
        setFailed(false)
      } catch {
        if (request === latest.current) setFailed(true)
      }
    }, 250)

    return () => clearTimeout(timer)
  }, [query, search])

  const choices = results?.filter(person => !selected.some(item => item.id === person.id)) || []

  const pick = (person: PickerPerson) => {
    onChange(max === 1 ? [person] : [...selected, person])
    setQuery('')
  }

  return (
    <div className='flex flex-col gap-2' data-people-picker={selected.length}>
      <label className='flex flex-col gap-1 text-sm font-medium'>
        {label}
        <input type='search' placeholder='Search by name, job, department or site' value={query} onChange={event => setQuery(event.target.value)} className={field} />
      </label>
      {failed ? <p className='text-error text-sm'>The search did not work. Try again.</p> : null}
      {results && !failed ? (
        <ul className='max-h-64 overflow-y-auto rounded-md border' data-people-results={choices.length}>
          {choices.map(person => (
            <li key={person.id}>
              <button type='button' className='hover:bg-muted w-full px-3 py-2 text-left text-sm' onClick={() => pick(person)} data-pick-person={person.name}>
                <span className='font-medium break-words'>{person.name}</span>
                {person.detail ? <span className='text-textSecondary block text-xs'>{person.detail}</span> : null}
              </button>
            </li>
          ))}
          {!choices.length ? <li className='text-textSecondary px-3 py-2 text-sm'>Nobody found.</li> : null}
        </ul>
      ) : null}
      {selected.length ? (
        <ul className='flex flex-wrap gap-2'>
          {selected.map(person => (
            <li key={person.id} className='bg-muted flex max-w-full items-center gap-2 rounded px-2 py-1 text-xs' data-picked-person={person.name}>
              <span className='truncate'>{person.name}</span>
              {locked.includes(person.id) ? null : (
                <button type='button' aria-label={`Remove ${person.name}`} onClick={() => onChange(selected.filter(item => item.id !== person.id))}>
                  ×
                </button>
              )}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}

export default PeoplePicker
