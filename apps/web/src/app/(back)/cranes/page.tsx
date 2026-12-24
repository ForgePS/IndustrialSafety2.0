import type { Metadata } from 'next'
import Link from 'next/link'
import { TbCrane } from 'react-icons/tb'
import { Card, CardContent, CardHeader, CardTitle } from '@repo/ui/components/ui/card'

import CraneTabs from '@/components/cranes/CraneTabs'
import LegacyRecordsLink from '@/components/legacy/LegacyRecordsLink'
import { DueBadge } from '@/components/cranes/CraneStatusBadge'
import { formatWhen } from '@/components/permits/format'
import { companyTimeZone, craneRights, latestShiftInspections, latestStatusChanges, listCraneDefects, listCranes, listRigging, loadCraneSettings, locationNames } from '@/lib/forgeCraneAccess'
import { formatDate, inspectedToday, inspectionDue, RIGGING_TYPES, todayIn } from '@/lib/forgeCraneRules'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

export const metadata: Metadata = { title: 'Cranes & Rigging' }

const Section = ({ title, empty, children, count, name }: { title: string; empty: string; children: React.ReactNode; count: number; name: string }) => (
  <Card data-overview-section={name}>
    <CardHeader>
      <CardTitle className='text-lg'>
        {title} <span className='text-textSecondary text-sm font-normal'>({count})</span>
      </CardTitle>
    </CardHeader>
    <CardContent>{count ? <ul className='flex flex-col gap-2 text-sm'>{children}</ul> : <p className='text-textSecondary text-sm'>{empty}</p>}</CardContent>
  </Card>
)

/**
 * Port slice 20: cranes and rigging at a glance: what is out of service and why, what has no shift inspection today,
 * periodic inspections coming due, open critical defects, and rigging that is removed or overdue.
 */
