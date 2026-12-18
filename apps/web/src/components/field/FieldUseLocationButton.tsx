'use client'

import { useTransition } from 'react'

import { useRouter } from 'next/navigation'

import { setFieldLocation } from '@/app/field/actions'

/** Field slice F2: "Work at this location" on a location page reached by a scan, when it isn't the chosen one. */
const FieldUseLocationButton = ({ locationId }: { locationId: string }) => {
  const router = useRouter()
  const [pending, start] = useTransition()

  return (
    <button
      type='button'
      className='bg-primary min-h-12 rounded-lg px-4 font-semibold text-white disabled:opacity-60'
      disabled={pending}
      data-testid='field-use-location'
      onClick={() =>
        start(async () => {
          const result = await setFieldLocation(locationId)

          if (result.ok) router.refresh()
        })
      }
    >
      {pending ? 'Switching…' : 'Work at this location'}
    </button>
  )
}

export default FieldUseLocationButton
