import type { Metadata } from 'next'

import BluetoothPair from '@/components/printing/BluetoothPair'
import PrinterActions from '@/components/printing/PrinterActions'
import { OnlineBadge, PrintingHeader, PrintingTabs, since } from '@/components/printing/PrintingBits'
import { listMedia, printingPage } from '@/lib/forgeLabels'
import { listLocations, listPrinters, printingRights } from '@/lib/forgePrinting'
import { bridgeOnline, isDirectPrinter } from '@/lib/forgePrintingRules'

export const metadata: Metadata = { title: 'Printers' }

/**
 * Port slice 32b: label printers. People who print see the published printers at their locations; people who manage
 * printers also see the ones bridges found and publish them. Slice 32d: and pair a Brady over Bluetooth.
 */
const PrintersPage = async () => {
  await printingPage()
  const who = await printingRights()
  const grant = who?.manage || who?.print

  if (!who || !grant)
    return (
      <div className='flex flex-col gap-6'>
        <PrintingHeader title='Printers' />
        <PrintingTabs active='printers' />
        <p className='text-textSecondary text-sm'>You don’t print labels here.</p>
      </div>
    )

  const managing = Boolean(who.manage)
  const [printers, allLocations, media] = await Promise.all([listPrinters(who.organizationId, grant, !managing), listLocations(who.organizationId), managing ? listMedia(who.organizationId, false) : []])
  const names = new Map(allLocations.map(location => [location.id, location.name]))
  const mediaNames = new Map(media.map(item => [item.id, item.name]))
  const locations = who.manage?.locations === null ? allLocations : allLocations.filter(location => who.manage?.locations?.includes(location.id))
  const now = Date.now()
  const printerNames = new Map(printers.map(printer => [printer.id, printer.display_name || printer.name]))
  const waiting = printers.filter(printer => !printer.enabled)

  return (
    <div className='flex flex-col gap-6'>
      <PrintingHeader
        title='Printers'
        description={managing ? 'Printers your bridges found. Publish one so people at its location can print to it.' : 'The printers you can print labels to.'}
      />
      <PrintingTabs active='printers' />
      {managing ? <BluetoothPair locations={locations} needsLocation={who.manage!.locations !== null} /> : null}
      {managing && waiting.length ? (
        <p className='rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950/40 dark:text-amber-100' data-unpublished-count={waiting.length}>
          {waiting.length === 1 ? '1 printer isn’t published yet.' : waiting.length + ' printers aren’t published yet.'} Edit one and tick Published to let people print to it.
        </p>
      ) : null}
      {printers.length ? (
        <div className='flex flex-col gap-3' data-printers>
          {printers.map(printer => {
            const direct = isDirectPrinter(printer)
            const online = Boolean(printer.bridge && bridgeOnline(printer.bridge, now)) && printer.online

            return (
              <article key={printer.id} className='flex flex-wrap items-start justify-between gap-3 rounded-md border p-4' data-printer={printer.device_identifier}>
                <div className='flex flex-col gap-1'>
                  <div className='flex flex-wrap items-center gap-2'>
                    <h3 className='font-semibold'>{printer.display_name || printer.name}</h3>
                    <OnlineBadge online={direct || online} label={direct ? 'Bluetooth' : online ? (printer.ready ? 'Ready' : 'Online, not ready') : 'Offline'} />
                    {printer.enabled ? null : <span className='text-textSecondary text-xs font-medium'>Not published</span>}
                    {printer.is_default ? <span className='text-primary text-xs font-medium'>Default</span> : null}
                  </div>
                  <p className='text-textSecondary text-sm'>
                    {[printer.manufacturer, printer.model].filter(Boolean).join(' ') || printer.name} · {printer.dpi} DPI ·{' '}
                    {printer.location_id ? names.get(printer.location_id) || 'Location' : 'Whole company'}
                    {printer.bridge ? ' · via ' + printer.bridge.name : ''}
                  </p>
                  <p className='text-textSecondary text-xs'>
                    {printer.media_profile_id ? 'Loaded: ' + (mediaNames.get(printer.media_profile_id) || 'media') + '. ' : ''}
                    {printer.supply_name ? 'Supply: ' + printer.supply_name + '. ' : ''}
                    {printer.battery_percent != null ? 'Battery ' + printer.battery_percent + '%. ' : ''}
                    {printer.fallback_printer_id ? 'Fallback: ' + (printerNames.get(printer.fallback_printer_id) || 'another printer') + '. ' : ''}
                    {printer.ribbon_ok === false ? 'Ribbon problem. ' : ''}
                    {printer.media_ok === false ? 'Media problem. ' : ''}
                    {direct ? 'Paired' : 'Last seen'} {since(printer.last_seen_at, now)}.
                  </p>
                </div>
                {managing ? (
                  <PrinterActions
                    printer={printer}
                    locations={locations}
                    media={media.map(item => ({ id: item.id, name: item.name }))}
                    needsLocation={who.manage!.locations !== null}
                    others={printers.filter(item => item.id !== printer.id).map(item => ({ id: item.id, name: item.display_name || item.name }))}
                    bluetooth={direct ? { savedId: printer.bluetooth_saved_id } : null}
                  />
                ) : null}
              </article>
            )
          })}
        </div>
      ) : (
        <p className='text-textSecondary text-sm'>
          {managing ? 'No printers yet. Pair a bridge on the Bridges tab and the printers it finds appear here, or pair a Brady over Bluetooth.' : 'No printers are published at your locations yet.'}
        </p>
      )}
    </div>
  )
}

export default PrintersPage