const CraneOverviewPage = async () => {
  const context = await requireTenantPermission('cranes.view')
  const organizationId = context.activeOrganization.id
  const rights = await craneRights(organizationId, context.user.id, context.access)

  const [cranes, rigging, timeZone, locations, settings] = await Promise.all([
    listCranes({ organizationId, rights }),
    listRigging({ organizationId, rights }),
    companyTimeZone(organizationId),
    locationNames(organizationId),
    loadCraneSettings(organizationId)
  ])

  const ids = cranes.map(crane => crane.id)

  const [latest, defects, changes] = await Promise.all([
    latestShiftInspections(organizationId, ids),
    ids.length ? listCraneDefects({ organizationId, craneIds: ids, openOnly: true }) : Promise.resolve([]),
    latestStatusChanges(
      organizationId,
      cranes.filter(crane => crane.asset.status === 'out_of_service').map(crane => crane.asset_id)
    )
  ])

  const today = todayIn(timeZone)
  const byId = new Map(cranes.map(crane => [crane.id, crane]))
  const inService = cranes.filter(crane => crane.asset.status === 'active')
  const outOfService = cranes.filter(crane => crane.asset.status === 'out_of_service')
  const notInspected = inService.filter(crane => !inspectedToday(latest.get(crane.id)?.performed_at, timeZone))

  const periodic = cranes
    .map(crane => ({ crane, ...inspectionDue(crane.periodic_inspected_on, settings.periodic_months, today, settings.expiry_notice_days) }))
    .filter(row => row.standing !== 'current')
    .sort((a, b) => String(a.dueOn || '').localeCompare(String(b.dueOn || '')))

  const overdue = periodic.filter(row => row.standing !== 'due_soon')
  const critical = defects.filter(defect => defect.critical)
  const removed = rigging.filter(item => item.status === 'removed')

  const riggingDue = rigging
    .filter(item => item.status === 'in_service')
    .map(item => ({ item, ...inspectionDue(item.last_inspected_on, settings.rigging_inspection_months, today, settings.expiry_notice_days) }))
    .filter(row => row.standing === 'overdue' || row.standing === 'none')

  const label = (crane: (typeof cranes)[number]) => (
    <>
      <Link href={'/cranes/' + crane.id} className='text-primary font-medium hover:underline'>
        {crane.asset.name}
      </Link>{' '}
      <span className='text-textSecondary'>
        {crane.asset.asset_number} · {locations.get(crane.asset.location_id || '') || 'No location'}
      </span>
    </>
  )

  const counts = [
    { key: 'in-service', label: 'In service', value: inService.length, href: '/cranes/list?status=active' },
    { key: 'out-of-service', label: 'Out of service', value: outOfService.length, href: '/cranes/list?status=out_of_service', alert: outOfService.length > 0 },
    { key: 'not-inspected', label: 'No shift inspection today', value: notInspected.length, href: '/cranes/list?uninspected=1', alert: notInspected.length > 0 },
    {
      key: 'periodic',
      label: 'Periodic inspection overdue',
      value: overdue.length,
      extra: `${periodic.length - overdue.length} due soon`,
      href: '/cranes/list?due=overdue',
      alert: overdue.length > 0
    },
    { key: 'defects', label: 'Open defects', value: defects.length, extra: `${critical.length} critical`, href: '/cranes/defects', alert: critical.length > 0 },
    { key: 'rigging', label: 'Rigging removed from service', value: removed.length, extra: `${riggingDue.length} inspection overdue`, href: '/cranes/rigging?status=removed', alert: removed.length + riggingDue.length > 0 }
  ]

  return (
    <div className='flex flex-col gap-6'>
      <div>
        <h1 className='text-textPrimary flex items-center gap-3 text-3xl font-bold'>
          <TbCrane />
          Cranes &amp; Rigging
        </h1>
        <p className='text-textSecondary mt-2'>Cranes and hoists, shift and periodic inspections, defects, rigging gear, qualified crews and lift plans (OSHA 1910.179, 1910.184, 1926 Subpart CC).</p>
      </div>
      <CraneTabs active='overview' canManage={Boolean(rights.manage)} />
      <LegacyRecordsLink module='cranes' organizationId={organizationId} grant={rights.view} />

      <div className='grid gap-4 sm:grid-cols-2 lg:grid-cols-3' data-overview-counts>
        {counts.map(item => (
          <Link key={item.key} href={item.href} className='hover:border-primary rounded-md border p-4' data-overview-count={item.key}>
            <p className='text-sm font-semibold'>{item.label}</p>
            <p className={'text-2xl font-bold' + (item.alert ? ' text-error' : '')} data-count-value>
              {item.value}
            </p>
            {item.extra ? <p className='text-textSecondary text-xs'>{item.extra}</p> : null}
          </Link>
        ))}
      </div>

      <Section title='Out of service' empty='Every crane is in service.' count={outOfService.length} name='out-of-service'>
        {outOfService.map(crane => {
          const change = changes.get(crane.asset_id)

          return (
            <li key={crane.id} className='flex flex-wrap items-baseline justify-between gap-2' data-overview-crane={crane.asset.name}>
              <span>{label(crane)}</span>
              <span className='text-error text-xs'>
                {change?.to_status === 'out_of_service' ? `${change.reason || 'No reason given'} · ${formatWhen(change.changed_at, timeZone)}` : 'Out of service'}
              </span>
            </li>
          )
        })}
      </Section>

      <Section title='Periodic inspection overdue or due soon' empty='Every crane is current on its periodic inspection.' count={periodic.length} name='periodic'>
        {periodic.map(row => (
          <li key={row.crane.id} className='flex flex-wrap items-baseline justify-between gap-2' data-overview-crane={row.crane.asset.name}>
            <span>{label(row.crane)}</span>
            <DueBadge standing={row.standing} dueOn={row.dueOn} />
          </li>
        ))}
      </Section>

      <Section title='Open critical defects' empty='No open critical defects.' count={critical.length} name='critical-defects'>
        {critical.map(defect => {
          const crane = byId.get(defect.crane_id)

          return (
            <li key={defect.id} className='flex flex-wrap items-baseline justify-between gap-2' data-overview-defect={defect.item_label}>
              <span>
                <span className='font-medium'>{defect.item_label}</span>: {defect.description}
                {crane ? <> · {label(crane)}</> : null}
              </span>
              <span className='text-textSecondary text-xs'>
                {defect.reported_by_name ? defect.reported_by_name + ', ' : ''}
                {formatWhen(defect.reported_at, timeZone)}
              </span>
            </li>
          )
        })}
      </Section>

      <Section title='Rigging removed or overdue' empty='All rigging in service is inspected.' count={removed.length + riggingDue.length} name='rigging'>
        {removed.map(item => (
          <li key={item.id} className='flex flex-wrap items-baseline justify-between gap-2' data-overview-rigging={item.tag_number}>
            <span>
              <Link href={'/cranes/rigging/' + item.id} className='text-primary font-medium hover:underline'>
                {item.tag_number}
              </Link>{' '}
              <span className='text-textSecondary'>{RIGGING_TYPES[item.item_type]?.label || item.item_type}</span>
            </span>
            <span className='text-error text-xs'>Removed from service{item.status_reason ? `: ${item.status_reason}` : ''}</span>
          </li>
        ))}
        {riggingDue.map(row => (
          <li key={row.item.id} className='flex flex-wrap items-baseline justify-between gap-2' data-overview-rigging={row.item.tag_number}>
            <span>
              <Link href={'/cranes/rigging/' + row.item.id} className='text-primary font-medium hover:underline'>
                {row.item.tag_number}
              </Link>{' '}
              <span className='text-textSecondary'>
                {RIGGING_TYPES[row.item.item_type]?.label || row.item.item_type}
                {row.item.last_inspected_on ? ` · last inspected ${formatDate(row.item.last_inspected_on)}` : ''}
              </span>
            </span>
            <DueBadge standing={row.standing} dueOn={row.dueOn} />
          </li>
        ))}
      </Section>

      <Card data-overview-section='lifts'>
        <CardHeader className='flex flex-row flex-wrap items-center justify-between gap-2'>
          <CardTitle className='text-lg'>Lift plans</CardTitle>
          <Link href='/cranes/lifts' className='text-primary text-sm hover:underline'>
            Open lift plans
          </Link>
        </CardHeader>
      </Card>
    </div>
  )
}

export default CraneOverviewPage
