'use client'

import { useState, useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { toast } from '@repo/ui/utils/toast'

import { archivePrinter, testPrint, updatePrinter } from '@/app/(back)/printing/printer-actions'
import type { DirectRun } from '@/lib/forgePrintRoutingRules'

import { field } from './PrintingBits'
import { useDirectPrint } from './useDirectPrint'

/** Port slice 32b: a printer's settings (publish, name, location, media, default), test print and removal. */

type Option = { id: string; name: string }

const PrinterActions = ({
  printer,
  locations,
  media,
  needsLocation,
  others,
  bluetooth
}: {
  printer: { id: string; display_name: string | null; name: string; location_id: string | null; media_profile_id: string | null; enabled: boolean; is_default: boolean; fallback_printer_id: string | null }
  locations: Option[]
  media: Option[]
  needsLocation: boolean

  /** Slice 32d: printers that can be its fallback, and its saved id when it prints over Bluetooth. */
  others: Option[]
  bluetooth: { savedId: string | null } | null
}) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [editing, setEditing] = useState(false)

  const [form, setForm] = useState({
    displayName: printer.display_name || '',
    locationId: printer.location_id || '',
    mediaProfileId: printer.media_profile_id || '',
    fallbackPrinterId: printer.fallback_printer_id || '',
    enabled: printer.enabled,
    isDefault: printer.is_default
  })

  const direct = useDirectPrint(() => router.refresh())

  const run = (work: () => Promise<{ error?: string; message?: string; direct?: DirectRun }>) =>
    startTransition(async () => {
      const result = await work()

      if (result.error) return void toast('error', result.error)
      if (result.direct) return void direct.print(result.direct)
      if (result.message) toast('success', result.message)
      setEditing(false)
      router.refresh()
    })

  return (
    <div className='flex flex-col items-end gap-2'>
      <div className='flex flex-wrap justify-end gap-2'>
        <Button type='button' size='sm' variant='outline' disabled={pending} onClick={() => setEditing(!editing)} data-edit-printer>
          {editing ? 'Close' : 'Edit'}
        </Button>
        <Button type='button' size='sm' variant='outline' disabled={pending || direct.busy || direct.paused} data-test-print onClick={async () => {
            if (bluetooth && !(await direct.connect(bluetooth.savedId))) return
            run(() => testPrint(printer.id))
          }}>
          Test print
        </Button>
        <Button
          type='button'
          size='sm'
          variant='destructive'
          disabled={pending}
          data-remove-printer
          onClick={() => {
            if (!window.confirm(bluetooth ? 'Remove this printer? Pair it again to bring it back.' : 'Remove this printer? If its bridge still sees it, it comes back unpublished.')) return
            run(() => archivePrinter(printer.id))
          }}
        >
          Remove
        </Button>
      </div>
      {direct.panel}
      {editing ? (
        <form
          className='grid w-full gap-2 text-left sm:grid-cols-3'
          onSubmit={event => {
            event.preventDefault()
            run(() => updatePrinter(printer.id, form))
          }}
        >
          <label className='flex flex-col gap-1 text-sm'>
            Display name
            <input className={field} value={form.displayName} placeholder={printer.name} maxLength={300} onChange={event => setForm({ ...form, displayName: event.target.value })} data-printer-display-name />
          </label>
          <label className='flex flex-col gap-1 text-sm'>
            Location
            <select className={field} value={form.locationId} onChange={event => setForm({ ...form, locationId: event.target.value })} data-printer-location>
              {needsLocation ? <option value=''>Choose a location</option> : <option value=''>Whole company</option>}
              {locations.map(location => (
                <option key={location.id} value={location.id}>
                  {location.name}
                </option>
              ))}
            </select>
          </label>
          <label className='flex flex-col gap-1 text-sm'>
            Loaded media
            <select className={field} value={form.mediaProfileId} onChange={event => setForm({ ...form, mediaProfileId: event.target.value })} data-printer-media>
              <option value=''>Not set</option>
              {media.map(item => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
          </label>
          <label className='flex flex-col gap-1 text-sm'>
            Fallback printer
            <select className={field} value={form.fallbackPrinterId} onChange={event => setForm({ ...form, fallbackPrinterId: event.target.value })} data-printer-fallback>
              <option value=''>None</option>
              {others.map(item => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
          </label>
          <label className='flex items-center gap-2 text-sm'>
            <input type='checkbox' checked={form.enabled} onChange={event => setForm({ ...form, enabled: event.target.checked, isDefault: event.target.checked && form.isDefault })} data-printer-enabled />
            Published (people can print to it)
          </label>
          <label className='flex items-center gap-2 text-sm'>
            <input type='checkbox' checked={form.isDefault} disabled={!form.enabled} onChange={event => setForm({ ...form, isDefault: event.target.checked })} data-printer-default />
            Default printer for its location
          </label>
          <div className='sm:col-span-3'>
            <Button type='submit' size='sm' disabled={pending} data-save-printer>
              Save printer
            </Button>
          </div>
        </form>
      ) : null}
    </div>
  )
}

export default PrinterActions
