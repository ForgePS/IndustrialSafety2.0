import type { Metadata } from 'next'
import Link from 'next/link'
import { TbBuildingWarehouse } from 'react-icons/tb'
import { Card, CardContent, CardHeader, CardTitle } from '@repo/ui/components/ui/card'

import LegacyRecordsLink from '@/components/legacy/LegacyRecordsLink'
import { DockResultBadge, DueBadge, SeverityBadge, WarehouseTabs } from '@/components/warehouse/WarehouseBadges'
import {
  companyTimeZone,
  covers,
  listDamage,
  listDockChecks,
  listDocks,
  listRacks,
  listZones,
  loadWarehouseSettings,
  locationNames,
  openWarehouseCapas,
  rackStandingFromDb,
  warehouseRpc,
  warehouseTemplates,
  zoneProblemsFromDb
} from '@/lib/forgeWarehouseAccess'
import { COMPONENT_LABELS, damageByMonth, damageUrgency, dueState, formatDate, lastMonths, todayIn, unsafeDockOverdue } from '@/lib/forgeWarehouseRules'
import type { Component } from '@/lib/forgeWarehouseRules'
import { warehousePage } from '@/lib/forgeWarehouseServer'

export const metadata: Metadata = { title: 'Warehouse Safety' }

const MAX = 15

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
 * Port slice 24: warehouse safety at a glance: open red and amber rack damage (red not offloaded first), amber past
 * its repair date, rack inspections overdue or due soon, unsafe trailers still at the dock, zone problems, the damage
 * trend and open corrective actions. Opening it as a manager adds the two walkthrough templates to Inspections.
 */
