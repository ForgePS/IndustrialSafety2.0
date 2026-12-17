'use client'

import { useState, useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { toast } from '@repo/ui/utils/toast'

import { createPairingCode, removeBridge, renewPairingCode, updateBridge } from '@/app/(back)/printing/printer-actions'

import { field } from './PrintingBits'

/** Port slice 32b: pairing a new bridge, and each bridge's settings. */

type Location = { id: string; name: string }

const CodeBox = ({ code, expiresAt }: { code: string; expiresAt: string }) => (
  <div className='border-primary/40 bg-primary/5 rounded-md border p-4' data-pairing-code={code}>
    <p className='text-sm'>Enter this code in the Forge Printer Bridge on the computer with the printers:</p>
    <p className='my-2 font-mono text-3xl font-bold tracking-widest'>{code}</p>
    <p className='text-textSecondary text-xs'>
      Good once, until {new Date(expiresAt).toLocaleTimeString('en-US', { timeStyle: 'short' })}. It isn’t shown again; make a new one if it runs out.
    </p>
  </div>
)

export const PairBridge = ({ locations, needsLocation }: { locations: Location[]; needsLocation: boolean }) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [name, setName] = useState('')
  const [locationId, setLocationId] = useState(needsLocation && locations.length === 1 ? locations[0].id : '')
  const [shown, setShown] = useState<{ code: string; expiresAt: string } | null>(null)

  return (
    <form
      className='flex flex-col gap-3'
      onSubmit={event => {
        event.preventDefault()
        startTransition(async () => {
          const result = await createPairingCode({ name, locationId })

          if (result.error || !result.code) return void toast('error', result.error || 'Unable to start pairing.')
          setShown({ code: result.code, expiresAt: result.expiresAt as string })
          setName('')
          router.refresh()
        })
      }}
    >
      <div className='grid gap-3 sm:grid-cols-2'>
        <label className='flex flex-col gap-1 text-sm'>
          Bridge name
          <input className={field} value={name} maxLength={200} placeholder='Shop office PC' onChange={event => setName(event.target.value)} data-bridge-name />
        </label>
        <label className='flex flex-col gap-1 text-sm'>
          Location
          <select className={field} value={locationId} onChange={event => setLocationId(event.target.value)} data-bridge-location>
            {needsLocation ? <option value=''>Choose a location</option> : <option value=''>Whole company</option>}
            {locations.map(location => (
              <option key={location.id} value={location.id}>
                {location.name}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div>
        <Button type='submit' size='sm' disabled={pending} data-pair-bridge>
          Make a pairing code
        </Button>
      </div>
      {shown ? <CodeBox code={shown.code} expiresAt={shown.expiresAt} /> : null}
    </form>
  )
}

export const BridgeActions = ({
  bridge,
  locations,
  needsLocation
}: {
  bridge: { id: string; name: string; location_id: string | null; enabled: boolean; status: string }
  locations: Location[]
  needsLocation: boolean
}) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [editing, setEditing] = useState(false)
  const [name, setName] = useState(bridge.name)
  const [locationId, setLocationId] = useState(bridge.location_id || '')
  const [enabled, setEnabled] = useState(bridge.enabled)
  const [shown, setShown] = useState<{ code: string; expiresAt: string } | null>(null)

  const run = (work: () => Promise<{ error?: string; message?: string }>) =>
    startTransition(async () => {
      const result = await work()

      if (result.error) return void toast('error', result.error)
      if (result.message) toast('success', result.message)
      setEditing(false)
      router.refresh()
    })

  return (
    <div className='flex flex-col items-end gap-2'>
      <div className='flex flex-wrap justify-end gap-2'>
        <Button type='button' size='sm' variant='outline' disabled={pending} onClick={() => setEditing(!editing)} data-edit-bridge>
          {editing ? 'Close' : 'Edit'}
        </Button>
        <Button
          type='button'
          size='sm'
          variant='outline'
          disabled={pending}
          data-renew-code
          onClick={() => {
            if (bridge.status !== 'PAIRING' && !window.confirm('Pair this bridge again? Its computer keeps working until a new pairing replaces it.')) return
            startTransition(async () => {
              const result = await renewPairingCode(bridge.id)

              if (result.error || !result.code) return void toast('error', result.error || 'Unable to make a code.')
              setShown({ code: result.code, expiresAt: result.expiresAt as string })
            })
          }}
        >
          {bridge.status === 'PAIRING' ? 'New pairing code' : 'Pair again'}
        </Button>
        <Button
          type='button'
          size='sm'
          variant='destructive'
          disabled={pending}
          data-remove-bridge
          onClick={() => {
            if (!window.confirm('Remove this bridge? It stops collecting jobs, its printers are removed and its waiting jobs cancelled.')) return
            run(() => removeBridge(bridge.id))
          }}
        >
          Remove
        </Button>
      </div>
      {shown ? <CodeBox code={shown.code} expiresAt={shown.expiresAt} /> : null}
      {editing ? (
        <form
          className='grid w-full gap-2 text-left sm:grid-cols-3'
          onSubmit={event => {
            event.preventDefault()
            run(() => updateBridge(bridge.id, { name, locationId, enabled }))
          }}
        >
          <input className={field} value={name} maxLength={200} aria-label='Bridge name' onChange={event => setName(event.target.value)} />
          <select className={field} value={locationId} aria-label='Location' onChange={event => setLocationId(event.target.value)}>
            {needsLocation ? <option value=''>Choose a location</option> : <option value=''>Whole company</option>}
            {locations.map(location => (
              <option key={location.id} value={location.id}>
                {location.name}
              </option>
            ))}
          </select>
          <label className='flex items-center gap-2 text-sm'>
            <input type='checkbox' checked={enabled} onChange={event => setEnabled(event.target.checked)} data-bridge-enabled /> On (collects jobs)
          </label>
          <div className='sm:col-span-3'>
            <Button type='submit' size='sm' disabled={pending} data-save-bridge>
              Save bridge
            </Button>
          </div>
        </form>
      ) : null}
    </div>
  )
}
