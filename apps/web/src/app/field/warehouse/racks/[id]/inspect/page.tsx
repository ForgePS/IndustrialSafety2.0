import type { Metadata } from 'next'
import { notFound } from 'next/navigation'

import { FieldNotAllowed, FieldScreenHeader } from '@/components/field/ops/FieldBits'
import { FieldRackInspection } from '@/components/field/modules/ModuleForms'
import { appPath } from '@/lib/appPath'
import { fieldPage } from '@/lib/forgeField'
import { fieldRack } from '@/lib/forgeFieldModules'
import { companyForklifts, companyTimeZone } from '@/lib/forgeWarehouseAccess'
import { todayIn } from '@/lib/forgeWarehouseRules'

export const metadata: Metadata = { title: 'Inspect rack' }

/** Field slice F8a: a rack inspection with slice 24's form and action. A rack out of service can still be inspected, as on the full site. */
const FieldInspectRack = async ({ params }: { params: Promise<{ id: string }> }) => {
  const session = await fieldPage()
  const found = await fieldRack(session, (await params).id)

  if (!found) notFound()
  const { rack, here } = found

  if (!here.inspect && !here.manage) return <FieldNotAllowed title='Inspect rack'>You don&apos;t have permission to inspect racks at this location.</FieldNotAllowed>
  const [timeZone, forklifts] = await Promise.all([companyTimeZone(session.organizationId), companyForklifts(session.organizationId, rack.location_id)])

  return (
    <div className='flex flex-col gap-4'>
      <FieldScreenHeader
        title='Inspect rack'
        back={{ href: `/field/warehouse/racks/${rack.id}`, label: rack.label }}
        description={`${rack.rack_number} · Green is recorded, amber restricts the rack until it is repaired, red means offload and isolate now.`}
      />
      <FieldRackInspection rackId={rack.id} today={todayIn(timeZone)} uploadUrl={appPath(`/warehouse/racks/${rack.id}/photos`)} forklifts={forklifts} />
    </div>
  )
}

export default FieldInspectRack
