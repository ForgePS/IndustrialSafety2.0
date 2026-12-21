'use client'

import { useState, useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { toast } from '@repo/ui/utils/toast'

import { deleteEmergencyNumber, saveEmergencyNumber } from '@/app/(back)/emergency/numbers/actions'

type Values = { locationId: string; label: string; phone: string; isPrimary: boolean; sortOrder: string }

const field = 'bg-background rounded-md border px-3 py-2 text-sm'

/**
 * Field slice F6: add or change one plant emergency number. `places` are the places the person may keep numbers
 * for ('' = company-wide). The server checks the scope again.
 */
const EmergencyNumberForm = ({
  id,
  initial,
  places
}: {
  id: string | null
  initial: Values
  places: { id: string; name: string }[]
}) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [values, setValues] = useState(initial)
  const set = (patch: Partial<Values>) => setValues(current => ({ ...current, ...patch }))

  const save = () =>
    startTransition(async () => {
      const result = await saveEmergencyNumber(id, { ...values, locationId: values.locationId || null })

      if (result.error) return void toast('error', result.error)
      toast('success', result.message || 'Saved.')
      if (!id) setValues({ ...initial, label: '', phone: '', isPrimary: false, sortOrder: '' })
      router.refresh()
    })

  const remove = () => {
    if (!id || !window.confirm(`Remove ${values.label}?`)) return
    startTransition(async () => {
      const result = await deleteEmergencyNumber(id)

      if (result.error) return void toast('error', result.error)
      toast('success', result.message || 'Removed.')
      router.refresh()
    })
  }

  return (
    <form
      className='flex flex-wrap items-end gap-3'
      data-emergency-number-form={id || 'new'}
      onSubmit={event => {
        event.preventDefault()
        save()
      }}
    >
      <label className='flex flex-col gap-1 text-sm font-medium'>
        Where
        <select value={values.locationId} onChange={event => set({ locationId: event.target.value })} className={field} disabled={Boolean(id) && places.length < 2}>
          {places.map(place => (
            <option key={place.id} value={place.id}>
              {place.name}
            </option>
          ))}
        </select>
      </label>
      <label className='flex min-w-48 flex-1 flex-col gap-1 text-sm font-medium'>
        Name
        <input name='label' required maxLength={80} value={values.label} onChange={event => set({ label: event.target.value })} placeholder='Plant emergency line' className={field} />
      </label>
      <label className='flex flex-col gap-1 text-sm font-medium'>
        Phone
        <input name='phone' required maxLength={40} inputMode='tel' value={values.phone} onChange={event => set({ phone: event.target.value })} placeholder='555-0100 x12' className={field} />
      </label>
      <label className='flex w-20 flex-col gap-1 text-sm font-medium'>
        Order
        <input name='sortOrder' inputMode='numeric' value={values.sortOrder} onChange={event => set({ sortOrder: event.target.value })} className={field} />
      </label>
      <label className='flex min-h-10 items-center gap-2 text-sm'>
        <input type='checkbox' checked={values.isPrimary} onChange={event => set({ isPrimary: event.target.checked })} />
        Main number
      </label>
      <Button type='submit' disabled={pending} variant={id ? 'outline' : 'default'}>
        {id ? 'Save' : 'Add number'}
      </Button>
      {id ? (
        <Button type='button' variant='outline' disabled={pending} onClick={remove}>
          Remove
        </Button>
      ) : null}
    </form>
  )
}

export default EmergencyNumberForm
