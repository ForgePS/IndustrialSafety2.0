'use client'

import { useState, useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { toast } from '@repo/ui/utils/toast'

import { saveRoom } from '@/app/(back)/supplies/actions'
import { ROOM_KIND_LABELS } from '@/lib/forgeSupplyRules'

import { field } from './ItemForm'

export type RoomFormValues = {
  location_id: string
  parent_id: string
  code: string
  name: string
  kind: string
  custodian_personnel_id: string
  notes: string
}

type Choice = { id: string; name: string }

/** Port slice 28: add or edit a supply room (a room, cabinet, vehicle or job box at a company location). */
const RoomForm = ({
  roomId,
  initial,
  locations,
  rooms,
  people
}: {
  roomId?: string
  initial: RoomFormValues
  locations: Choice[]
  rooms: (Choice & { location_id: string })[]
  people: Choice[]
}) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [values, setValues] = useState(initial)

  const set = (key: keyof RoomFormValues) => (event: { target: { value: string } }) =>
    setValues(current => ({ ...current, [key]: event.target.value }))

  const parents = rooms.filter(room => room.id !== roomId && room.location_id === values.location_id)

  return (
    <form
      className='flex max-w-3xl flex-col gap-4'
      data-room-form={roomId ? 'edit' : 'new'}
      onSubmit={event => {
        event.preventDefault()
        if (!values.location_id) return void toast('error', 'Choose the location the supply room is at.')
        if (!values.name.trim()) return void toast('error', 'Give the supply room a name.')
        startTransition(async () => {
          const result = await saveRoom(roomId || null, values)

          if (result.error) return void toast('error', result.error)
          toast('success', result.message || 'Saved.')
          router.push('/supplies/rooms/' + (result.id || roomId))
          router.refresh()
        })
      }}
    >
      <div className='grid gap-4 md:grid-cols-2'>
        <label className='flex flex-col gap-1 text-sm font-medium'>
          Location
          <select
            name='location_id'
            value={values.location_id}
            onChange={event => setValues(current => ({ ...current, location_id: event.target.value, parent_id: '' }))}
            className={field}
          >
            <option value=''>Choose</option>
            {locations.map(location => (
              <option key={location.id} value={location.id}>
                {location.name}
              </option>
            ))}
          </select>
        </label>
        <label className='flex flex-col gap-1 text-sm font-medium'>
          Kind
          <select name='kind' value={values.kind} onChange={set('kind')} className={field}>
            {Object.entries(ROOM_KIND_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label className='flex flex-col gap-1 text-sm font-medium'>
          Name
          <input
            name='name'
            value={values.name}
            onChange={set('name')}
            className={field}
            maxLength={120}
            placeholder='For example "Maintenance crib"'
            required
          />
        </label>
        <label className='flex flex-col gap-1 text-sm font-medium'>
          Code
          <input
            name='code'
            value={values.code}
            onChange={set('code')}
            className={field}
            maxLength={30}
            placeholder='Made from the name if blank'
          />
        </label>
        <label className='flex flex-col gap-1 text-sm font-medium'>
          Inside
          <select name='parent_id' value={values.parent_id} onChange={set('parent_id')} className={field}>
            <option value=''>Nothing (stands alone)</option>
            {parents.map(room => (
              <option key={room.id} value={room.id}>
                {room.name}
              </option>
            ))}
          </select>
        </label>
        <label className='flex flex-col gap-1 text-sm font-medium'>
          Custodian
          <select
            name='custodian_personnel_id'
            value={values.custodian_personnel_id}
            onChange={set('custodian_personnel_id')}
            className={field}
          >
            <option value=''>None</option>
            {people.map(person => (
              <option key={person.id} value={person.id}>
                {person.name}
              </option>
            ))}
          </select>
        </label>
      </div>
      <label className='flex flex-col gap-1 text-sm font-medium'>
        Notes
        <textarea
          name='notes'
          value={values.notes}
          onChange={set('notes')}
          className={field}
          rows={2}
          maxLength={1000}
        />
      </label>
      <div className='flex gap-2'>
        <Button type='submit' disabled={pending} data-save-room>
          {pending ? 'Saving…' : roomId ? 'Save supply room' : 'Add supply room'}
        </Button>
        <Button type='button' variant='outline' onClick={() => router.back()}>
          Cancel
        </Button>
      </div>
    </form>
  )
}

export default RoomForm
