import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'

import { hazardFormValues } from '../../../../formValues'
import HazardForm from '@/components/manufacturing/HazardForm'
import { covers } from '@/lib/forgeManufacturingAccess'
import { todayIn } from '@/lib/forgeManufacturingRules'
import { companyTimeZone, lineMachines, loadLine, mfgPage } from '@/lib/forgeManufacturingServer'

export const metadata: Metadata = { title: 'Add hazard' }

/** Port slice 25: add a hazard to a line (managers at its location). */
const NewHazardPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params
  const page = await mfgPage()
  const line = await loadLine(page.organizationId, id)

  if (!line || line.status === 'archived' || !covers(page.rights.manage, line.location_id)) notFound()
  const [machines, timeZone] = await Promise.all([lineMachines(page.organizationId, [line.id]), companyTimeZone(page.organizationId)])
  const today = todayIn(timeZone)

  return (
    <div className='flex flex-col gap-6'>
      <div>
        <p className='text-textSecondary text-sm'>
          <Link href={'/manufacturing/lines/' + line.id} className='hover:underline'>
            {line.line_number} {line.name}
          </Link>
        </p>
        <h1 className='text-textPrimary text-3xl font-bold'>Add hazard</h1>
      </div>
      <HazardForm
        lineId={line.id}
        initial={hazardFormValues(null, today)}
        machines={machines.map(item => ({ asset_id: item.asset_id, label: item.asset ? `${item.asset.asset_number} ${item.asset.name}` : 'Machine', station: item.station }))}
        today={today}
      />
    </div>
  )
}

export default NewHazardPage
