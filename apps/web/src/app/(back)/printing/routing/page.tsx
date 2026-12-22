import type { Metadata } from 'next'

import { PrintingHeader, PrintingTabs } from '@/components/printing/PrintingBits'
import { GroupList, RouteCheck, RuleList } from '@/components/printing/RoutingPanel'
import { printingPage } from '@/lib/forgeLabels'
import { listLocations, listPrinters, printingDb, printingRights, reaches } from '@/lib/forgePrinting'
import { listGroups, listRules, printerName } from '@/lib/forgePrintRouting'
import { PRINT_MODULES } from '@/lib/forgeRecordLabels'

export const metadata: Metadata = { title: 'Print routing' }

/** Port slice 32d: printer groups and the rules that pick a label's printer (1.0's Print Manager routing). */
const RoutingPage = async () => {
  await printingPage()
  const who = await printingRights()

  if (!who?.manage)
    return (
      <div className='flex flex-col gap-6'>
        <PrintingHeader title='Print routing' />
        <PrintingTabs active='routing' />
        <p className='text-textSecondary text-sm'>Printer groups and routing rules are set up by people who manage printers.</p>
      </div>
    )

  const [groups, rules, printers, allLocations, { data: divisions }] = await Promise.all([
    listGroups(who.organizationId),
    listRules(who.organizationId),
    listPrinters(who.organizationId, { locations: null }),
    listLocations(who.organizationId),
    printingDb().from('divisions').select('id, name').eq('organization_id', who.organizationId).eq('is_active', true).order('name')
  ])

  const options = {
    printers: printers.map(printer => ({ id: printer.id, name: printerName(printer) + (printer.enabled ? '' : ' (not published)'), mine: reaches(who.manage, printer.location_id) })),
    locations: allLocations.map(location => ({ ...location, mine: reaches(who.manage, location.id) })),
    divisions: (divisions || []) as { id: string; name: string }[],
    modules: Object.entries(PRINT_MODULES).map(([id, name]) => ({ id, name })),
    needsLocation: who.manage.locations !== null
  }

  return (
    <div className='flex flex-col gap-6'>
      <PrintingHeader title='Print routing' description='Which printer a label goes to when people choose “Choose for me”.' />
      <PrintingTabs active='routing' />
      <RuleList rules={rules.map(rule => ({ ...rule, mine: reaches(who.manage, rule.location_id) }))} groups={groups} options={options} />
      <GroupList groups={groups.map(group => ({ ...group, mine: reaches(who.manage, group.location_id) }))} options={options} />
      <RouteCheck options={options} />
    </div>
  )
}

export default RoutingPage
