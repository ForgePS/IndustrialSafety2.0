import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'

import StartupCheckForm from '@/components/manufacturing/StartupCheckForm'
import { rightsAt } from '@/lib/forgeManufacturingAccess'
import { todayIn } from '@/lib/forgeManufacturingRules'
import { companyTimeZone, loadLine, loadMfgSettings, mfgPage, startupCrew } from '@/lib/forgeManufacturingServer'

export const metadata: Metadata = { title: 'Startup check' }

/** Port slice 25: the pre-shift startup check (operators at the line's location). */
const StartupPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params
  const page = await mfgPage()
  const line = await loadLine(page.organizationId, id)

  if (!line || line.status === 'archived' || !rightsAt(page.rights, line.location_id).operate) notFound()
  const [timeZone, settings, people] = await Promise.all([companyTimeZone(page.organizationId), loadMfgSettings(page.organizationId), startupCrew(page.organizationId, line)])

  return (
    <div className='flex flex-col gap-6'>
      <div>
        <p className='text-textSecondary text-sm'>
          <Link href={'/manufacturing/lines/' + line.id} className='hover:underline'>
            {line.line_number} {line.name}
          </Link>
        </p>
        <h1 className='text-textPrimary text-3xl font-bold'>Startup check</h1>
      </div>
      {line.status === 'safety_hold' ? (
        <p className='border-error text-error rounded-md border p-3 text-sm' data-startup-hold>
          The line is on safety hold: {line.hold_reason}. A passing check releases a hold from a failed startup check; a hold from a safety stop needs a manager to release the stop.
        </p>
      ) : null}
      <StartupCheckForm
        lineId={line.id}
        shifts={line.shifts}
        today={todayIn(timeZone)}
        crew={people.crew}
        gaps={people.gaps}
        blockUntrained={settings.block_untrained_crew}
        doneHref={'/manufacturing/lines/' + line.id}
      />
    </div>
  )
}

export default StartupPage
