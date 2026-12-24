import type { Metadata } from 'next'
import Link from 'next/link'
import { TbSettingsCog } from 'react-icons/tb'
import { Card, CardContent, CardHeader, CardTitle } from '@repo/ui/components/ui/card'

import { DueBadge } from '@/components/machines/MachineStatusBadge'
import MachineTabs from '@/components/machines/MachineTabs'
import LegacyRecordsLink from '@/components/legacy/LegacyRecordsLink'
import { formatWhen } from '@/components/permits/format'
import { companyTimeZone, latestStatusChanges, listMachines, loadMachineSettings, locationNames, machineRights, machineStandings } from '@/lib/forgeMachineAccess'
import { reviewDue, todayIn } from '@/lib/forgeMachineRules'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

export const metadata: Metadata = { title: 'Machine Safety' }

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
 * Port slice 21: machine safety at a glance: what is out of service and why, periodic inspections and guarding risk
 * assessments overdue or coming due, open critical defects, and machines with hazardous energy but no approved LOTO.
 */
const MachineOverviewPage = async () => {
  const context = await requireTenantPermission('machines.view')
  const organizationId = context.activeOrganization.id
  const rights = await machineRights(organizationId, context.user.id, context.access)

  const [machines, timeZone, locations, settings] = await Promise.all([listMachines({ organizationId, rights }), companyTimeZone(organizationId), locationNames(organizationId), loadMachineSettings(organizationId)])
  const today = todayIn(timeZone)

  const [{ standings, defects }, changes] = await Promise.all([
    machineStandings(organizationId, machines, settings, today),
    latestStatusChanges(
      organizationId,
      machines.filter(machine => machine.asset.status === 'out_of_service').map(machine => machine.asset_id)
    )
  ])

  const byId = new Map(machines.map(machine => [machine.id, machine]))
  const inService = machines.filter(machine => machine.asset.status === 'active')
  const outOfService = machines.filter(machine => machine.asset.status === 'out_of_service')

  const periodic = machines
    .map(machine => ({ machine, ...standings.get(machine.id)!.periodic }))
    .filter(row => row.standing !== 'current')
    .sort((a, b) => String(a.dueOn || '').localeCompare(String(b.dueOn || '')))

  const overdue = periodic.filter(row => row.standing !== 'due_soon')

  const assessments = machines
    .map(machine => ({ machine, ...reviewDue(machine.assessment_due_on, today, settings.expiry_notice_days) }))
    .filter(row => row.standing !== 'current')
    .sort((a, b) => String(a.dueOn || '').localeCompare(String(b.dueOn || '')))

  const critical = defects.filter(defect => defect.critical)
  const noLoto = settings.require_loto_procedure ? machines.filter(machine => machine.energy_sources.length > 0 && standings.get(machine.id)!.approvedLoto === 0) : []

  const label = (machine: (typeof machines)[number]) => (
    <>
      <Link href={'/machines/' + machine.id} className='text-primary font-medium hover:underline'>
        {machine.asset.name}
      </Link>{' '}
      <span className='text-textSecondary'>
        {machine.asset.asset_number} · {locations.get(machine.asset.location_id || '') || 'No location'}
      </span>
    </>
  )

  const counts = [
    { key: 'in-service', label: 'In service', value: inService.length, href: '/machines/list?status=active' },
    { key: 'out-of-service', label: 'Out of service', value: outOfService.length, href: '/machines/list?status=out_of_service', alert: outOfService.length > 0 },
    {
      key: 'periodic',
      label: 'Periodic inspection overdue',
      value: overdue.length,
      extra: `${periodic.length - overdue.length} due soon`,
      href: '/machines/list?due=overdue',
      alert: overdue.length > 0
    },
    {
      key: 'assessments',
      label: 'Risk assessment due',
      value: assessments.filter(row => row.standing !== 'due_soon').length,
      extra: `${assessments.filter(row => row.standing === 'due_soon').length} due soon`,
      href: '/machines/assessments',
      alert: assessments.some(row => row.standing !== 'due_soon')
    },
    { key: 'defects', label: 'Open defects', value: defects.length, extra: `${critical.length} critical`, href: '/machines/defects', alert: critical.length > 0 },
    { key: 'loto', label: 'No approved LOTO procedure', value: noLoto.length, href: '/machines/list?problem=loto', alert: noLoto.length > 0 }
  ]

  return (
    <div className='flex flex-col gap-6'>
      <div>
        <h1 className='text-textPrimary flex items-center gap-3 text-3xl font-bold'>
          <TbSettingsCog />
          Machine Safety
        </h1>
        <p className='text-textSecondary mt-2'>Machines and their safeguards, pre-use and periodic inspections, defects, guarding risk assessments and LOTO (OSHA 1910.212, 1910.217, 1910.147; ANSI B11.0).</p>
      </div>
      <MachineTabs active='overview' canManage={Boolean(rights.manage)} />
      <LegacyRecordsLink module='machines' organizationId={organizationId} grant={rights.view} />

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

      <Section title='Out of service' empty='Every machine is in service.' count={outOfService.length} name='out-of-service'>
        {outOfService.map(machine => {
          const change = changes.get(machine.asset_id)

          return (
            <li key={machine.id} className='flex flex-wrap items-baseline justify-between gap-2' data-overview-machine={machine.asset.name}>
              <span>{label(machine)}</span>
              <span className='text-error text-xs'>
                {change?.to_status === 'out_of_service' ? `${change.reason || 'No reason given'} · ${formatWhen(change.changed_at, timeZone)}` : 'Out of service'}
              </span>
            </li>
          )
        })}
      </Section>

      <Section title='Open critical defects' empty='No open critical defects.' count={critical.length} name='critical-defects'>
        {critical.map(defect => {
          const machine = byId.get(defect.machine_id)

          return (
            <li key={defect.id} className='flex flex-wrap items-baseline justify-between gap-2' data-overview-defect={defect.item_label}>
              <span>
                <span className='font-medium'>{defect.item_label}</span>: {defect.description}
                {machine ? <> · {label(machine)}</> : null}
              </span>
              <span className='text-textSecondary text-xs'>
                {defect.reported_by_name ? defect.reported_by_name + ', ' : ''}
                {formatWhen(defect.reported_at, timeZone)}
              </span>
            </li>
          )
        })}
      </Section>

      <Section title='Periodic inspection overdue or due soon' empty='Every machine is current on its periodic inspection.' count={periodic.length} name='periodic'>
        {periodic.map(row => (
          <li key={row.machine.id} className='flex flex-wrap items-baseline justify-between gap-2' data-overview-machine={row.machine.asset.name}>
            <span>{label(row.machine)}</span>
            <DueBadge standing={row.standing} dueOn={row.dueOn} />
          </li>
        ))}
      </Section>

      <Section title='Guarding risk assessment missing or due' empty='Every machine has a current guarding risk assessment.' count={assessments.length} name='assessments'>
        {assessments.map(row => (
          <li key={row.machine.id} className='flex flex-wrap items-baseline justify-between gap-2' data-overview-machine={row.machine.asset.name}>
            <span>{label(row.machine)}</span>
            <DueBadge standing={row.standing} dueOn={row.dueOn} />
          </li>
        ))}
      </Section>

      <Section title='Hazardous energy but no approved LOTO procedure' empty='Every machine with hazardous energy has an approved LOTO procedure.' count={noLoto.length} name='loto'>
        {noLoto.map(machine => (
          <li key={machine.id} className='flex flex-wrap items-baseline justify-between gap-2' data-overview-machine={machine.asset.name}>
            <span>{label(machine)}</span>
            <Link href={'/loto/create?asset=' + machine.asset_id} className='text-primary text-xs hover:underline'>
              New LOTO procedure
            </Link>
          </li>
        ))}
      </Section>
    </div>
  )
}

export default MachineOverviewPage
