'use client'

import { useEffect, useState } from 'react'

import type { RoutePreview } from '@/app/(back)/printing/record-label-actions'
import { previewRoute } from '@/app/(back)/printing/record-label-actions'
import { UNSUPPORTED, bluetoothPossible, warmBrady } from '@/lib/bradyBluetooth'
import type { Destinations } from '@/lib/forgePrintRouting'

import { field } from './PrintingBits'

/**
 * Port slice 32d: the printer choice on a print form: routing's choice, a printer, a group, or this computer's print
 * dialog. It shows the printer the label ends up at before it is sent, and offers the fallback when that printer can't
 * print now.
 */

export const BROWSER = 'browser'
export const AUTO = 'auto'

type Context = { module?: string; recordType?: string; locationId?: string | null; divisionId?: string | null }

/** The choice to open with: the last one if it is still offered, then routing, then the default or first printer. */
export const firstTarget = (places: Destinations, last: string | null) => {
  const offered = [...(places.hasRules ? [AUTO] : []), ...places.printers.map(printer => printer.id), ...places.groups.map(group => 'group:' + group.id)]

  if (last && offered.includes(last)) return last

  return places.hasRules ? AUTO : (places.printers.find(printer => printer.isDefault) || places.printers[0])?.id || BROWSER
}

export const useDestination = (places: Destinations | null, context: Context, initial = BROWSER) => {
  const [target, setTarget] = useState(initial)
  const [accepted, setAccepted] = useState(false)
  const [route, setRoute] = useState<RoutePreview | null>(null)
  const [again, setAgain] = useState(0)
  const { module, recordType, locationId, divisionId } = context

  useEffect(() => {
    setRoute(null)
    if (!places || target === BROWSER) return
    let live = true

    previewRoute({ target, module, recordType, locationId, divisionId, acceptFallback: accepted })
      .catch(() => ({ ok: false as const, error: 'Unable to check the printer. Try again.' }))
      .then(result => {
        if (!live) return
        setRoute(result)
        if (result.ok && result.direct) warmBrady()
      })

    return () => {
      live = false
    }
  }, [places, target, module, recordType, locationId, divisionId, accepted, again])

  const ready = route?.ok ? route : null
  const toPrinter = target !== BROWSER
  const blocked = ready?.direct && !bluetoothPossible() ? UNSUPPORTED : null

  const choose = (value: string) => {
    setAccepted(false)
    setTarget(value)
  }

  const picker = places ? (
    <div className='flex flex-col gap-1'>
      <label className='flex flex-col gap-1 text-sm font-medium'>
        Printer
        <select className={field} value={target} onChange={event => choose(event.target.value)} data-print-target>
          {places.hasRules ? <option value={AUTO}>Choose for me (routing rules)</option> : null}
          {places.printers.map(printer => (
            <option key={printer.id} value={printer.id}>
              {printer.name}
              {printer.direct ? ' (Bluetooth)' : ''}
              {printer.isDefault ? ' (default)' : ''}
            </option>
          ))}
          {places.groups.map(group => (
            <option key={group.id} value={'group:' + group.id}>
              {group.name} (group)
            </option>
          ))}
          <option value={BROWSER}>This computer’s print dialog</option>
        </select>
      </label>
      {toPrinter && !route ? <p className='text-textSecondary text-xs'>Checking the printer…</p> : null}
      {route && !route.ok ? <p className='text-destructive text-xs' data-route-error>{route.error}</p> : null}
      {ready?.reason ? (
        <p className='text-textSecondary text-xs' data-route={ready.printerId}>
          Goes to {ready.printerName}. {ready.reason}
        </p>
      ) : null}
      {ready?.note ? <p className='text-xs text-amber-700 dark:text-amber-300'>{ready.note}</p> : null}
      {blocked ? <p className='text-destructive text-xs'>{blocked}</p> : null}
      {ready?.direct && !blocked ? <p className='text-textSecondary text-xs'>Prints from this device over Bluetooth. Keep this page open until it’s done.</p> : null}
      {ready?.offer || accepted ? (
        <label className='flex items-center gap-2 text-sm'>
          <input type='checkbox' checked={accepted} onChange={event => setAccepted(event.target.checked)} data-accept-fallback />
          {ready?.offer ? `Print to ${ready.offer.name} instead` : 'Print to the fallback printer instead'}
        </label>
      ) : null}
    </div>
  ) : null

  return {
    target,
    setTarget: choose,
    toPrinter,
    route: ready,
    ready: !toPrinter || Boolean(ready && !blocked),
    recheck: () => setAgain(count => count + 1),
    fields: { target, acceptFallback: accepted, expectedPrinterId: ready?.printerId },
    picker
  }
}
