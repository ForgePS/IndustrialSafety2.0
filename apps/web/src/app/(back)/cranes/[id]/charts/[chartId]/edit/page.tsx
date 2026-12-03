import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'

import LoadChartForm from '@/components/cranes/LoadChartForm'
import { craneRights, loadCrane, loadCraneChart, loadCraneSettings, rightsAt } from '@/lib/forgeCraneAccess'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

export const metadata: Metadata = { title: 'Edit load chart' }

const decimal = (value: unknown) => (value === null || value === undefined ? '' : String(Number(value)))

/** Port slice 20 follow-up: change a crane's load chart (not while a submitted or approved plan relies on it). */
const EditLoadChartPage = async ({ params }: { params: Promise<{ id: string; chartId: string }> }) => {
  const { id, chartId } = await params
  const context = await requireTenantPermission('cranes.view')
  const organizationId = context.activeOrganization.id
  const rights = await craneRights(organizationId, context.user.id, context.access)
  const crane = await loadCrane(organizationId, rights, id)

  if (!crane) notFound()
  const chart = await loadCraneChart(organizationId, chartId)

  if (!chart || chart.crane_id !== crane.id) notFound()
  if (!rightsAt(rights, crane.asset.location_id).manage || crane.asset.retired_at || chart.archived_at) redirect('/cranes/' + crane.id)
  const settings = await loadCraneSettings(organizationId)

  return (
    <div className='flex flex-col gap-6'>
      <div>
        <Link href={'/cranes/' + crane.id} className='text-primary text-sm hover:underline'>
          ← {crane.asset.name}
        </Link>
        <h1 className='text-textPrimary mt-1 text-3xl font-bold'>Edit load chart</h1>
        <p className='text-textSecondary mt-2'>{chart.name}</p>
      </div>
      <LoadChartForm
        craneId={crane.id}
        chartId={chart.id}
        crane={{ rated_capacity_lb: crane.rated_capacity_lb, max_radius_ft: crane.max_radius_ft === null ? null : Number(crane.max_radius_ft) }}
        initial={{ name: chart.name, boom_length_ft: decimal(chart.boom_length_ft), counterweight_lb: decimal(chart.counterweight_lb), outriggers: chart.outriggers || '', notes: chart.notes || '' }}
        initialRows={chart.points.map((point, key) => ({ key, radius_ft: String(point.radius_ft), capacity_lb: String(point.capacity_lb) }))}
        initialDeductions={(chart.deductions || []).map((item, index) => ({ key: 500 + index, label: item.label, weight_lb: String(item.weight_lb) }))}
        interpolation={settings.chart_interpolation}
      />
    </div>
  )
}

export default EditLoadChartPage
