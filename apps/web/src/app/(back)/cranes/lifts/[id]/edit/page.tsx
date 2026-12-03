import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'

import { liftFormData, liftFormLines, liftFormValues } from '@/app/(back)/cranes/lifts/data'
import CraneTabs from '@/components/cranes/CraneTabs'
import LiftPlanForm from '@/components/cranes/LiftPlanForm'
import { craneRights, loadLiftPlan, loadLiftPlanRigging } from '@/lib/forgeCraneAccess'
import { liftPlanRights } from '@/lib/forgeCraneLifts'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

export const metadata: Metadata = { title: 'Edit lift plan' }

/** Port slice 20: change a draft lift plan. */
const EditLiftPlanPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params
  const context = await requireTenantPermission('cranes.plan')
  const organizationId = context.activeOrganization.id
  const rights = await craneRights(organizationId, context.user.id, context.access)
  const plan = await loadLiftPlan(organizationId, rights, id)

  if (!plan || !liftPlanRights(rights, plan).canPlan) notFound()
  if (plan.status !== 'draft') redirect(`/cranes/lifts/${plan.id}`)

  const lines = await loadLiftPlanRigging(organizationId, plan.id)

  const data = await liftFormData(organizationId, rights, {
    craneId: plan.crane_id,
    riggingIds: lines.map(line => line.rigging_item_id),
    chartIds: [plan.load_chart_id, plan.secondary_load_chart_id]
  })

  return (
    <div className='flex flex-col gap-6'>
      <div>
        <Link href={`/cranes/lifts/${plan.id}`} className='text-primary text-sm hover:underline'>
          ← {plan.plan_number}
        </Link>
        <h1 className='text-textPrimary mt-1 text-3xl font-bold'>Edit {plan.plan_number}</h1>
        {plan.return_reason ? (
          <p className='border-warning text-warning mt-2 rounded-md border p-3 text-sm' data-lift-returned>
            Sent back: {plan.return_reason}
          </p>
        ) : null}
      </div>
      <CraneTabs active='lifts' canManage={Boolean(rights.manage)} />
      <LiftPlanForm
        planId={plan.id}
        initial={liftFormValues(plan)}
        initialLines={liftFormLines(lines)}
        cranes={data.cranes}
        secondaryCranes={data.secondaryCranes}
        charts={data.charts}
        rigging={data.rigging}
        people={data.people}
        crew={data.crew}
        settings={data.settings}
        today={data.today}
      />
    </div>
  )
}

export default EditLiftPlanPage
