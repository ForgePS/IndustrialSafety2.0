import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'

import ReportStopForm from '@/components/manufacturing/ReportStopForm'
import { appPath } from '@/lib/appPath'
import { rightsAt } from '@/lib/forgeManufacturingAccess'
import { lineMachines, loadLine, mfgPage } from '@/lib/forgeManufacturingServer'

export const metadata: Metadata = { title: 'Report a safety stop' }

/** Port slice 25: report a safety stop on a line (anyone with a manufacturing right at its location). */
const ReportStopPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params
  const page = await mfgPage()
  const line = await loadLine(page.organizationId, id)

  if (!line || line.status === 'archived' || !rightsAt(page.rights, line.location_id).report) notFound()

  const machines = (await lineMachines(page.organizationId, [line.id])).map(item => ({
    asset_id: item.asset_id,
    label: item.asset ? `${item.asset.asset_number} ${item.asset.name}` : 'Machine',
    station: item.station
  }))

  return (
    <div className='flex flex-col gap-6'>
      <div>
        <p className='text-textSecondary text-sm'>
          <Link href={'/manufacturing/lines/' + line.id} className='hover:underline'>
            {line.line_number} {line.name}
          </Link>
        </p>
        <h1 className='text-textPrimary text-3xl font-bold'>Report a safety stop</h1>
        <p className='text-textSecondary mt-2'>Stop the line first. If someone is hurt, get help before you fill this in.</p>
      </div>
      <ReportStopForm lineId={line.id} machines={machines} uploadUrl={appPath(`/manufacturing/lines/${line.id}/photos`)} doneHref='/manufacturing/stops/{id}' />
    </div>
  )
}

export default ReportStopPage
