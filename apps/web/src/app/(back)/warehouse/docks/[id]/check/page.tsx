import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'

import DockCheckForm from '@/components/warehouse/DockCheckForm'
import { loadDock, rightsAt } from '@/lib/forgeWarehouseAccess'
import type { LevelerType, Restraint } from '@/lib/forgeWarehouseRules'
import { warehousePage } from '@/lib/forgeWarehouseServer'

export const metadata: Metadata = { title: 'Dock check' }

/** Port slice 24: the check before a trailer at this door is loaded or unloaded (warehouse.inspect at its location). */
const DockCheckPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params
  const page = await warehousePage()
  const dock = await loadDock(page.organizationId, id)

  if (!dock || dock.archived_at || !rightsAt(page.rights, dock.location_id).inspect) notFound()

  return (
    <div className='flex flex-col gap-6'>
      <div>
        <p className='text-textSecondary text-sm'>
          <Link href={'/warehouse/docks/' + dock.id} className='hover:underline'>
            Door {dock.door_number}
          </Link>
        </p>
        <h1 className='text-textPrimary mt-1 text-3xl font-bold'>Dock check</h1>
      </div>
      {dock.status === 'out_of_service' ? (
        <p className='border-error text-error rounded-md border p-3 text-sm'>This dock door is out of service. Don&apos;t work trailers here.</p>
      ) : (
        <DockCheckForm
          dockId={dock.id}
          dock={{ leveler_type: dock.leveler_type as LevelerType, restraint: dock.restraint as Restraint, has_lights: dock.has_lights, plate_capacity_lb: dock.plate_capacity_lb }}
          doneHref={'/warehouse/docks/' + dock.id}
        />
      )}
    </div>
  )
}

export default DockCheckPage
