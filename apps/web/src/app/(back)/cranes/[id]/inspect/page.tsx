import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'

import InspectionForm from '@/components/cranes/InspectionForm'
import { companyPersonnel, companyTimeZone, craneRights, loadCrane, loadCraneSettings, loadInspectionItems, personnelForUser, rightsAt } from '@/lib/forgeCraneAccess'
import type { InspectionKind } from '@/lib/forgeCraneRules'
import { applicableItems, craneSummary, INSPECTION_KIND_LABELS, todayIn } from '@/lib/forgeCraneRules'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

export const metadata: Metadata = { title: 'Crane inspection' }

/**
 * Port slice 20: record a crane inspection. Shift (frequent) inspections need cranes.inspect and a crane in service;
 * periodic inspections need cranes.manage and may be entered from an inspector's report up to 90 days later.
 */
const InspectPage = async ({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) => {
  const { id } = await params
  const kind: InspectionKind = (await searchParams).kind === 'periodic' ? 'periodic' : 'frequent'
  const context = await requireTenantPermission('cranes.view')
  const organizationId = context.activeOrganization.id
  const userId = context.user.id
  const rights = await craneRights(organizationId, userId, context.access)
  const crane = await loadCrane(organizationId, rights, id)

  if (!crane) notFound()
  const here = rightsAt(rights, crane.asset.location_id)

  if (kind === 'frequent' ? !here.inspect && !here.manage : !here.manage) redirect('/cranes/' + crane.id)

  const [items, settings, own, people, timeZone] = await Promise.all([
    loadInspectionItems(organizationId),
    loadCraneSettings(organizationId),
    personnelForUser(organizationId, userId),
    here.manage ? companyPersonnel(organizationId) : Promise.resolve([]),
    companyTimeZone(organizationId)
  ])

  const today = todayIn(timeZone)
  const earliest = new Date(Date.parse(today + 'T00:00:00Z') - 90 * 86400_000).toISOString().slice(0, 10)
  const outOfService = crane.asset.status === 'out_of_service'
  const retired = Boolean(crane.asset.retired_at) || crane.asset.status === 'retired'
  const blocked = retired || (kind === 'frequent' && outOfService)

  return (
    <div className='flex flex-col gap-6'>
      <div>
        <Link href={'/cranes/' + crane.id} className='text-primary text-sm hover:underline'>
          ← {crane.asset.name}
        </Link>
        <h1 className='text-textPrimary mt-1 text-3xl font-bold'>
          {INSPECTION_KIND_LABELS[kind]}: {crane.asset.name}
        </h1>
        <p className='text-textSecondary mt-2'>
          {crane.asset.asset_number} · {craneSummary(crane)}
        </p>
      </div>
      {blocked ? (
        <div className='border-error bg-error/10 text-error rounded-md border-2 p-4' data-inspection-blocked>
          <p className='text-lg font-bold'>{retired ? 'This crane is retired.' : 'OUT OF SERVICE. Do not use this crane.'}</p>
          {!retired ? <p className='mt-1 text-sm'>A shift inspection can be done once it is returned to service.</p> : null}
        </div>
      ) : (
        <InspectionForm
          craneId={crane.id}
          kind={kind}
          items={applicableItems(items, kind, crane.crane_type)}
          canPick={here.manage}
          own={own ? { id: own.id, name: own.name } : null}
          people={people.map(person => ({ id: person.id, name: person.name + (person.employeeNumber ? ` (${person.employeeNumber})` : '') }))}
          criticalOutOfService={settings.critical_defect_out_of_service}
          today={today}
          earliest={earliest}
        />
      )}
    </div>
  )
}

export default InspectPage
