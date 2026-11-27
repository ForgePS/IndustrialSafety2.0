import type { Metadata } from 'next'
import { redirect } from 'next/navigation'

import { zoneFormValues } from '../../formValues'
import ZoneForm from '@/components/warehouse/ZoneForm'
import { companyLocations, loadWarehouseSettings, locationsIn } from '@/lib/forgeWarehouseAccess'
import { isUuid } from '@/lib/forgeWarehouseRules'
import { warehousePage } from '@/lib/forgeWarehouseServer'

export const metadata: Metadata = { title: 'Add zone' }

/** Port slice 24: add a zone at a location the person manages. */
const NewZonePage = async ({ searchParams }: { searchParams: Promise<{ location?: string }> }) => {
  const { location } = await searchParams
  const page = await warehousePage()

  if (!page.rights.manage) redirect('/warehouse/zones')
  const [locations, settings] = await Promise.all([companyLocations(page.organizationId), loadWarehouseSettings(page.organizationId)])
  const managed = locationsIn(page.rights.manage, locations)
  const chosen = isUuid(location) && managed.some(item => item.id === location) ? location : managed.length === 1 ? managed[0].id : ''

  return (
    <div className='flex flex-col gap-6'>
      <h1 className='text-textPrimary text-3xl font-bold'>Add zone</h1>
      <ZoneForm initial={zoneFormValues(null, chosen)} locations={managed} settings={settings} />
    </div>
  )
}

export default NewZonePage
