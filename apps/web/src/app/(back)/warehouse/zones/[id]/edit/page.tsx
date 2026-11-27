import type { Metadata } from 'next'
import { notFound } from 'next/navigation'

import { zoneFormValues } from '../../../formValues'
import ZoneForm from '@/components/warehouse/ZoneForm'
import { companyLocations, covers, loadWarehouseSettings, loadZone, locationsIn } from '@/lib/forgeWarehouseAccess'
import { warehousePage } from '@/lib/forgeWarehouseServer'

export const metadata: Metadata = { title: 'Edit zone' }

/** Port slice 24: change a zone (managers at its location). */
const EditZonePage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params
  const page = await warehousePage()
  const zone = await loadZone(page.organizationId, id)

  if (!zone || zone.archived_at || !covers(page.rights.manage, zone.location_id)) notFound()
  const [locations, settings] = await Promise.all([companyLocations(page.organizationId), loadWarehouseSettings(page.organizationId)])

  return (
    <div className='flex flex-col gap-6'>
      <h1 className='text-textPrimary text-3xl font-bold'>Edit zone {zone.name}</h1>
      <ZoneForm zoneId={zone.id} initial={zoneFormValues(zone)} locations={locationsIn(page.rights.manage, locations)} settings={settings} />
    </div>
  )
}

export default EditZonePage
