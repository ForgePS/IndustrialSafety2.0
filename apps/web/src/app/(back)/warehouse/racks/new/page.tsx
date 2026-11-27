import type { Metadata } from 'next'
import { redirect } from 'next/navigation'

import { rackFormValues } from '../../formValues'
import RackForm from '@/components/warehouse/RackForm'
import { companyLocations, listZones, loadWarehouseSettings, locationsIn } from '@/lib/forgeWarehouseAccess'
import { isUuid } from '@/lib/forgeWarehouseRules'
import { warehousePage } from '@/lib/forgeWarehouseServer'

export const metadata: Metadata = { title: 'Add rack' }

/** Port slice 24: add a rack at a location the person manages. */
const NewRackPage = async ({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) => {
  const params = await searchParams
  const page = await warehousePage()

  if (!page.rights.manage) redirect('/warehouse/racks')

  const [locations, zones, settings] = await Promise.all([
    companyLocations(page.organizationId),
    listZones({ organizationId: page.organizationId, grant: page.rights.manage }),
    loadWarehouseSettings(page.organizationId)
  ])

  const managed = locationsIn(page.rights.manage, locations)
  const location = typeof params.location === 'string' && isUuid(params.location) && managed.some(item => item.id === params.location) ? params.location : managed.length === 1 ? managed[0].id : ''

  return (
    <div className='flex flex-col gap-6'>
      <h1 className='text-textPrimary text-3xl font-bold'>Add rack</h1>
      <RackForm initial={rackFormValues(null, location)} locations={managed} zones={zones} settings={settings} />
    </div>
  )
}

export default NewRackPage