const WarehouseOverviewPage = async () => {
  const page = await warehousePage()
  const { organizationId, rights, grant } = page
  const canManage = Boolean(rights.manage)

  if (canManage) await warehouseRpc('forge_warehouse_ensure_templates', { p_organization_id: organizationId, p_actor_user_id: page.userId })

  const [timeZone, settings, locations, racks, standing, zones, zoneProblems, docks, capas, templates] = await Promise.all([
    companyTimeZone(organizationId),
    loadWarehouseSettings(organizationId),
    locationNames(organizationId),
    listRacks({ organizationId, grant }),
    rackStandingFromDb(organizationId),
    listZones({ organizationId, grant }),
    zoneProblemsFromDb(organizationId),
    listDocks({ organizationId, grant }),
    openWarehouseCapas(organizationId, grant),
    warehouseTemplates(organizationId)
  ])

  const today = todayIn(timeZone)
  const months = lastMonths(today, 12)
  const rackIds = racks.map(rack => rack.id)

  const [openDamage, recentDamage, atDock] = await Promise.all([
    listDamage({ organizationId, rackIds, openOnly: true }),
    listDamage({ organizationId, rackIds, since: months[0] + '-01' }),
    listDockChecks({ organizationId, dockIds: docks.map(dock => dock.id), unsafeOnly: true, atDock: true })
  ])

  const rackById = new Map(racks.map(rack => [rack.id, rack]))
  const dockById = new Map(docks.map(dock => [dock.id, dock]))
  const zoneById = new Map(zones.map(zone => [zone.id, zone]))
  const urgent = openDamage.filter(item => item.severity !== 'green').sort((a, b) => damageUrgency(a, today) - damageUrgency(b, today) || a.reported_on.localeCompare(b.reported_on))
  const amberLate = urgent.filter(item => item.severity === 'amber' && item.repair_due_on && item.repair_due_on < today)

  const due = racks.flatMap(rack => {
    const row = standing.get(rack.id)

    if (!row) return []

    return [
      { rack, kind: 'Internal', dueOn: row.internal_due_on, state: dueState(row.internal_due_on, today, settings.reminder_days) },
      { rack, kind: 'Expert', dueOn: row.expert_due_on, state: dueState(row.expert_due_on, today, settings.reminder_days) }
    ].filter(item => item.state !== 'ok')
  })

  due.sort((a, b) => (a.state === b.state ? a.dueOn.localeCompare(b.dueOn) : a.state === 'overdue' ? -1 : 1))
  const problems = zoneProblems.filter(problem => covers(grant, problem.location_id) && zoneById.has(problem.zone_id))
  const trend = damageByMonth(recentDamage, months)
  const peak = Math.max(1, ...trend.map(row => row.green + row.amber + row.red))
  const now = new Date()

  const rackLink = (rackId: string) => {
    const rack = rackById.get(rackId)

    return rack ? (
      <Link href={'/warehouse/racks/' + rack.id} className='text-primary font-medium hover:underline'>
        {rack.rack_number} {rack.label}
      </Link>
    ) : (
      'Rack'
    )
  }

  const counts = [
    { key: 'red', label: 'Red damage not offloaded', value: urgent.filter(item => item.severity === 'red' && !item.offloaded_at).length, href: '/warehouse/racks?status=out_of_service' },
    { key: 'amber-late', label: 'Amber past its repair date', value: amberLate.length, href: '/warehouse/racks?status=restricted' },
    { key: 'inspections', label: 'Rack inspections overdue', value: due.filter(item => item.state === 'overdue').length, extra: `${due.filter(item => item.state === 'due_soon').length} due soon`, href: '/warehouse/racks' },
    { key: 'docks', label: 'Unsafe trailers at the dock', value: atDock.length, href: '/warehouse/docks' },
    { key: 'zones', label: 'Zone problems', value: problems.length, href: '/warehouse/zones' }
  ]

  return (
    <div className='flex flex-col gap-6'>
      <div>
        <h1 className='text-textPrimary flex items-center gap-3 text-3xl font-bold'>
          <TbBuildingWarehouse />
          Warehouse Safety
        </h1>
        <p className='text-textSecondary mt-2'>
          Storage racks and their damage, rack inspections, dock doors and trailer checks, aisles and traffic (OSHA 1910.176, 1910.178(k), 1910.22, 1910.30; ANSI MH16.1; NFPA 13).
        </p>
      </div>
      <WarehouseTabs active='overview' canManage={page.canSettings} />
      <LegacyRecordsLink module='warehouse' organizationId={organizationId} grant={grant} />

      <div className='grid gap-4 sm:grid-cols-2 lg:grid-cols-5' data-overview-counts>
        {counts.map(item => (
          <Link key={item.key} href={item.href} className='hover:border-primary rounded-md border p-4' data-overview-count={item.key}>
            <p className='text-sm font-semibold'>{item.label}</p>
            <p className={'text-2xl font-bold' + (item.value ? ' text-error' : '')} data-count-value>
              {item.value}
            </p>
            {item.extra ? <p className='text-textSecondary text-xs'>{item.extra}</p> : null}
          </Link>
        ))}
      </div>

      <Section title='Open red and amber damage' empty='No open amber or red rack damage.' count={urgent.length} name='damage'>
        {urgent.slice(0, MAX).map(item => (
          <li key={item.id} className='flex flex-wrap items-baseline justify-between gap-2' data-overview-damage={item.severity}>
            <span className='flex flex-wrap items-center gap-2'>
              <SeverityBadge severity={item.severity} />
              {rackLink(item.rack_id)}
              <span className='text-textSecondary'>
                {COMPONENT_LABELS[item.component as Component] || item.component}
                {item.bay ? ` · bay ${item.bay}` : ''}
                {item.level ? ` · level ${item.level}` : ''}
              </span>
            </span>
            <span className={'text-xs ' + (damageUrgency(item, today) === 0 || damageUrgency(item, today) === 2 ? 'text-error font-semibold' : 'text-textSecondary')}>
              {item.severity === 'red' ? (item.offloaded_at ? 'Offloaded, waiting for repair' : 'Not offloaded') : `Repair by ${formatDate(item.repair_due_on)}`}
            </span>
          </li>
        ))}
      </Section>

      <Section title='Amber damage past its repair date' empty='No amber damage is past its repair date.' count={amberLate.length} name='amber-late'>
        {amberLate.slice(0, MAX).map(item => (
          <li key={item.id} className='flex flex-wrap items-baseline justify-between gap-2'>
            <span>
              {rackLink(item.rack_id)} <span className='text-textSecondary'>{COMPONENT_LABELS[item.component as Component] || item.component}</span>
            </span>
            <span className='text-error text-xs'>Was due {formatDate(item.repair_due_on)}</span>
          </li>
        ))}
      </Section>

      <Section title='Rack inspections overdue or due soon' empty='Every rack inspection is current.' count={due.length} name='inspections'>
        {due.slice(0, MAX).map(item => (
          <li key={item.rack.id + item.kind} className='flex flex-wrap items-baseline justify-between gap-2' data-overview-due={item.kind.toLowerCase()}>
            <span>
              {rackLink(item.rack.id)} <span className='text-textSecondary'>· {locations.get(item.rack.location_id) || ''}</span>
            </span>
            <DueBadge state={item.state} dueOn={item.dueOn} label={item.kind} />
          </li>
        ))}
      </Section>

      <Section title='Unsafe trailers still at the dock' empty='No unsafe trailers are waiting at a dock.' count={atDock.length} name='docks'>
        {atDock.slice(0, MAX).map(check => {
          const dock = dockById.get(check.dock_id)

          return (
            <li key={check.id} className='flex flex-wrap items-baseline justify-between gap-2' data-overview-dock-check={check.check_number}>
              <span className='flex flex-wrap items-center gap-2'>
                <DockResultBadge result={check.result} released={false} />
                <Link href={'/warehouse/docks/' + check.dock_id} className='text-primary font-medium hover:underline'>
                  Door {dock?.door_number}
                </Link>
                <span className='text-textSecondary'>
                  trailer {check.trailer_number} · {check.problems[0]}
                </span>
              </span>
              <span className={'text-xs ' + (unsafeDockOverdue(check, now) ? 'text-error font-semibold' : 'text-textSecondary')}>{check.check_number}</span>
            </li>
          )
        })}
      </Section>

      <Section title='Zone problems' empty='No aisle, traffic or sprinkler clearance problems.' count={problems.length} name='zones'>
        {problems.slice(0, MAX).map(problem => (
          <li key={problem.zone_id + problem.code} data-overview-zone-problem={problem.code}>
            <Link href={'/warehouse/zones/' + problem.zone_id + '/edit'} className='font-medium hover:underline'>
              {locations.get(problem.location_id) || 'Location'}, {zoneById.get(problem.zone_id)?.name}:
            </Link>{' '}
            <span className='text-warning'>{problem.message}</span>
          </li>
        ))}
      </Section>

      <Card data-overview-section='trend'>
        <CardHeader>
          <CardTitle className='flex flex-wrap items-baseline justify-between gap-2 text-lg'>
            Rack damage reported, last 12 months
            <Link href='/warehouse/collisions' className='text-primary text-sm font-normal hover:underline' data-collisions-link>
              Collision analytics: by zone, forklift and cause
            </Link>
          </CardTitle>
        </CardHeader>
        <CardContent>
          <table className='w-full text-sm' data-damage-trend>
            <thead>
              <tr className='text-textSecondary text-left text-xs'>
                <th className='py-1 pr-2 font-medium'>Month</th>
                <th className='py-1 pr-2 font-medium'>Green</th>
                <th className='py-1 pr-2 font-medium'>Amber</th>
                <th className='py-1 pr-2 font-medium'>Red</th>
                <th className='w-1/2 py-1 font-medium'>
                  <span className='sr-only'>Bar</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {trend.map(row => (
                <tr key={row.month} className='border-t' data-trend-month={row.month}>
                  <td className='py-1 pr-2'>{new Date(row.month + '-15T12:00:00Z').toLocaleDateString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' })}</td>
                  <td className='py-1 pr-2'>{row.green}</td>
                  <td className='py-1 pr-2'>{row.amber}</td>
                  <td className='py-1 pr-2'>{row.red}</td>
                  <td className='py-1'>
                    <div className='flex h-3 w-full overflow-hidden rounded' aria-hidden>
                      <div className='bg-success' style={{ width: `${(row.green / peak) * 100}%` }} />
                      <div className='bg-amber-500' style={{ width: `${(row.amber / peak) * 100}%` }} />
                      <div className='bg-destructive' style={{ width: `${(row.red / peak) * 100}%` }} />
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </CardContent>
      </Card>

      <Section title='Open corrective actions' empty='No open corrective actions from rack damage or dock checks.' count={capas.length} name='capas'>
        {capas.slice(0, MAX).map(capa => (
          <li key={capa.id} className='flex flex-wrap items-baseline justify-between gap-2' data-overview-capa={capa.action_number}>
            <Link href={'/corrective-actions/' + capa.id} className='text-primary font-medium hover:underline'>
              {capa.action_number} {capa.title}
            </Link>
            <span className='text-textSecondary text-xs'>
              {capa.source_type === 'warehouse_dock_check' ? 'Dock check' : 'Rack damage'} · {capa.status.replace(/_/g, ' ')}
              {capa.due_at ? ` · due ${formatDate(capa.due_at)}` : ''}
            </span>
          </li>
        ))}
      </Section>

      <Card data-overview-section='templates'>
        <CardHeader>
          <CardTitle className='text-lg'>Walkthroughs in Inspections</CardTitle>
        </CardHeader>
        <CardContent className='flex flex-col gap-2 text-sm'>
          {templates.length ? (
            <ul className='flex list-disc flex-col gap-1 pl-5'>
              {templates.map(template => (
                <li key={template.id} data-warehouse-template={template.template_key}>
                  {template.name}
                  {template.is_active ? '' : ' (inactive)'}
                </li>
              ))}
            </ul>
          ) : (
            <p className='text-textSecondary'>A warehouse manager opening this page adds the housekeeping and traffic walkthrough templates.</p>
          )}
          <p className='flex flex-wrap gap-4'>
            <Link href='/inspections/create' className='text-primary hover:underline'>
              Start a walkthrough
            </Link>
            <Link href='/inspections/templates' className='text-primary hover:underline'>
              Inspection templates
            </Link>
          </p>
        </CardContent>
      </Card>
    </div>
  )
}

export default WarehouseOverviewPage
