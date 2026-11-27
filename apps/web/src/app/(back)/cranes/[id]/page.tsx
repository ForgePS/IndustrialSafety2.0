import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { Badge } from '@repo/ui/components/ui/badge'
import { Button } from '@repo/ui/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@repo/ui/components/ui/card'

import { CraneActionButtons, CraneDefectCloseButton } from '@/components/cranes/CraneActionButtons'
import CraneIncidentLinks from '@/components/cranes/CraneIncidentLinks'
import CraneStatusBadge, { DueBadge } from '@/components/cranes/CraneStatusBadge'
import CraneTabs from '@/components/cranes/CraneTabs'
import { LoadChartArchiveButton } from '@/components/cranes/LoadChartForm'
import { Detail } from '@/components/permits/PermitDetails'
import { formatWhen } from '@/components/permits/format'
import {
  companyTimeZone,
  craneRights,
  latestStatusChanges,
  listCraneDefects,
  listInspections,
  loadActivity,
  loadCrane,
  loadCraneCharts,
  loadCraneSettings,
  locationNames,
  rightsAt,
  userNameMap
} from '@/lib/forgeCraneAccess'
import { CONTROL_TYPES, CRANE_GROUP_LABELS, CRANE_TYPES, craneGroup, craneSummary, DEFECT_STATUS_LABELS, formatDate, chartDeductionsTotal, formatLb, inspectedToday, inspectionDue, INSPECTION_KIND_LABELS, todayIn } from '@/lib/forgeCraneRules'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

export const metadata: Metadata = { title: 'Crane' }

const num = (value: unknown, unit: string) => (value === null || value === undefined ? '' : `${Number(value).toLocaleString('en-US')} ${unit}`)

