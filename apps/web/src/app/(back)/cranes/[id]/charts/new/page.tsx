import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'

import LoadChartForm from '@/components/cranes/LoadChartForm'
import { craneRights, loadCrane, loadCraneSettings, rightsAt } from '@/lib/forgeCraneAccess'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

export const metadata: Metadata = { title: 'New load chart' }

/** Port slice 20 follow-up: add a load chart to a crane. */
const NewLoadChartPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params
  const context = await requireTenantPermission('cranes.view')
  const organizationId = context.activeOrganization.id
  const rights = await craneRights(organizationId, context.user.id, context.access)
  const crane = await loadCrane(organizationId, rights, id)

  if (!crane) notFound()
  if (!rightsAt(rights, crane.asset.location_id).manage || crane.asset.retired_at) redirect('/cranes/' + crane.id)
  const settings = await loadCraneSettings(organizationId)

  return (
    <div className='flex flex-col gap-6'>
      <div>
        <Link href={'/cranes/' + crane.id} className='text-primary text-sm hover:underline'>
          ← {crane.asset.name}
        </Link>
        <h1 className='text-textPrimary mt-1 text-3xl font-bold'>New load chart</h1>
        <p className='text-textSecondary mt-2'>One chart per configuration. Copy the numbers from the manufacturer&apos;s chart for this crane.</p>
      </div>
      <LoadChartForm
        craneId={crane.id}
        chartId={null}
        crane={{ rated_capacity_lb: crane.rated_capacity_lb, max_radius_ft: crane.max_radius_ft === null ? null : Number(crane.max_radius_ft) }}
        initial={{ name: '', boom_length_ft: crane.boom_length_ft === null ? '' : String(Number(crane.boom_length_ft)), counterweight_lb: '', outriggers: '', notes: '' }}
        initialRows={[0, 1, 2].map(key => ({ key, radius_ft: '', capacity_lb: '' }))}
        interpolation={settings.chart_interpolation}
      />
    </div>
  )
}

export default NewLoadChartPage
