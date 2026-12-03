import type { Metadata } from 'next'
import Link from 'next/link'
import { Button } from '@repo/ui/components/ui/button'
import { Card, CardContent } from '@repo/ui/components/ui/card'

import MachineStatusBadge, { DueBadge, MACHINE_STATUS_LABELS } from '@/components/machines/MachineStatusBadge'
import MachineTabs from '@/components/machines/MachineTabs'
import { companyLocations, companyTimeZone, listMachines, loadMachineSettings, machineRights, machineStandings } from '@/lib/forgeMachineAccess'
import { isMachineType, MACHINE_TYPES, reviewDue, todayIn } from '@/lib/forgeMachineRules'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

export const metadata: Metadata = { title: 'Machines' }

const PROBLEMS: Record<string, string> = { loto: 'No approved LOTO procedure', safeguards: 'Safeguard problems', assessment: 'Risk assessment missing or due' }

/** Port slice 21: the machine register with search and status, type, location, periodic standing and problem filters. */
const MachineListPage = async ({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) => {
  const context = await requireTenantPermission('machines.view')
  const organizationId = context.activeOrganization.id
  const rights = await machineRights(organizationId, context.user.id, context.access)
  const query = await searchParams
  const one = (key: string) => (typeof query[key] === 'string' ? (query[key] as string) : '')
  const machineType = isMachineType(one('type')) ? one('type') : ''
  const status = one('status') in MACHINE_STATUS_LABELS ? one('status') : ''
  const due = ['overdue', 'due_soon', 'current'].includes(one('due')) ? one('due') : ''
  const problem = one('problem') in PROBLEMS ? one('problem') : ''
  const locationId = one('location')
  const search = one('q').trim().toLowerCase()

  const [all, locations, timeZone, settings] = await Promise.all([
    listMachines({ organizationId, rights, includeRetired: status === 'retired' }),
    companyLocations(organizationId),
    companyTimeZone(organizationId),
    loadMachineSettings(organizationId)
  ])

  const today = todayIn(timeZone)
  const { standings } = await machineStandings(organizationId, all, settings, today)
  const names = new Map(locations.map(location => [location.id, location.name]))

  const rows = all
    .map(machine => ({ machine, standing: standings.get(machine.id)!, review: reviewDue(machine.assessment_due_on, today, settings.expiry_notice_days) }))
    .filter(
      ({ machine, standing, review }) =>
        (!machineType || machine.machine_type === machineType) &&
        (!status || machine.asset.status === status) &&
        (!locationId || machine.asset.location_id === locationId) &&

        // "Overdue" includes machines with no periodic inspection on record.
        (!due || standing.periodic.standing === due || (due === 'overdue' && standing.periodic.standing === 'none')) &&
        (!problem ||
          (problem === 'loto' && settings.require_loto_procedure && machine.energy_sources.length > 0 && standing.approvedLoto === 0) ||
          (problem === 'safeguards' && standing.problems.some(item => /safeguard|mounted/i.test(item))) ||
          (problem === 'assessment' && review.standing !== 'current')) &&
        (!search || [machine.asset.asset_number, machine.asset.name, machine.asset.serial_number, machine.asset.manufacturer, machine.asset.model].filter(Boolean).join(' ').toLowerCase().includes(search))
    )

  const field = 'bg-background rounded-md border px-3 py-2 text-sm'

  return (
    <div className='flex flex-col gap-6'>
      <div className='flex flex-wrap items-start justify-between gap-4'>
        <div>
          <h1 className='text-textPrimary text-3xl font-bold'>Machines</h1>
          <p className='text-textSecondary mt-2'>Every machine, its status, its periodic inspection and what needs attention.</p>
        </div>
        {rights.manage ? (
          <Button asChild>
            <Link href='/machines/new' data-new-machine>
              Add machine
            </Link>
          </Button>
        ) : null}
      </div>
      <MachineTabs active='machines' canManage={Boolean(rights.manage)} />
      <form method='get' className='flex flex-wrap items-end gap-2' data-machine-filters>
        <label className='flex flex-col gap-1 text-xs font-medium'>
          Search
          <input name='q' defaultValue={one('q')} placeholder='Number, name, serial, model' className={field} />
        </label>
        <label className='flex flex-col gap-1 text-xs font-medium'>
          Type
          <select name='type' defaultValue={machineType} className={field}>
            <option value=''>All</option>
            {Object.entries(MACHINE_TYPES).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label className='flex flex-col gap-1 text-xs font-medium'>
          Status
          <select name='status' defaultValue={status} className={field}>
            <option value=''>In use (not retired)</option>
            {Object.entries(MACHINE_STATUS_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label className='flex flex-col gap-1 text-xs font-medium'>
          Location
          <select name='location' defaultValue={locationId} className={field}>
            <option value=''>All</option>
            {locations.map(item => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </label>
        <label className='flex flex-col gap-1 text-xs font-medium'>
          Periodic inspection
          <select name='due' defaultValue={due} className={field}>
            <option value=''>Any</option>
            <option value='overdue'>Overdue or none on record</option>
            <option value='due_soon'>Due soon</option>
            <option value='current'>Current</option>
          </select>
        </label>
        <label className='flex flex-col gap-1 text-xs font-medium'>
          Needs attention
          <select name='problem' defaultValue={problem} className={field}>
            <option value=''>Any</option>
            {Object.entries(PROBLEMS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <Button type='submit' variant='outline' size='sm'>
          Filter
        </Button>
      </form>
      {rows.length ? (
        <Card>
          <CardContent className='overflow-x-auto p-0'>
            <table className='w-full border-collapse text-sm' data-machine-list>
              <thead>
                <tr className='border-b text-left'>
                  <th className='px-4 py-2 font-semibold'>Machine</th>
                  <th className='px-4 py-2 font-semibold'>Location</th>
                  <th className='px-4 py-2 font-semibold'>Periodic</th>
                  <th className='px-4 py-2 font-semibold'>Needs attention</th>
                  <th className='px-4 py-2 font-semibold'>Status</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(({ machine, standing }) => {
                  const shown = standing.problems.filter(item => item !== 'Out of service.')

                  return (
                    <tr key={machine.id} className='border-b align-top last:border-0' data-machine-row={machine.asset.name}>
                      <td className='px-4 py-2'>
                        <Link href={'/machines/' + machine.id} className='text-primary font-medium hover:underline'>
                          {machine.asset.name}
                        </Link>
                        <span className='text-textSecondary text-xs'> {machine.asset.asset_number}</span>
                        <p className='text-textSecondary text-xs'>{MACHINE_TYPES[machine.machine_type] || machine.machine_type}</p>
                      </td>
                      <td className='px-4 py-2'>{names.get(machine.asset.location_id || '') || 'Unknown'}</td>
                      <td className='px-4 py-2'>
                        <DueBadge standing={standing.periodic.standing} dueOn={standing.periodic.dueOn} />
                      </td>
                      <td className='px-4 py-2 text-xs' data-machine-problems>
                        {shown.length ? (
                          <ul className='flex flex-col gap-0.5'>
                            {shown.map(item => (
                              <li key={item}>{item}</li>
                            ))}
                          </ul>
                        ) : (
                          <span className='text-textSecondary'>Nothing</span>
                        )}
                      </td>
                      <td className='px-4 py-2'>
                        <MachineStatusBadge status={machine.asset.status} />
                        {standing.openDefects ? (
                          <p className='text-error mt-1 text-xs'>
                            {standing.openDefects} open defect{standing.openDefects === 1 ? '' : 's'}
                          </p>
                        ) : null}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </CardContent>
        </Card>
      ) : (
        <Card>
          <CardContent className='text-textSecondary p-6 text-center text-sm'>No machines match.</CardContent>
        </Card>
      )}
    </div>
  )
}

export default MachineListPage
