'use client'

import { useState, useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { TbMapPin } from 'react-icons/tb'

import { setFieldLocation } from '@/app/field/actions'

/** Field slice F1: which location's work to show. Only the person's own locations are offered. */
const FieldLocationPicker = ({ locations, value }: { locations: Array<{ id: string; name: string }>; value: string | null }) => {
  const router = useRouter()
  const [pending, start] = useTransition()
  const [error, setError] = useState('')

  if (!locations.length) return null

  return (
    <label className='flex min-w-0 items-center gap-1.5 text-sm'>
      <TbMapPin className='shrink-0 opacity-80' aria-hidden />
      <span className='sr-only'>Location</span>
      <select
        data-testid='field-location'
        className='min-w-0 max-w-[11rem] truncate rounded bg-transparent py-1 font-semibold focus-visible:outline focus-visible:outline-2 sm:max-w-xs'
        value={value || ''}
        disabled={pending}
        onChange={event => {
          const next = event.target.value

          start(async () => {
            setError('')
            const result = await setFieldLocation(next)

            if (!result.ok) setError(result.error)
            else router.refresh()
          })
        }}
      >
        <option value='' className='text-black'>
          {locations.length === 1 ? locations[0].name : 'All my locations'}
        </option>
        {locations.length > 1
          ? locations.map(location => (
              <option key={location.id} value={location.id} className='text-black'>
                {location.name}
              </option>
            ))
          : null}
      </select>
      {error ? (
        <span role='alert' className='text-xs'>
          {error}
        </span>
      ) : null}
    </label>
  )
}

export default FieldLocationPicker
