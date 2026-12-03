import type { Metadata } from 'next'
import Link from 'next/link'

import { liftFormData, liftFormValues } from '@/app/(back)/cranes/lifts/data'
import CraneTabs from '@/components/cranes/CraneTabs'
import LiftPlanForm from '@/components/cranes/LiftPlanForm'
import { craneRights } from '@/lib/forgeCraneAccess'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

export const metadata: Metadata = { title: 'New lift plan' }

/** Port slice 20: start a lift plan. It saves as a draft; submit it for approval from its page. */
const NewLiftPlanPage = async ({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) => {
  const context = await requireTenantPermission('cranes.plan')
  const organizationId = context.activeOrganization.id
  const rights = await craneRights(organizationId, context.user.id, context.access)
  const data = await liftFormData(organizationId, rights)
  const query = await searchParams
  const preset = typeof query.crane === 'string' && data.cranes.some(crane => crane.id === query.crane) ? query.crane : ''

  return (
    <div className='flex flex-col gap-6'>
      <div>
        <Link href='/cranes/lifts' className='text-primary text-sm hover:underline'>
          ← Lift plans
        </Link>
        <h1 className='text-textPrimary mt-1 text-3xl font-bold'>New lift plan</h1>
        <p className='text-textSecondary mt-2'>
          Save a draft any time. A plan is submitted for approval once nothing is missing; a critical lift is approved by someone other than its planner.
        </p>
      </div>
      <CraneTabs active='lifts' canManage={Boolean(rights.manage)} />
      <LiftPlanForm
        planId={null}
        initial={{ ...liftFormValues(null), crane_id: preset, lift_date: data.today }}
        initialLines={[]}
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

export default NewLiftPlanPage
