import type { Metadata } from 'next'

import { PrintingHeader, PrintingTabs } from '@/components/printing/PrintingBits'
import SupplyPanel from '@/components/printing/SupplyPanel'
import { companyMembers } from '@/lib/forgeEnvironmental'
import { printingPage } from '@/lib/forgeLabels'
import { listPrinters, printingDb, printingRights, reaches } from '@/lib/forgePrinting'
import { printerName } from '@/lib/forgePrintRouting'

export const metadata: Metadata = { title: 'Print supplies' }

/**
 * Port slice 32d: labels, ribbons and other printer supplies, counted down as labels print (1.0's Print Manager
 * supplies). People who manage printers keep them; people told about a supply can see it.
 */
const SuppliesPage = async () => {
  await printingPage()
  const who = await printingRights()

  if (!who) return null

  const { data, error } = await printingDb()
    .from('forge_print_supplies')
    .select(
      'id, name, supply_type, sku, unit, starting_quantity, estimated_remaining, units_consumed, warning_threshold, critical_threshold, alert_level, alert_user_ids, enabled, all_printers, printer_id, last_replaced_at, forge_printers(name, display_name, location_id)'
    )
    .eq('organization_id', who.organizationId)
    .order('name')

  if (error) throw new Error('Unable to load print supplies.')

  const supplies = (data || [])
    .map(({ forge_printers: printer, ...row }: any) => ({ ...row, printerName: printer ? printerName(printer) : null, mine: reaches(who.manage, printer?.location_id) }))
    .filter((row: any) => row.mine || row.alert_user_ids.includes(who.userId))

  const [printers, members] = who.manage ? await Promise.all([listPrinters(who.organizationId, who.manage), companyMembers(who.organizationId)]) : [[], []]

  return (
    <div className='flex flex-col gap-6'>
      <PrintingHeader title='Print supplies' description='An estimate of what is left in each printer. It counts down as labels print and tells people when it gets low.' />
      <PrintingTabs active='supplies' />
      <SupplyPanel
        supplies={supplies}
        printers={printers.map(printer => ({ id: printer.id, name: printerName(printer) }))}
        members={members}
        canManage={Boolean(who.manage)}
        wholeCompany={who.manage?.locations === null}
      />
    </div>
  )
}

export default SuppliesPage
