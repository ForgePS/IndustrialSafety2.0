import type { Metadata } from 'next'
import Link from 'next/link'
import { redirect } from 'next/navigation'
import { Badge } from '@repo/ui/components/ui/badge'
import { Button } from '@repo/ui/components/ui/button'
import { Card, CardContent } from '@repo/ui/components/ui/card'

import CraneTabs from '@/components/cranes/CraneTabs'
import { craneRights, listCranes, listLiftPlans, loadCraneSettings, ownUnplacedLiftPlans, viewGrant } from '@/lib/forgeCraneAccess'
import { liftSummary } from '@/lib/forgeCraneLifts'
import { formatDate, LIFT_STATUS_LABELS } from '@/lib/forgeCraneRules'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

export const metadata: Metadata = { title: 'Lift plans' }

const isDate = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value)

/** Port slice 20: lift plans the viewer can see, filtered by status, category, crane, lift date and text. */
const LiftPlanListPage = async ({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) => {
  const context = await requireTenantPermission('cranes.view')
  const organizationId = context.activeOrganization.id
  const rights = await craneRights(organizationId, context.user.id, context.access)

  if (!viewGrant(rights)) redirect('/dashboard')

  const query = await searchParams
  const one = (key: string) => (typeof query[key] === 'string' ? (query[key] as string) : '')
  const statusFilter = one('status') in LIFT_STATUS_LABELS ? one('status') : ''
  const categoryFilter = ['standard', 'critical'].includes(one('category')) ? one('category') : ''
  const craneFilter = one('crane')
  const from = isDate(one('from')) ? one('from') : ''
  const to = isDate(one('to')) ? one('to') : ''
  const search = one('q').trim().toLowerCase()

  const grant = viewGrant(rights)

  const [listed, own, cranes, settings] = await Promise.all([
    listLiftPlans({ organizationId, rights, status: statusFilter || undefined, craneId: craneFilter || undefined }),

    // A location-scoped planner still sees the drafts they started before choosing a crane.
    grant?.locations !== null && !craneFilter ? ownUnplacedLiftPlans(organizationId, context.user.id) : Promise.resolve([]),
    listCranes({ organizationId, rights, includeRetired: true }),
    loadCraneSettings(organizationId)
  ])

  const seen = new Set(listed.map((plan: any) => plan.id))
  const plans = [...own.filter(plan => !seen.has(plan.id) && (!statusFilter || plan.status === statusFilter)), ...listed]
  const craneName = new Map(cranes.map(crane => [crane.id, `${crane.asset.asset_number} ${crane.asset.name}`.trim()]))

  const rows = plans
    .map((plan: any) => ({ plan, summary: liftSummary(plan, settings) }))
    .filter(
      ({ plan, summary }) =>
        (!categoryFilter || summary.category === categoryFilter) &&
        (!from || (plan.lift_date && plan.lift_date >= from)) &&
        (!to || (plan.lift_date && plan.lift_date <= to)) &&
        (!search || `${plan.plan_number} ${plan.title} ${plan.load_description || ''}`.toLowerCase().includes(search))
    )

  const field = 'bg-background rounded-md border px-3 py-2 text-sm'

  return (
    <div className='flex flex-col gap-6'>
      <div className='flex flex-wrap items-start justify-between gap-4'>
        <div>
          <h1 className='text-textPrimary text-3xl font-bold'>Lift plans</h1>
          <p className='text-textSecondary mt-2'>
            Each lift ties a crane, its crew and its rigging together. A lift at {settings.critical_lift_percent}% of the crane&apos;s capacity or more, or with a critical factor, is a
            critical lift and needs an approver other than its planner.
          </p>
        </div>
        {rights.plan ? (
          <Button asChild>
            <Link href='/cranes/lifts/new' data-new-lift-plan>
              New lift plan
            </Link>
          </Button>
        ) : null}
      </div>
      <CraneTabs active='lifts' canManage={Boolean(rights.manage)} />
      <form method='get' className='flex flex-wrap items-end gap-2' data-lift-filters>
        <label className='flex flex-col gap-1 text-xs font-medium'>
          Status
          <select name='status' defaultValue={statusFilter} className={field}>
            <option value=''>All</option>
            {Object.entries(LIFT_STATUS_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label className='flex flex-col gap-1 text-xs font-medium'>
          Category
          <select name='category' defaultValue={categoryFilter} className={field}>
            <option value=''>All</option>
            <option value='standard'>Standard</option>
            <option value='critical'>Critical</option>
          </select>
        </label>
        <label className='flex flex-col gap-1 text-xs font-medium'>
          Crane
          <select name='crane' defaultValue={craneFilter} className={field}>
            <option value=''>All</option>
            {cranes.map(crane => (
              <option key={crane.id} value={crane.id}>
                {craneName.get(crane.id)}
              </option>
            ))}
          </select>
        </label>
        <label className='flex flex-col gap-1 text-xs font-medium'>
          From
          <input type='date' name='from' defaultValue={from} className={field} />
        </label>
        <label className='flex flex-col gap-1 text-xs font-medium'>
          To
          <input type='date' name='to' defaultValue={to} className={field} />
        </label>
        <label className='flex flex-col gap-1 text-xs font-medium'>
          Search
          <input name='q' defaultValue={one('q')} placeholder='Number, title or load' className={field} />
        </label>
        <Button type='submit' variant='outline' size='sm'>
          Filter
        </Button>
      </form>
      {rows.length ? (
        <Card>
          <CardContent className='overflow-x-auto p-0'>
            <table className='w-full border-collapse text-sm' data-lift-list>
              <thead>
                <tr className='border-b text-left'>
                  <th className='px-4 py-2 font-semibold'>Number</th>
                  <th className='px-4 py-2 font-semibold'>Title</th>
                  <th className='px-4 py-2 font-semibold'>Crane</th>
                  <th className='px-4 py-2 font-semibold'>Lift date</th>
                  <th className='px-4 py-2 font-semibold'>Of capacity</th>
                  <th className='px-4 py-2 font-semibold'>Status</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(({ plan, summary }) => (
                  <tr key={plan.id} className='border-b last:border-0' data-lift-row={plan.plan_number}>
                    <td className='px-4 py-2'>
                      <Link href={`/cranes/lifts/${plan.id}`} className='text-primary font-medium hover:underline'>
                        {plan.plan_number}
                      </Link>
                    </td>
                    <td className='px-4 py-2'>
                      {plan.title}
                      {summary.category === 'critical' ? (
                        <Badge variant='destructive' className='ml-2' data-lift-critical>
                          Critical
                        </Badge>
                      ) : null}
                    </td>
                    <td className='px-4 py-2'>{plan.crane_id ? craneName.get(plan.crane_id) || 'Crane' : <span className='text-textSecondary'>Not chosen</span>}</td>
                    <td className='px-4 py-2'>{formatDate(plan.lift_date)}</td>
                    <td className='px-4 py-2' data-lift-row-percent={summary.percent ?? ''}>
                      {summary.percent === null ? '' : `${summary.percent}%`}
                    </td>
                    <td className='px-4 py-2'>
                      <Badge variant={plan.status === 'canceled' ? 'destructive' : plan.status === 'draft' ? 'outline' : plan.status === 'submitted' ? 'secondary' : 'default'} data-lift-row-status={plan.status}>
                        {LIFT_STATUS_LABELS[plan.status] || plan.status}
                      </Badge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </CardContent>
        </Card>
      ) : (
        <Card>
          <CardContent className='text-textSecondary p-6 text-center text-sm'>{plans.length ? 'No lift plans match.' : 'No lift plans yet.'}</CardContent>
        </Card>
      )}
    </div>
  )
}

export default LiftPlanListPage
