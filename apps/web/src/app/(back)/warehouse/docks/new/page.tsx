import type { Metadata } from 'next'
import { redirect } from 'next/navigation'

import { dockFormValues } from '../../formValues'
import DockForm from '@/components/warehouse/DockForm'
import { companyLocations, listZones, locationsIn } from '@/lib/forgeWarehouseAccess'
import { warehousePage } from '@/lib/forgeWarehouseServer'

export const metadata: Metadata = { title: 'Add dock door' }

/** Port slice 24: add a dock door at a location the person manages. */
const NewDockPage = async () => {
  const page = await warehousePage()

  if (!page.rights.manage) redirect('/warehouse/docks')
  const [locations, zones] = await Promise.all([companyLocations(page.organizationId), listZones({ organizationId: page.organizationId, grant: page.rights.manage })])
  const managed = locationsIn(page.rights.manage, locations)

  return (
    <div className='flex flex-col gap-6'>
      <h1 className='text-textPrimary text-3xl font-bold'>Add dock door</h1>
      <DockForm initial={dockFormValues(null, managed.length === 1 ? managed[0].id : '')} locations={managed} zones={zones} />
    </div>
  )
}

export default NewDockPage
