import type { Metadata } from 'next'
import { notFound } from 'next/navigation'

import { FieldNotAllowed, FieldScreenHeader } from '@/components/field/ops/FieldBits'
import { ModuleBlocked } from '@/components/field/modules/ModuleBits'
import { FieldChangeover } from '@/components/field/modules/ModuleForms'
import { fieldPage } from '@/lib/forgeField'
import { fieldLine } from '@/lib/forgeFieldModules'
import { todayIn } from '@/lib/forgeManufacturingRules'
import { companyTimeZone, lineMachines, lotoForAssets } from '@/lib/forgeManufacturingServer'

export const metadata: Metadata = { title: 'Changeover' }

/** Field slice F8a: record a product changeover (slice 25's form and action). Refused while the line is held. */
const FieldChangeoverPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const session = await fieldPage()
  const { organizationId } = session
  const found = await fieldLine(session, (await params).id)

  if (!found) notFound()
  const { line, here } = found

  if (!here.operate) return <FieldNotAllowed title='Changeover'>You don&apos;t have permission to record changeovers at this location.</FieldNotAllowed>
  const header = <FieldScreenHeader title='Changeover' back={{ href: `/field/manufacturing/${line.id}`, label: line.name }} description={`${line.line_number} · ${line.name}`} />

  if (line.status === 'safety_hold') {
    return (
      <div className='flex flex-col gap-4'>
        {header}
        <ModuleBlocked title='The line is on safety hold.'>{line.hold_reason}</ModuleBlocked>
      </div>
    )
  }

  const [machines, timeZone] = await Promise.all([lineMachines(organizationId, [line.id]), companyTimeZone(organizationId)])

  const loto = await lotoForAssets(
    organizationId,
    machines.map(item => item.asset_id)
  )

  const machineName = new Map(machines.map(item => [item.asset_id, item.asset ? `${item.asset.asset_number} ${item.asset.name}` : 'Machine']))

  return (
    <div className='flex flex-col gap-4'>
      {header}
      <FieldChangeover
        lineId={line.id}
        today={todayIn(timeZone)}
        procedures={loto.map(item => ({ id: item.id, label: `${item.procedure_number} ${item.title} (${machineName.get(item.asset_id)}, ${item.status})` }))}
        onHold={null}
      />
    </div>
  )
}

export default FieldChangeoverPage
