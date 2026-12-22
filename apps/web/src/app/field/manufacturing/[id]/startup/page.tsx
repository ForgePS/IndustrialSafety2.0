import type { Metadata } from 'next'
import { notFound } from 'next/navigation'

import { FieldNotAllowed, FieldScreenHeader } from '@/components/field/ops/FieldBits'
import { ModuleBlocked } from '@/components/field/modules/ModuleBits'
import { FieldStartupCheck } from '@/components/field/modules/ModuleForms'
import { fieldPage } from '@/lib/forgeField'
import { fieldLine } from '@/lib/forgeFieldModules'
import { todayIn } from '@/lib/forgeManufacturingRules'
import { companyTimeZone, loadMfgSettings, startupCrew } from '@/lib/forgeManufacturingServer'

export const metadata: Metadata = { title: 'Startup check' }

/** Field slice F8a: the pre-shift startup check with slice 25's form and action. A held line can be checked, as on the full site. */
const FieldStartup = async ({ params }: { params: Promise<{ id: string }> }) => {
  const session = await fieldPage()
  const { organizationId } = session
  const found = await fieldLine(session, (await params).id)

  if (!found) notFound()
  const { line, here } = found

  if (!here.operate) return <FieldNotAllowed title='Startup check'>You don&apos;t have permission to do startup checks at this location.</FieldNotAllowed>
  const [timeZone, settings, people] = await Promise.all([companyTimeZone(organizationId), loadMfgSettings(organizationId), startupCrew(organizationId, line)])

  return (
    <div className='flex flex-col gap-4'>
      <FieldScreenHeader title='Startup check' back={{ href: `/field/manufacturing/${line.id}`, label: line.name }} description={`${line.line_number} · ${line.name}`} />
      {line.status === 'safety_hold' ? (
        <ModuleBlocked title='The line is on safety hold.'>
          {line.hold_reason}. A passing check releases a hold from a failed startup check; a hold from a safety stop needs a manager to release the stop.
        </ModuleBlocked>
      ) : null}
      <FieldStartupCheck lineId={line.id} shifts={line.shifts} today={todayIn(timeZone)} crew={people.crew} gaps={people.gaps} blockUntrained={settings.block_untrained_crew} />
    </div>
  )
}

export default FieldStartup
