import type { Metadata } from 'next'
import { notFound } from 'next/navigation'

import { FieldNotAllowed, FieldScreenHeader } from '@/components/field/ops/FieldBits'
import { FieldRackDamage } from '@/components/field/modules/ModuleForms'
import { appPath } from '@/lib/appPath'
import { fieldPage } from '@/lib/forgeField'
import { fieldRack } from '@/lib/forgeFieldModules'
import { companyForklifts } from '@/lib/forgeWarehouseAccess'

export const metadata: Metadata = { title: 'Report rack damage' }

/** Field slice F8a: report rack damage with a photo from the phone (slice 24's form and action). */
const FieldReportDamage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const session = await fieldPage()
  const found = await fieldRack(session, (await params).id)

  if (!found) notFound()
  const { rack, here } = found

  if (!here.report && !here.inspect && !here.manage) return <FieldNotAllowed title='Report rack damage'>You don&apos;t have permission to report damage at this location.</FieldNotAllowed>

  return (
    <div className='flex flex-col gap-4'>
      <FieldScreenHeader title='Report rack damage' back={{ href: `/field/warehouse/racks/${rack.id}`, label: rack.label }} description={rack.rack_number} />
      <FieldRackDamage rackId={rack.id} uploadUrl={appPath(`/warehouse/racks/${rack.id}/photos`)} forklifts={await companyForklifts(session.organizationId, rack.location_id)} />
    </div>
  )
}

export default FieldReportDamage
