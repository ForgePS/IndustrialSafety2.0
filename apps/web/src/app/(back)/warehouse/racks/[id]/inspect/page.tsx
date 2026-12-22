import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'

import RackInspectionForm from '@/components/warehouse/RackInspectionForm'
import { RackStatusBadge } from '@/components/warehouse/WarehouseBadges'
import { appPath } from '@/lib/appPath'
import { companyForklifts, companyTimeZone, loadRack, rightsAt } from '@/lib/forgeWarehouseAccess'
import { todayIn } from '@/lib/forgeWarehouseRules'
import { warehousePage } from '@/lib/forgeWarehouseServer'

export const metadata: Metadata = { title: 'Inspect rack' }

/** Port slice 24: record an internal or expert rack inspection (warehouse.inspect or manage at the rack's location). */
const InspectRackPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params
  const page = await warehousePage()
  const rack = await loadRack(page.organizationId, id)

  if (!rack || rack.status === 'removed') notFound()
  const here = rightsAt(page.rights, rack.location_id)

  if (!here.inspect && !here.manage) notFound()
  const today = todayIn(await companyTimeZone(page.organizationId))

  return (
    <div className='flex flex-col gap-6'>
      <div>
        <p className='text-textSecondary text-sm'>
          <Link href={'/warehouse/racks/' + rack.id} className='hover:underline'>
            {rack.rack_number} {rack.label}
          </Link>
        </p>
        <h1 className='text-textPrimary mt-1 flex items-center gap-3 text-3xl font-bold'>
          Inspect rack <RackStatusBadge status={rack.status} />
        </h1>
        <p className='text-textSecondary mt-2 text-sm'>
          Grade each piece of damage by the SEMA / RMI limits: green is recorded and rechecked, amber is repaired within the set window, red means offload and isolate now.
        </p>
      </div>
      <RackInspectionForm
        rackId={rack.id}
        today={today}
        uploadUrl={appPath(`/warehouse/racks/${rack.id}/photos`)}
        doneHref={'/warehouse/racks/' + rack.id}
        forklifts={await companyForklifts(page.organizationId, rack.location_id)}
      />
    </div>
  )
}

export default InspectRackPage
