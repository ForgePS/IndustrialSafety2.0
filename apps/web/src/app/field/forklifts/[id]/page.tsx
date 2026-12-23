import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { createServiceRoleClient } from '@repo/supabase/server'

import FieldForkliftRunner from '@/components/field/FieldForkliftRunner'
import { FieldNotAllowed, FieldScreenHeader } from '@/components/field/ops/FieldBits'
import { fieldPage } from '@/lib/forgeField'
import { isFieldId } from '@/lib/forgeFieldOpsRules'
import { companyPersonnel, forkliftRights, loadCheckItems, loadForkliftSettings, loadTruck, operatorProblem, personnelForUser, rightsAt } from '@/lib/forgeForkliftAccess'
import { applicableItems, truckSummary } from '@/lib/forgeForkliftRules'

export const metadata: Metadata = { title: 'Pre-shift check' }

/**
 * Field slice F6: the pre-shift check for one forklift (1910.178(q)(7)), with slice 19's form and its recordCheck
 * action: operator authorization is checked first, and a failed critical item takes the truck out of service. Field slice F7b: it can be
 * done without a connection and is sent later; the truck is taken out of service when it arrives.
 */
const FieldForkliftCheck = async ({ params }: { params: Promise<{ id: string }> }) => {
  const session = await fieldPage()
  const { id } = await params

  if (!isFieldId(id) || !session.view.moduleRoutes.has('/forklifts')) notFound()
  const { organizationId, userId } = session
  const rights = await forkliftRights(organizationId, userId, session.access)
  const truck = await loadTruck(organizationId, rights, id)

  if (!truck) notFound()
  const here = rightsAt(rights, truck.asset.location_id)
  const back = { href: '/field/forklifts', label: 'Forklifts' }

  if (!here.check) return <FieldNotAllowed title='Pre-shift check'>You don&apos;t have permission to check forklifts at this location.</FieldNotAllowed>

  const outOfService = truck.asset.status === 'out_of_service'
  const retired = Boolean(truck.asset.retired_at) || truck.asset.status === 'retired'

  if (outOfService || retired) {
    return (
      <div className='flex flex-col gap-4'>
        <FieldScreenHeader title={truck.asset.name} back={back} />
        <div className='rounded-lg border-2 border-red-600 bg-red-50 p-4 text-red-800 dark:bg-red-950/30 dark:text-red-200' data-check-blocked>
          <p className='text-lg font-bold'>{retired ? 'This forklift is retired.' : 'OUT OF SERVICE. Do not use this forklift.'}</p>
          <p className='mt-1 text-sm'>A pre-shift check can be done once it is returned to service.</p>
        </div>
      </div>
    )
  }

  const [items, settings, own, people, meter] = await Promise.all([
    loadCheckItems(organizationId),
    loadForkliftSettings(organizationId),
    personnelForUser(organizationId, userId),
    here.manage ? companyPersonnel(organizationId) : Promise.resolve([]),
    (createServiceRoleClient() as any)
      .from('forge_asset_meter_readings')
      .select('reading')
      .eq('organization_id', organizationId)
      .eq('asset_id', truck.asset_id)
      .eq('meter_type', 'hours')
      .order('recorded_at', { ascending: false })
      .limit(1)
      .maybeSingle()
  ])

  const problem = own && settings.require_authorized_operator ? await operatorProblem(organizationId, own.id, truck.truck_class) : null

  return (
    <div className='flex flex-col gap-4'>
      <FieldScreenHeader title={`Pre-shift check: ${truck.asset.name}`} back={back} description={`${truck.asset.asset_number} · ${truckSummary(truck)}`} />
      <FieldForkliftRunner
        organizationId={organizationId}
        userId={userId}
        truckName={truck.asset.name}
        forkliftId={truck.id}
        items={applicableItems(items, truck.power_source)}
        canPick={here.manage}
        own={own ? { id: own.id, name: own.name } : null}
        operators={people.map(person => ({ id: person.id, name: person.name + (person.employeeNumber ? ` (${person.employeeNumber})` : '') }))}
        initialProblem={problem}
        criticalOutOfService={settings.critical_defect_out_of_service}
        lastHours={meter.data ? Number(meter.data.reading) : null}
      />
    </div>
  )
}

export default FieldForkliftCheck
