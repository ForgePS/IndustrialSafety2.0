import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'

import ReportDamageForm from '@/components/warehouse/ReportDamageForm'
import { appPath } from '@/lib/appPath'
import { companyForklifts, loadRack, rightsAt } from '@/lib/forgeWarehouseAccess'
import { warehousePage } from '@/lib/forgeWarehouseServer'

export const metadata: Metadata = { title: 'Report rack damage' }

/** Port slice 24: report damage on a rack outside an inspection (warehouse.report, inspect or manage at its location). */
const ReportRackDamagePage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params
  const page = await warehousePage()
  const rack = await loadRack(page.organizationId, id)

  if (!rack || rack.status === 'removed') notFound()
  const here = rightsAt(page.rights, rack.location_id)

  if (!here.report && !here.inspect && !here.manage) notFound()

  return (
    <div className='flex flex-col gap-6'>
      <div>
        <p className='text-textSecondary text-sm'>
          <Link href={'/warehouse/racks/' + rack.id} className='hover:underline'>
            {rack.rack_number} {rack.label}
          </Link>
        </p>
        <h1 className='text-textPrimary mt-1 text-3xl font-bold'>Report rack damage</h1>
      </div>
      <ReportDamageForm rackId={rack.id} uploadUrl={appPath(`/warehouse/racks/${rack.id}/photos`)} doneHref={'/warehouse/racks/' + rack.id} forklifts={await companyForklifts(page.organizationId, rack.location_id)} />
    </div>
  )
}

export default ReportRackDamagePage
