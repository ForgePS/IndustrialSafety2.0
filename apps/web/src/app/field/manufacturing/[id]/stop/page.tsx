import type { Metadata } from 'next'
import { notFound } from 'next/navigation'

import { FieldNotAllowed, FieldScreenHeader } from '@/components/field/ops/FieldBits'
import { FieldReportStop } from '@/components/field/modules/ModuleForms'
import { appPath } from '@/lib/appPath'
import { fieldPage } from '@/lib/forgeField'
import { fieldLine } from '@/lib/forgeFieldModules'
import { lineMachines } from '@/lib/forgeManufacturingServer'

export const metadata: Metadata = { title: 'Report a safety stop' }

/** Field slice F8a: report a safety stop from the floor (slice 25's form and action). */
const FieldStop = async ({ params }: { params: Promise<{ id: string }> }) => {
  const session = await fieldPage()
  const found = await fieldLine(session, (await params).id)

  if (!found) notFound()
  const { line, here } = found

  if (!here.report) return <FieldNotAllowed title='Report a safety stop'>You don&apos;t have permission to report safety stops at this location.</FieldNotAllowed>

  const machines = (await lineMachines(session.organizationId, [line.id])).map(item => ({
    asset_id: item.asset_id,
    label: item.asset ? `${item.asset.asset_number} ${item.asset.name}` : 'Machine',
    station: item.station
  }))

  return (
    <div className='flex flex-col gap-4'>
      <FieldScreenHeader title='Report a safety stop' back={{ href: `/field/manufacturing/${line.id}`, label: line.name }} description='Stop the line first. If someone is hurt, get help before you fill this in.' />
      <FieldReportStop lineId={line.id} machines={machines} uploadUrl={appPath(`/manufacturing/lines/${line.id}/photos`)} />
    </div>
  )
}

export default FieldStop
