import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'

import AssessmentEditor from '@/components/machines/AssessmentEditor'
import { companyPersonnel, companyTimeZone, listAssessments, loadMachine, loadMachineSettings, loadSafeguards, machineRights, personnelForUser, rightsAt } from '@/lib/forgeMachineAccess'
import { MACHINE_TYPES, todayIn } from '@/lib/forgeMachineRules'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

export const metadata: Metadata = { title: 'New guarding risk assessment' }

/** Port slice 21: start a guarding risk assessment for a machine (one draft at a time; an open draft is continued instead). */
const NewAssessmentPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params
  const context = await requireTenantPermission('machines.view')
  const organizationId = context.activeOrganization.id
  const rights = await machineRights(organizationId, context.user.id, context.access)
  const machine = await loadMachine(organizationId, rights, id)

  if (!machine) notFound()
  const here = rightsAt(rights, machine.asset.location_id)

  if ((!here.assess && !here.manage) || machine.asset.retired_at) redirect('/machines/' + machine.id)

  const drafts = await listAssessments({ organizationId, machineIds: [machine.id], status: 'draft' })

  if (drafts.length) redirect('/machines/assessments/' + drafts[0].id)

  const [safeguards, settings, people, own, timeZone] = await Promise.all([
    loadSafeguards(organizationId, [machine.id]),
    loadMachineSettings(organizationId),
    companyPersonnel(organizationId),
    personnelForUser(organizationId, context.user.id),
    companyTimeZone(organizationId)
  ])

  const today = todayIn(timeZone)

  return (
    <div className='flex flex-col gap-6'>
      <div>
        <Link href={'/machines/' + machine.id} className='text-primary text-sm hover:underline'>
          ← {machine.asset.name}
        </Link>
        <h1 className='text-textPrimary mt-1 text-3xl font-bold'>New guarding risk assessment</h1>
        <p className='text-textSecondary mt-2'>
          {machine.asset.asset_number} {machine.asset.name} · {MACHINE_TYPES[machine.machine_type] || machine.machine_type}
        </p>
      </div>
      <AssessmentEditor
        machineId={machine.id}
        initial={{ assessed_on: today, assessor_personnel_id: own?.id || '', team: '', scope: '', summary: '' }}
        hazards={[]}
        safeguards={safeguards.map(guard => ({ id: guard.id, description: guard.description, hazard: guard.hazard, safeguard_type: guard.safeguard_type, performance_level: guard.performance_level }))}
        machineHazards={machine.hazards}
        mediumNeedsAction={settings.medium_residual_needs_action}
        people={people.map(person => ({ id: person.id, name: person.name }))}
        today={today}
        capas={{}}
      />
    </div>
  )
}

export default NewAssessmentPage
