import type { Metadata } from 'next'
import { notFound } from 'next/navigation'

import { FieldNotAllowed, FieldScreenHeader } from '@/components/field/ops/FieldBits'
import { ModuleBlocked } from '@/components/field/modules/ModuleBits'
import { FieldCraneInspection } from '@/components/field/modules/ModuleForms'
import { companyPersonnel, companyTimeZone, loadCrane, loadCraneSettings, loadInspectionItems, personnelForUser, rightsAt } from '@/lib/forgeCraneAccess'
import { applicableItems, craneSummary, todayIn } from '@/lib/forgeCraneRules'
import { fieldPage } from '@/lib/forgeField'
import { fieldCraneRights } from '@/lib/forgeFieldModules'

export const metadata: Metadata = { title: 'Crane shift inspection' }

/** Field slice F8a: the shift (frequent) inspection with slice 20's form and action. Periodic inspections stay on the full site. */
const FieldCraneInspect = async ({ params }: { params: Promise<{ id: string }> }) => {
  const session = await fieldPage()
  const { organizationId, userId } = session
  const rights = await fieldCraneRights(session)
  const crane = rights ? await loadCrane(organizationId, rights, (await params).id) : null

  if (!rights || !crane) notFound()
  const here = rightsAt(rights, crane.asset.location_id)

  if (!here.inspect && !here.manage) return <FieldNotAllowed title='Shift inspection'>You don&apos;t have permission to inspect cranes at this location.</FieldNotAllowed>
  const back = { href: `/field/cranes/${crane.id}`, label: crane.asset.name }
  const retired = Boolean(crane.asset.retired_at) || crane.asset.status === 'retired'

  if (retired || crane.asset.status === 'out_of_service') {
    return (
      <div className='flex flex-col gap-4'>
        <FieldScreenHeader title='Shift inspection' back={back} />
        <ModuleBlocked title={retired ? 'This crane is retired.' : 'OUT OF SERVICE. Do not use this crane.'}>{retired ? null : 'A shift inspection can be done once it is returned to service.'}</ModuleBlocked>
      </div>
    )
  }

  const [items, settings, own, people, timeZone] = await Promise.all([
    loadInspectionItems(organizationId),
    loadCraneSettings(organizationId),
    personnelForUser(organizationId, userId),
    here.manage ? companyPersonnel(organizationId) : Promise.resolve([]),
    companyTimeZone(organizationId)
  ])

  const today = todayIn(timeZone)

  return (
    <div className='flex flex-col gap-4'>
      <FieldScreenHeader title={`Shift inspection: ${crane.asset.name}`} back={back} description={`${crane.asset.asset_number} · ${craneSummary(crane)}`} />
      <FieldCraneInspection
        craneId={crane.id}
        items={applicableItems(items, 'frequent', crane.crane_type)}
        canPick={here.manage}
        own={own ? { id: own.id, name: own.name } : null}
        people={people.map(person => ({ id: person.id, name: person.name + (person.employeeNumber ? ` (${person.employeeNumber})` : '') }))}
        criticalOutOfService={settings.critical_defect_out_of_service}
        today={today}
        earliest={today}
      />
    </div>
  )
}

export default FieldCraneInspect
