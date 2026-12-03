import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'

import { hazardFormValues } from '../../../formValues'
import HazardForm from '@/components/manufacturing/HazardForm'
import { CloseHazardButton } from '@/components/manufacturing/MfgActionButtons'
import { covers } from '@/lib/forgeManufacturingAccess'
import { todayIn } from '@/lib/forgeManufacturingRules'
import { companyTimeZone, lineMachines, loadHazard, loadLine, mfgPage } from '@/lib/forgeManufacturingServer'

export const metadata: Metadata = { title: 'Review hazard' }

/** Port slice 25: review or change a line hazard, or close it when it no longer exists (managers at the line's location). */
const EditHazardPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params
  const page = await mfgPage()
  const hazard = await loadHazard(page.organizationId, id)

  if (!hazard || hazard.status === 'closed') notFound()
  const line = await loadLine(page.organizationId, hazard.line_id)

  if (!line || line.status === 'archived' || !covers(page.rights.manage, line.location_id)) notFound()
  const [machines, timeZone] = await Promise.all([lineMachines(page.organizationId, [line.id]), companyTimeZone(page.organizationId)])
  const today = todayIn(timeZone)

  return (
    <div className='flex flex-col gap-6'>
      <div className='flex flex-wrap items-start justify-between gap-3'>
        <div>
          <p className='text-textSecondary text-sm'>
            <Link href={'/manufacturing/lines/' + line.id} className='hover:underline'>
              {line.line_number} {line.name}
            </Link>
          </p>
          <h1 className='text-textPrimary text-3xl font-bold'>Hazard {hazard.hazard_number}</h1>
          <p className='text-textSecondary mt-1 text-sm'>Saving records a review today and sets the next review date.</p>
        </div>
        <CloseHazardButton hazardId={hazard.id} lineId={line.id} />
      </div>
      <HazardForm
        lineId={line.id}
        hazardId={hazard.id}
        initial={hazardFormValues(hazard, today)}
        machines={machines.map(item => ({ asset_id: item.asset_id, label: item.asset ? `${item.asset.asset_number} ${item.asset.name}` : 'Machine', station: item.station }))}
        today={today}
      />
    </div>
  )
}

export default EditHazardPage
