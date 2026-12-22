'use client'

import { useEffect, useState } from 'react'

import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { toast } from '@repo/ui/utils/toast'

import { registerBluetoothPrinter } from '@/app/(back)/printing/routing-actions'
import { bluetoothPossible, pairBrady, UNSUPPORTED, warmBrady } from '@/lib/bradyBluetooth'

import { field } from './PrintingBits'

/** Port slice 32d: pairs a Brady label printer with this browser over Bluetooth (1.0's Direct Bluetooth). */
const BluetoothPair = ({ locations, needsLocation }: { locations: { id: string; name: string }[]; needsLocation: boolean }) => {
  const router = useRouter()
  const [possible, setPossible] = useState<boolean | null>(null)
  const [locationId, setLocationId] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => setPossible(bluetoothPossible()), [])

  const pair = async () => {
    setBusy(true)

    try {
      const printer = await pairBrady()
      const result = await registerBluetoothPrinter({ ...printer, locationId })

      if (result.error) return void toast('error', result.error)
      toast('success', result.message || 'Printer paired.')
      router.refresh()
    } catch (error) {
      toast('error', error instanceof Error ? error.message : 'Unable to pair the printer.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className='flex flex-col gap-2 rounded-md border p-4' data-bluetooth-pair>
      <h2 className='text-lg font-semibold'>Pair a Brady over Bluetooth</h2>
      <p className='text-textSecondary text-sm'>For a Brady label printer with no bridge computer. Labels print from the browser of whoever is next to it.</p>
      {possible === false ? (
        <p className='text-sm' data-bluetooth-unsupported>
          {UNSUPPORTED}
        </p>
      ) : (
        <div className='flex flex-wrap items-end gap-2'>
          <label className='flex flex-col gap-1 text-sm'>
            Location
            <select className={field} value={locationId} onChange={event => setLocationId(event.target.value)} data-bluetooth-location>
              <option value=''>{needsLocation ? 'Choose a location' : 'Whole company'}</option>
              {locations.map(location => (
                <option key={location.id} value={location.id}>
                  {location.name}
                </option>
              ))}
            </select>
          </label>
          <Button
            type='button'
            size='sm'
            disabled={busy || possible === null || (needsLocation && !locationId)}
            onPointerEnter={warmBrady}
            onFocus={warmBrady}
            onClick={pair}
            data-bluetooth-pair-now
          >
            {busy ? 'Pairing…' : 'Pair printer'}
          </Button>
        </div>
      )}
    </section>
  )
}

export default BluetoothPair
