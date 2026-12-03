import type { Metadata } from 'next'
import { notFound } from 'next/navigation'

import { dockFormValues } from '../../../formValues'
import DockForm from '@/components/warehouse/DockForm'
import { companyLocations, covers, listZones, loadDock, locationsIn } from '@/lib/forgeWarehouseAccess'
import { warehousePage } from '@/lib/forgeWarehouseServer'

export const metadata: Metadata = { title: 'Edit dock door' }

/** Port slice 24: change a dock door, or take it out of service (managers at its location). */
const EditDockPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params
  const page = await warehousePage()
  const dock = await loadDock(page.organizationId, id)

  if (!dock || dock.archived_at || !covers(page.rights.manage, dock.location_id)) notFound()
  const [locations, zones] = await Promise.all([companyLocations(page.organizationId), listZones({ organizationId: page.organizationId, grant: page.rights.manage })])

  return (
    <div className='flex flex-col gap-6'>
      <h1 className='text-textPrimary text-3xl font-bold'>Edit dock door {dock.door_number}</h1>
      <DockForm dockId={dock.id} initial={dockFormValues(dock)} locations={locationsIn(page.rights.manage, locations)} zones={zones} />
    </div>
  )
}

export default EditDockPage
