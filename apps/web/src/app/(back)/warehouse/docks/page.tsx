import type { Metadata } from 'next'
import Link from 'next/link'
import { Badge } from '@repo/ui/components/ui/badge'
import { Button } from '@repo/ui/components/ui/button'

import { DockResultBadge, WarehouseTabs } from '@/components/warehouse/WarehouseBadges'
import { companyTimeZone, listDockChecks, listDocks, locationNames, rightsAt } from '@/lib/forgeWarehouseAccess'
import { formatWhen } from '@/components/permits/format'
import { DOCK_STATUS_LABELS, LEVELER_TYPE_LABELS, RESTRAINT_LABELS } from '@/lib/forgeWarehouseRules'
import type { LevelerType, Restraint } from '@/lib/forgeWarehouseRules'
import { warehousePage } from '@/lib/forgeWarehouseServer'

export const metadata: Metadata = { title: 'Docks' }

/** Port slice 24: dock doors at the person's locations, with the last check and any unsafe trailer still there. */
const DocksPage = async () => {
  const page = await warehousePage()
  const { organizationId, rights, grant } = page
  const [docks, locations, timeZone] = await Promise.all([listDocks({ organizationId, grant }), locationNames(organizationId), companyTimeZone(organizationId)])
  const checks = await listDockChecks({ organizationId, dockIds: docks.map(dock => dock.id), limit: 500 })
  const last = new Map<string, (typeof checks)[number]>()

  for (const check of checks) if (!last.has(check.dock_id)) last.set(check.dock_id, check)
  const waiting = new Map<string, number>()

  for (const check of checks) if (check.result === 'unsafe' && !check.released_at) waiting.set(check.dock_id, (waiting.get(check.dock_id) || 0) + 1)

  return (
    <div className='flex flex-col gap-6'>
      <div className='flex flex-wrap items-start justify-between gap-3'>
        <div>
          <h1 className='text-textPrimary text-3xl font-bold'>Docks</h1>
          <p className='text-textSecondary mt-2'>Dock doors, how trailers are held, and the check before each trailer is worked (OSHA 1910.178(k), 1910.30(a)).</p>
        </div>
        {rights.manage ? (
          <Button asChild>
            <Link href='/warehouse/docks/new' data-new-dock>
              Add dock door
            </Link>
          </Button>
        ) : null}
      </div>
      <WarehouseTabs active='docks' canManage={page.canSettings} />
      {docks.length ? (
        <div className='overflow-x-auto rounded-md border'>
          <table className='w-full text-sm' data-docks-table>
            <thead className='bg-muted/40 text-left text-xs'>
              <tr>
                <th className='p-2 font-medium'>Door</th>
                <th className='p-2 font-medium'>Location</th>
                <th className='p-2 font-medium'>Leveler / restraint</th>
                <th className='p-2 font-medium'>Status</th>
                <th className='p-2 font-medium'>Last check</th>
                <th className='p-2 font-medium' />
              </tr>
            </thead>
            <tbody>
              {docks.map(dock => {
                const check = last.get(dock.id)
                const here = rightsAt(rights, dock.location_id)

                return (
                  <tr key={dock.id} className='border-t align-top' data-dock-row={dock.door_number}>
                    <td className='p-2'>
                      <Link href={'/warehouse/docks/' + dock.id} className='text-primary font-medium hover:underline'>
                        Door {dock.door_number}
                      </Link>
                      {waiting.get(dock.id) ? (
                        <div className='text-error text-xs font-semibold' data-dock-waiting>
                          Unsafe trailer at the dock
                        </div>
                      ) : null}
                    </td>
                    <td className='p-2'>{locations.get(dock.location_id) || ''}</td>
                    <td className='p-2'>
                      {LEVELER_TYPE_LABELS[dock.leveler_type as LevelerType] || dock.leveler_type}
                      <div className='text-textSecondary text-xs'>{RESTRAINT_LABELS[dock.restraint as Restraint] || dock.restraint}</div>
                    </td>
                    <td className='p-2'>
                      <Badge size='sm' variant={dock.status === 'in_service' ? 'tonalSuccess' : 'destructive'}>
                        {DOCK_STATUS_LABELS[dock.status] || dock.status}
                      </Badge>
                    </td>
                    <td className='p-2'>
                      {check ? (
                        <span className='flex flex-col gap-1'>
                          <DockResultBadge result={check.result} released={Boolean(check.released_at)} />
                          <span className='text-textSecondary text-xs'>
                            {formatWhen(check.checked_at, timeZone)} · {check.trailer_number}
                          </span>
                        </span>
                      ) : (
                        <span className='text-textSecondary text-xs'>None yet</span>
                      )}
                    </td>
                    <td className='p-2'>
                      {here.inspect && dock.status === 'in_service' ? (
                        <Link href={`/warehouse/docks/${dock.id}/check`} className='text-primary text-xs hover:underline' data-dock-check-link>
                          Dock check
                        </Link>
                      ) : null}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <p className='text-textSecondary text-sm'>No dock doors yet.</p>
      )}
    </div>
  )
}

export default DocksPage
