import type { Metadata } from 'next'
import Link from 'next/link'
import { Badge } from '@repo/ui/components/ui/badge'
import { Card, CardContent } from '@repo/ui/components/ui/card'

import { MachineDefectCloseButton, OpenCapaButton, ReportDefectButton } from '@/components/machines/MachineActionButtons'
import MachineStatusBadge from '@/components/machines/MachineStatusBadge'
import MachineTabs from '@/components/machines/MachineTabs'
import { formatWhen } from '@/components/permits/format'
import { capaSummaries, companyPersonnel, companyTimeZone, listMachineDefects, listMachines, loadSafeguards, machineRights, rightsAt, userNameMap } from '@/lib/forgeMachineAccess'
import { DEFECT_STATUS_LABELS, todayIn } from '@/lib/forgeMachineRules'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

export const metadata: Metadata = { title: 'Machine defects' }

const SHOWN = 300

/** Port slice 21: machine defects across the machines in scope, critical first; report one here, managers close them and open corrective actions. */
const MachineDefectsPage = async ({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) => {
  const context = await requireTenantPermission('machines.view')
  const organizationId = context.activeOrganization.id
  const rights = await machineRights(organizationId, context.user.id, context.access)
  const closed = (await searchParams).status === 'closed'

  const [machines, timeZone] = await Promise.all([listMachines({ organizationId, rights, includeRetired: true }), companyTimeZone(organizationId)])
  const byId = new Map(machines.map(machine => [machine.id, machine]))
  const all = machines.length ? await listMachineDefects({ organizationId, machineIds: machines.map(machine => machine.id), openOnly: !closed }) : []

  const defects = closed
    ? all.filter(defect => defect.status !== 'open').sort((a, b) => String(b.resolved_at).localeCompare(String(a.resolved_at)))
    : all.sort((a, b) => Number(b.critical) - Number(a.critical) || String(b.reported_at).localeCompare(String(a.reported_at)))

  const reportable = machines.filter(machine => !machine.asset.retired_at && machine.asset.status !== 'retired' && (rightsAt(rights, machine.asset.location_id).inspect || rightsAt(rights, machine.asset.location_id).manage))

  const [users, capas, guards, people] = await Promise.all([
    closed ? userNameMap(defects.slice(0, SHOWN).map(defect => defect.resolved_by)) : Promise.resolve(new Map<string, string>()),
    capaSummaries(
      organizationId,
      defects.slice(0, SHOWN).map(defect => defect.capa_id)
    ),
    !closed && reportable.length ? loadSafeguards(organizationId, reportable.map(machine => machine.id)) : Promise.resolve([]),
    !closed && rights.manage ? companyPersonnel(organizationId) : Promise.resolve([])
  ])

  const today = todayIn(timeZone)
  const owners = people.map(person => ({ id: person.id, name: person.name }))
  const tab = (active: boolean) => '-mb-px border-b-2 px-3 py-2 text-sm font-medium ' + (active ? 'border-primary text-primary' : 'text-textSecondary hover:text-textPrimary border-transparent')

  return (
    <div className='flex flex-col gap-6'>
      <div className='flex flex-wrap items-start justify-between gap-4'>
        <div>
          <h1 className='text-textPrimary text-3xl font-bold'>Defects</h1>
          <p className='text-textSecondary mt-2'>A critical defect or a failed safeguard keeps the machine out of service until it is repaired (1910.212).</p>
        </div>
        {!closed ? (
          <ReportDefectButton
            machines={reportable.map(machine => ({
              id: machine.id,
              name: `${machine.asset.asset_number} ${machine.asset.name}`,
              safeguards: guards.filter(guard => guard.machine_id === machine.id).map(guard => ({ id: guard.id, description: guard.description }))
            }))}
          />
        ) : null}
      </div>
      <MachineTabs active='defects' canManage={Boolean(rights.manage)} />
      <nav className='flex gap-1 border-b' aria-label='Defect status'>
        <Link href='/machines/defects' className={tab(!closed)} aria-current={!closed ? 'page' : undefined}>
          Open
        </Link>
        <Link href='/machines/defects?status=closed' className={tab(closed)} aria-current={closed ? 'page' : undefined} data-closed-tab>
          Closed
        </Link>
      </nav>
      {defects.length ? (
        <Card>
          <CardContent className='overflow-x-auto p-0'>
            <table className='w-full border-collapse text-sm' data-defect-list>
              <thead>
                <tr className='border-b text-left'>
                  <th className='px-4 py-2 font-semibold'>Defect</th>
                  <th className='px-4 py-2 font-semibold'>Machine</th>
                  <th className='px-4 py-2 font-semibold'>Reported</th>
                  <th className='px-4 py-2 font-semibold'>{closed ? 'Closed' : ''}</th>
                </tr>
              </thead>
              <tbody>
                {defects.slice(0, SHOWN).map(defect => {
                  const machine = byId.get(defect.machine_id)
                  const canManage = defect.status === 'open' && machine && rightsAt(rights, machine.asset.location_id).manage
                  const capa = defect.capa_id ? capas.get(defect.capa_id) : null

                  return (
                    <tr key={defect.id} className='border-b last:border-0' data-defect-row={defect.item_label}>
                      <td className='px-4 py-2'>
                        {defect.critical ? (
                          <Badge size='sm' variant='destructive' className='mr-2'>
                            Critical
                          </Badge>
                        ) : null}
                        <span className='font-medium'>{defect.item_label}</span>
                        <p className='text-textSecondary text-xs'>{defect.description}</p>
                        {defect.capa_id ? (
                          <Link href={'/corrective-actions/' + defect.capa_id} className='text-primary text-xs hover:underline' data-defect-capa>
                            Corrective action {capa ? `${capa.action_number} (${capa.status.replace(/_/g, ' ')})` : ''}
                          </Link>
                        ) : null}
                      </td>
                      <td className='px-4 py-2'>
                        {machine ? (
                          <>
                            <Link href={'/machines/' + machine.id} className='text-primary hover:underline'>
                              {machine.asset.name}
                            </Link>{' '}
                            <MachineStatusBadge status={machine.asset.status} />
                          </>
                        ) : (
                          'Unknown'
                        )}
                      </td>
                      <td className='px-4 py-2 text-xs'>
                        {defect.reported_by_name ? defect.reported_by_name + ', ' : ''}
                        {formatWhen(defect.reported_at, timeZone)}
                      </td>
                      <td className='px-4 py-2 text-xs'>
                        {closed ? (
                          <>
                            <span className='font-medium'>{DEFECT_STATUS_LABELS[defect.status] || defect.status}</span>, {users.get(defect.resolved_by) || ''} {formatWhen(defect.resolved_at, timeZone)}
                            {defect.resolution_note ? <p className='text-textSecondary'>{defect.resolution_note}</p> : null}
                            {defect.maintenance_id ? <p className='text-textSecondary'>Recorded as maintenance</p> : null}
                          </>
                        ) : canManage ? (
                          <span className='flex flex-wrap gap-2'>
                            {!defect.capa_id ? (
                              <OpenCapaButton
                                subject='defect'
                                subjectId={defect.id}
                                defaultTitle={`${machine!.asset.name}: ${defect.item_label}`}
                                defaultSeverity={defect.critical ? 'high' : 'moderate'}
                                people={owners}
                                today={today}
                              />
                            ) : null}
                            <MachineDefectCloseButton defectId={defect.id} label={defect.item_label} />
                          </span>
                        ) : null}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
            {defects.length > SHOWN ? <p className='text-textSecondary p-4 text-sm'>Showing {SHOWN} of {defects.length}.</p> : null}
          </CardContent>
        </Card>
      ) : (
        <Card>
          <CardContent className='text-textSecondary p-6 text-center text-sm'>{closed ? 'No closed defects.' : 'No open defects.'}</CardContent>
        </Card>
      )}
    </div>
  )
}

export default MachineDefectsPage
