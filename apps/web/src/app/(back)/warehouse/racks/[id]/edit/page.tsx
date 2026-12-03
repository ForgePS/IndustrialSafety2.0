import type { Metadata } from 'next'
import { notFound } from 'next/navigation'

import { rackFormValues } from '../../../formValues'
import RackForm from '@/components/warehouse/RackForm'
import { companyLocations, covers, listZones, loadRack, loadWarehouseSettings, locationsIn } from '@/lib/forgeWarehouseAccess'
import { warehousePage } from '@/lib/forgeWarehouseServer'

export const metadata: Metadata = { title: 'Edit rack' }

/** Port slice 24: change a rack's set-up (managers at its location). */
const EditRackPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params
  const page = await warehousePage()
  const rack = await loadRack(page.organizationId, id)

  if (!rack || rack.status === 'removed' || !covers(page.rights.manage, rack.location_id)) notFound()

  const [locations, zones, settings] = await Promise.all([
    companyLocations(page.organizationId),
    listZones({ organizationId: page.organizationId, grant: page.rights.manage }),
    loadWarehouseSettings(page.organizationId)
  ])

  return (
    <div className='flex flex-col gap-6'>
      <h1 className='text-textPrimary text-3xl font-bold'>
        Edit rack {rack.rack_number}
      </h1>
      <RackForm rackId={rack.id} initial={rackFormValues(rack)} locations={locationsIn(page.rights.manage, locations)} zones={zones} settings={settings} />
    </div>
  )
}

export default EditRackPage