/** Port slice 20: one crane: profile, status, periodic standing, open defects, recent inspections, incidents and history. */
const CranePage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params
  const context = await requireTenantPermission('cranes.view')
  const organizationId = context.activeOrganization.id
  const rights = await craneRights(organizationId, context.user.id, context.access)
  const crane = await loadCrane(organizationId, rights, id)

  if (!crane) notFound()

  const here = rightsAt(rights, crane.asset.location_id)
  const { asset } = crane

  const [timeZone, locations, defects, inspections, activity, changes, settings, charts] = await Promise.all([
    companyTimeZone(organizationId),
    locationNames(organizationId),
    listCraneDefects({ organizationId, craneIds: [crane.id] }),
    listInspections({ organizationId, craneId: crane.id, limit: 20 }),
    loadActivity({ craneId: crane.id }),
    latestStatusChanges(organizationId, [crane.asset_id]),
    loadCraneSettings(organizationId),
    loadCraneCharts(organizationId, [crane.id], { includeArchived: true })
  ])

  const users = await userNameMap([...activity.map(row => row.actor_user_id), ...defects.map(row => row.resolved_by)])
  const open = defects.filter(defect => defect.status === 'open').sort((a, b) => Number(b.critical) - Number(a.critical))
  const closed = defects.filter(defect => defect.status !== 'open').slice(0, 10)
  const openCritical = open.filter(defect => defect.critical).length
  const change = changes.get(crane.asset_id)
  const outOfService = asset.status === 'out_of_service'
  const retired = Boolean(asset.retired_at) || asset.status === 'retired'
  const today = todayIn(timeZone)
  const due = inspectionDue(crane.periodic_inspected_on, settings.periodic_months, today, settings.expiry_notice_days)
  const lastShift = inspections.find(row => row.kind === 'frequent')
  const shiftToday = inspectedToday(lastShift?.performed_at, timeZone)
  const currentCharts = charts.filter(chart => !chart.archived_at)
  const archivedCharts = charts.filter(chart => chart.archived_at)

  const chartCard = (chart: (typeof charts)[number]) => (
    <div key={chart.id} className='flex flex-col gap-2 rounded-md border p-3' data-load-chart={chart.name} data-load-chart-archived={chart.archived_at ? 'yes' : 'no'}>
      <div className='flex flex-wrap items-start justify-between gap-2'>
        <div>
          <p className='font-semibold'>
            {chart.name}
            {chart.archived_at ? (
              <Badge size='sm' variant='outline' className='ml-2'>
                Archived
              </Badge>
            ) : null}
          </p>
          <p className='text-textSecondary text-xs' data-load-chart-config>
            {[
              chart.boom_length_ft !== null ? `${chart.boom_length_ft} ft boom` : null,
              chart.counterweight_lb !== null ? `${formatLb(chart.counterweight_lb)} counterweight` : null,
              chart.outriggers ? `outriggers: ${chart.outriggers}` : null
            ]
              .filter(Boolean)
              .join(' · ') || 'No configuration details'}
          </p>
        </div>
        {here.manage && !retired ? (
          <div className='flex gap-2'>
            {!chart.archived_at ? (
              <Button asChild size='sm' variant='outline'>
                <Link href={`/cranes/${crane.id}/charts/${chart.id}/edit`} data-edit-load-chart>
                  Edit
                </Link>
              </Button>
            ) : null}
            <LoadChartArchiveButton chartId={chart.id} archived={Boolean(chart.archived_at)} />
          </div>
        ) : null}
      </div>
      {chart.notes ? <p className='whitespace-pre-wrap text-sm'>{chart.notes}</p> : null}
      {chart.deductions?.length ? (
        <p className='text-sm' data-load-chart-deductions={chartDeductionsTotal(chart)}>
          Deductions: {chart.deductions.map(item => `${item.label} ${formatLb(item.weight_lb)}`).join(', ')} (total {formatLb(chartDeductionsTotal(chart))}, taken off every capacity read
          from this chart)
        </p>
      ) : null}
      <table className='w-full max-w-sm border-collapse text-sm' data-load-chart-points>
        <thead>
          <tr className='border-b text-left'>
            <th className='px-2 py-1 font-semibold'>Radius</th>
            <th className='px-2 py-1 font-semibold'>Rated capacity</th>
          </tr>
        </thead>
        <tbody>
          {chart.points.map(point => (
            <tr key={point.radius_ft} className='border-b last:border-0' data-load-chart-point={point.radius_ft}>
              <td className='px-2 py-1'>{point.radius_ft} ft</td>
              <td className='px-2 py-1'>{formatLb(point.capacity_lb)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )

  return (
    <div className='flex flex-col gap-6' data-crane-page={asset.name}>
      <div className='flex flex-wrap items-start justify-between gap-4'>
        <div>
          <Link href='/cranes/list' className='text-primary text-sm hover:underline'>
            ← Cranes
          </Link>
          <div className='mt-1 flex flex-wrap items-center gap-3'>
            <h1 className='text-textPrimary text-3xl font-bold'>{asset.name}</h1>
            <CraneStatusBadge status={asset.status} />
          </div>
          <p className='text-textSecondary mt-2' data-crane-summary>
            {asset.asset_number} · {craneSummary(crane)}
          </p>
        </div>
        <div className='flex flex-wrap gap-2'>
          {(here.inspect || here.manage) && !retired && !outOfService ? (
            <Button asChild>
              <Link href={`/cranes/${crane.id}/inspect?kind=frequent`} data-start-inspection>
                Start shift inspection
              </Link>
            </Button>
          ) : null}
          {here.manage && !retired ? (
            <Button asChild variant='outline'>
              <Link href={`/cranes/${crane.id}/inspect?kind=periodic`} data-record-periodic>
                Record periodic inspection
              </Link>
            </Button>
          ) : null}
          <CraneActionButtons craneId={crane.id} status={asset.status} canManage={here.manage} canInspect={here.inspect} openCritical={openCritical} />
          {here.manage && !retired ? (
            <Button asChild variant='outline'>
              <Link href={`/cranes/${crane.id}/edit`}>Edit</Link>
            </Button>
          ) : null}
          <Button asChild variant='outline'>
            <Link href={'/assets/' + asset.id} data-asset-link>
              Equipment record
            </Link>
          </Button>
        </div>
      </div>
      <CraneTabs active='cranes' canManage={Boolean(rights.manage)} />

      {outOfService ? (
        <div className='border-error bg-error/10 text-error rounded-md border-2 p-4' data-out-of-service-banner>
          <p className='text-lg font-bold'>OUT OF SERVICE. Do not use this crane.</p>
          {change?.to_status === 'out_of_service' ? (
            <p className='mt-1 text-sm' data-out-of-service-reason>
              {change.reason || 'No reason given'}
              {change.notes ? `: ${change.notes}` : ''} · {change.actor_name || users.get(change.actor_user_id || '') || ''} {formatWhen(change.changed_at, timeZone)}
            </p>
          ) : null}
          {openCritical ? <p className='mt-1 text-sm'>Close the open critical defects as repaired before returning it to service.</p> : null}
        </div>
      ) : null}

      <div className='grid gap-4 md:grid-cols-2'>
        <Card data-periodic-standing={due.standing}>
          <CardHeader className='pb-2'>
            <CardTitle className='text-base'>Periodic inspection</CardTitle>
          </CardHeader>
          <CardContent className='flex flex-col gap-1 text-sm'>
            <DueBadge standing={due.standing} dueOn={due.dueOn} />
            <p className='text-textSecondary' data-periodic-last>
              {crane.periodic_inspected_on ? `Last done ${formatDate(crane.periodic_inspected_on)}. Every ${settings.periodic_months} months.` : 'No periodic inspection on record.'}
            </p>
          </CardContent>
        </Card>
        <Card data-shift-standing={shiftToday ? 'done' : 'missing'}>
          <CardHeader className='pb-2'>
            <CardTitle className='text-base'>Shift inspection</CardTitle>
          </CardHeader>
          <CardContent className='text-sm'>
            {lastShift ? (
              <p>
                {shiftToday ? 'Done today' : 'Not done today'} · last{' '}
                <Link href={'/cranes/inspections/' + lastShift.id} className='text-primary hover:underline'>
                  {lastShift.result === 'pass' ? 'passed' : 'failed'} {formatWhen(lastShift.performed_at, timeZone)}
                </Link>{' '}
                by {lastShift.inspector_name}
              </p>
            ) : (
              <p className='text-textSecondary'>No shift inspection yet.</p>
            )}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Crane</CardTitle>
        </CardHeader>
        <CardContent>
          <dl className='grid gap-4 md:grid-cols-3'>
            <Detail label='Type'>{CRANE_TYPES[crane.crane_type] || crane.crane_type}</Detail>
            <Detail label='Standard'>{CRANE_GROUP_LABELS[craneGroup(crane.crane_type)]}</Detail>
            <Detail label='Location'>{locations.get(asset.location_id || '') || ''}</Detail>
            <Detail label='Rated capacity'>{num(crane.rated_capacity_lb, 'lb')}</Detail>
            <Detail label='Span'>{num(crane.span_ft, 'ft')}</Detail>
            <Detail label='Maximum radius'>{num(crane.max_radius_ft, 'ft')}</Detail>
            <Detail label='Boom length'>{num(crane.boom_length_ft, 'ft')}</Detail>
            <Detail label='Lift height'>{num(crane.lift_height_ft, 'ft')}</Detail>
            <Detail label='Controls'>{crane.control_type ? CONTROL_TYPES[crane.control_type] || crane.control_type : ''}</Detail>
            <Detail label='Last load test'>{formatDate(crane.load_tested_on)}</Detail>
            <Detail label='Manufacturer'>{asset.manufacturer || ''}</Detail>
            <Detail label='Model'>{asset.model || ''}</Detail>
            <Detail label='Serial number'>{asset.serial_number || ''}</Detail>
          </dl>
          {crane.notes ? <p className='mt-4 whitespace-pre-wrap text-sm'>{crane.notes}</p> : null}
        </CardContent>
      </Card>

      <Card data-load-charts>
        <CardHeader className='flex flex-row flex-wrap items-center justify-between gap-2'>
          <CardTitle>Load charts</CardTitle>
          {here.manage && !retired ? (
            <Button asChild size='sm' variant='outline'>
              <Link href={`/cranes/${crane.id}/charts/new`} data-add-load-chart>
                Add load chart
              </Link>
            </Button>
          ) : null}
        </CardHeader>
        <CardContent className='flex flex-col gap-3'>
          {currentCharts.length ? currentCharts.map(chartCard) : <p className='text-textSecondary text-sm'>No load charts yet. Lift plans enter the capacity by hand.</p>}
          {archivedCharts.length ? (
            <details className='text-sm' data-archived-load-charts>
              <summary className='cursor-pointer font-medium'>Archived ({archivedCharts.length})</summary>
              <div className='mt-2 flex flex-col gap-3'>{archivedCharts.map(chartCard)}</div>
            </details>
          ) : null}
        </CardContent>
      </Card>

      <Card data-open-defects>
        <CardHeader>
          <CardTitle>Open defects</CardTitle>
        </CardHeader>
        <CardContent>
          {open.length ? (
            <ul className='flex flex-col gap-3 text-sm'>
              {open.map(defect => (
                <li key={defect.id} className='flex flex-wrap items-start justify-between gap-2' data-defect-row={defect.item_label}>
                  <span>
                    {defect.critical ? (
                      <Badge size='sm' variant='destructive' className='mr-2'>
                        Critical
                      </Badge>
                    ) : null}
                    <span className='font-medium'>{defect.item_label}</span>: {defect.description}
                    <span className='text-textSecondary block text-xs'>
                      {defect.reported_by_name ? defect.reported_by_name + ', ' : ''}
                      {formatWhen(defect.reported_at, timeZone)}
                    </span>
                  </span>
                  {here.manage ? <CraneDefectCloseButton defectId={defect.id} label={defect.item_label} /> : null}
                </li>
              ))}
            </ul>
          ) : (
            <p className='text-textSecondary text-sm'>No open defects.</p>
          )}
          {closed.length ? (
            <details className='mt-4 text-sm'>
              <summary className='cursor-pointer font-medium'>Recently closed</summary>
              <ul className='mt-2 flex flex-col gap-1' data-closed-defects>
                {closed.map(defect => (
                  <li key={defect.id} data-closed-defect={defect.item_label}>
                    <span className='font-medium'>{defect.item_label}</span>: {DEFECT_STATUS_LABELS[defect.status] || defect.status}, {users.get(defect.resolved_by) || ''} {formatWhen(defect.resolved_at, timeZone)}
                    {defect.resolution_note ? ` (${defect.resolution_note})` : ''}
                    {defect.maintenance_id ? (
                      <Link href={`/assets/${asset.id}`} className='text-primary ml-1 hover:underline' data-defect-maintenance>
                        recorded as maintenance
                      </Link>
                    ) : null}
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Recent inspections</CardTitle>
        </CardHeader>
        <CardContent className='overflow-x-auto p-0'>
          {inspections.length ? (
            <table className='w-full border-collapse text-sm' data-crane-inspections>
              <thead>
                <tr className='border-b text-left'>
                  <th className='px-4 py-2 font-semibold'>Date</th>
                  <th className='px-4 py-2 font-semibold'>Kind</th>
                  <th className='px-4 py-2 font-semibold'>Inspector</th>
                  <th className='px-4 py-2 font-semibold'>Result</th>
                </tr>
              </thead>
              <tbody>
                {inspections.map(row => (
                  <tr key={row.id} className='border-b last:border-0' data-inspection-row={row.kind}>
                    <td className='px-4 py-2'>
                      <Link href={'/cranes/inspections/' + row.id} className='text-primary hover:underline'>
                        {row.kind === 'frequent' ? formatWhen(row.performed_at, timeZone) : formatDate(row.inspected_on)}
                      </Link>
                    </td>
                    <td className='px-4 py-2'>{INSPECTION_KIND_LABELS[row.kind as 'frequent' | 'periodic'] || row.kind}</td>
                    <td className='px-4 py-2'>
                      {row.inspector_name}
                      {row.inspector_company ? <span className='text-textSecondary'>, {row.inspector_company}</span> : null}
                    </td>
                    <td className='px-4 py-2'>
                      <span className={row.result === 'fail' ? 'text-error font-semibold' : ''}>{row.result === 'pass' ? 'Passed' : 'Failed'}</span>
                      {row.took_out_of_service ? <span className='text-error text-xs'> · taken out of service</span> : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className='text-textSecondary p-4 text-sm'>No inspections yet.</p>
          )}
        </CardContent>
      </Card>

      <CraneIncidentLinks organizationId={organizationId} subject={{ column: 'crane_id', id: crane.id }} canEdit={here.manage} />

      <Card>
        <CardHeader>
          <CardTitle>History</CardTitle>
        </CardHeader>
        <CardContent>
          {activity.length ? (
            <ul className='flex flex-col gap-1 text-sm' data-crane-history>
              {activity.map(row => (
                <li key={row.id}>
                  <span className='text-textSecondary'>{formatWhen(row.created_at, timeZone)}</span> · {row.actor_name || users.get(row.actor_user_id) || 'System'} · {row.message}
                </li>
              ))}
            </ul>
          ) : (
            <p className='text-textSecondary text-sm'>Nothing yet.</p>
          )}
        </CardContent>
      </Card>
    </div>
  )
}

export default CranePage
