import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'

import ChangeoverForm from '@/components/manufacturing/ChangeoverForm'
import { rightsAt } from '@/lib/forgeManufacturingAccess'
import { todayIn } from '@/lib/forgeManufacturingRules'
import { companyTimeZone, lineMachines, loadLine, lotoForAssets, mfgPage } from '@/lib/forgeManufacturingServer'

export const metadata: Metadata = { title: 'Changeover' }

/** Port slice 25: record a product changeover (operators at the line's location). Only the line's machines' LOTO procedures are offered. */
const ChangeoverPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params
  const page = await mfgPage()
  const line = await loadLine(page.organizationId, id)

  if (!line || line.status === 'archived' || !rightsAt(page.rights, line.location_id).operate) notFound()
  const [machines, timeZone] = await Promise.all([lineMachines(page.organizationId, [line.id]), companyTimeZone(page.organizationId)])

  const loto = await lotoForAssets(
    page.organizationId,
    machines.map(item => item.asset_id)
  )

  const machineName = new Map(machines.map(item => [item.asset_id, item.asset ? `${item.asset.asset_number} ${item.asset.name}` : 'Machine']))

  return (
    <div className='flex flex-col gap-6'>
      <div>
        <p className='text-textSecondary text-sm'>
          <Link href={'/manufacturing/lines/' + line.id} className='hover:underline'>
            {line.line_number} {line.name}
          </Link>
        </p>
        <h1 className='text-textPrimary text-3xl font-bold'>Changeover</h1>
      </div>
      <ChangeoverForm
        lineId={line.id}
        today={todayIn(timeZone)}
        procedures={loto.map(item => ({ id: item.id, label: `${item.procedure_number} ${item.title} (${machineName.get(item.asset_id)}, ${item.status})` }))}
        onHold={line.status === 'safety_hold' ? line.hold_reason || 'Safety hold' : null}
      />
    </div>
  )
}

export default ChangeoverPage
