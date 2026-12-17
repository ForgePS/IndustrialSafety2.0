import type { Metadata } from 'next'

import { BridgeActions, PairBridge } from '@/components/printing/BridgePanel'
import { OnlineBadge, PrintingHeader, PrintingTabs, since } from '@/components/printing/PrintingBits'
import { printingPage } from '@/lib/forgeLabels'
import { listBridges, listLocations, listPrinters, printingRights } from '@/lib/forgePrinting'
import { bridgeOnline } from '@/lib/forgePrintingRules'

export const metadata: Metadata = { title: 'Printer bridges' }

const STATUS_TEXT: Record<string, string> = { PAIRING: 'Waiting to pair', DISABLED: 'Turned off' }

/** Port slice 32b: Forge Printer Bridge installs at the person's locations (printing.manage). */
const BridgesPage = async () => {
  await printingPage()
  const who = await printingRights()

  if (!who?.manage)
    return (
      <div className='flex flex-col gap-6'>
        <PrintingHeader title='Printer bridges' />
        <PrintingTabs active='bridges' />
        <p className='text-textSecondary text-sm'>Printer bridges are set up by people who manage printers.</p>
      </div>
    )

  const [bridges, printers, allLocations] = await Promise.all([listBridges(who.organizationId, who.manage), listPrinters(who.organizationId, who.manage), listLocations(who.organizationId)])
  const locations = who.manage.locations === null ? allLocations : allLocations.filter(location => who.manage!.locations!.includes(location.id))
  const names = new Map(allLocations.map(location => [location.id, location.name]))
  const needsLocation = who.manage.locations !== null
  const now = Date.now()

  return (
    <div className='flex flex-col gap-6'>
      <PrintingHeader
        title='Printer bridges'
        description='The Forge Printer Bridge runs on a Windows computer next to your label printers, finds them, and prints the labels sent to them.'
      />
      <PrintingTabs active='bridges' />
      <section className='flex flex-col gap-2 rounded-md border p-4'>
        <h2 className='text-lg font-semibold'>Pair a bridge</h2>
        <p className='text-textSecondary text-sm'>
          Install the Forge Printer Bridge, set its server address to this site’s address (ending in /v2), then enter the code made here.
        </p>
        <PairBridge locations={locations} needsLocation={needsLocation} />
      </section>
      {bridges.length ? (
        <div className='flex flex-col gap-3' data-bridges>
          {bridges.map(bridge => {
            const online = bridgeOnline(bridge, now)

            return (
              <article key={bridge.id} className='flex flex-wrap items-start justify-between gap-3 rounded-md border p-4' data-bridge={bridge.name}>
                <div className='flex flex-col gap-1'>
                  <div className='flex items-center gap-2'>
                    <h3 className='font-semibold'>{bridge.name}</h3>
                    <OnlineBadge online={online} label={STATUS_TEXT[bridge.status] || (online ? 'Online' : 'Offline')} />
                  </div>
                  <p className='text-textSecondary text-sm'>
                    {bridge.location_id ? names.get(bridge.location_id) || 'Location' : 'Whole company'}
                    {bridge.computer_name ? ' · ' + bridge.computer_name : ''}
                    {bridge.bridge_version ? ' · version ' + bridge.bridge_version : ''}
                  </p>
                  <p className='text-textSecondary text-xs'>
                    {bridge.status === 'PAIRING' ? 'Not paired yet.' : 'Last heard from ' + since(bridge.last_seen_at, now) + '.'}{' '}
                    {printers.filter(printer => printer.bridge_id === bridge.id).length} printers.
                  </p>
                </div>
                <BridgeActions bridge={bridge} locations={locations} needsLocation={needsLocation} />
              </article>
            )
          })}
        </div>
      ) : (
        <p className='text-textSecondary text-sm'>No bridges yet.</p>
      )}
    </div>
  )
}

export default BridgesPage
