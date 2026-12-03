import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { Badge } from '@repo/ui/components/ui/badge'
import { Button } from '@repo/ui/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@repo/ui/components/ui/card'

import { Detail } from '@/components/permits/PermitDetails'
import { formatWhen } from '@/components/permits/format'
import { OpenCapaButton, ReleaseTrailerButton } from '@/components/warehouse/WarehouseActionButtons'
import { DockResultBadge, WarehouseTabs } from '@/components/warehouse/WarehouseBadges'
import WarehouseQrCard from '@/components/warehouse/WarehouseQrCard'
import { capaSummaries, companyPersonnel, companyTimeZone, listDockChecks, loadActivity, loadDock, loadZone, locationNames, rightsAt, userNameMap } from '@/lib/forgeWarehouseAccess'
import { DOCK_OPERATION_LABELS, DOCK_STATUS_LABELS, LEVELER_TYPE_LABELS, RESTRAINT_LABELS, todayIn, unsafeDockOverdue } from '@/lib/forgeWarehouseRules'
import type { DockCheck } from '@/lib/forgeWarehouseAccess'
import type { DockOperation, LevelerType, Restraint } from '@/lib/forgeWarehouseRules'
import { warehousePage } from '@/lib/forgeWarehouseServer'

export const metadata: Metadata = { title: 'Dock door' }

/**
 * Port slice 24: one dock door: how trailers are held, the unsafe trailers still at the door (release, corrective
 * action), recent checks, its QR sticker and activity.
 */
const DockPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params
  const page = await warehousePage()
  const { organizationId } = page
  const dock = await loadDock(organizationId, id)

  if (!dock || dock.archived_at) notFound()
  const here = rightsAt(page.rights, dock.location_id)

  if (!here.view) notFound()

  const [checks, zone, locations, timeZone, people] = await Promise.all([
    listDockChecks({ organizationId, dockIds: [dock.id], limit: 100 }),
    dock.zone_id ? loadZone(organizationId, dock.zone_id) : Promise.resolve(null),
    locationNames(organizationId),
    companyTimeZone(organizationId),
    here.manage ? companyPersonnel(organizationId) : Promise.resolve([])
  ])

  const activity = await loadActivity(organizationId, { subjectKind: 'dock_check', subjectIds: checks.map(check => check.id) })
  const [capas, names] = await Promise.all([capaSummaries(organizationId, checks.map(check => check.capa_id)), userNameMap([...checks.flatMap(check => [check.checked_by_user_id, check.released_by]), ...activity.map(row => row.actor_user_id)])])
  const today = todayIn(timeZone)
  const now = new Date()
  const waiting = checks.filter(check => check.result === 'unsafe' && !check.released_at)

  const row = (check: DockCheck) => {
    const capa = check.capa_id ? capas.get(check.capa_id) : null

    return (
      <li key={check.id} id={'check-' + check.id} className='flex flex-col gap-2 rounded-md border p-3' data-dock-check={check.check_number} data-dock-check-result={check.result}>
        <div className='flex flex-wrap items-center justify-between gap-2'>
          <span className='flex flex-wrap items-center gap-2 font-medium'>
            <DockResultBadge result={check.result} released={Boolean(check.released_at)} />
            {check.check_number} · trailer {check.trailer_number}
            {check.carrier ? ` (${check.carrier})` : ''}
          </span>
          <span className='text-textSecondary text-xs'>
            {DOCK_OPERATION_LABELS[check.operation as DockOperation] || check.operation} · {formatWhen(check.checked_at, timeZone)}
            {check.checked_by_user_id ? ` · ${names.get(check.checked_by_user_id) || 'a user'}` : ''}
          </span>
        </div>
        {check.problems.length ? (
          <ul className='text-error list-disc pl-5 text-sm'>
            {check.problems.map(problem => (
              <li key={problem}>{problem}</li>
            ))}
          </ul>
        ) : null}
        {check.released_at ? (
          <p className='text-textSecondary text-xs'>
            Released {formatWhen(check.released_at, timeZone)}
            {check.released_by ? ` by ${names.get(check.released_by) || 'a user'}` : ''}
          </p>
        ) : check.result === 'unsafe' && unsafeDockOverdue(check, now) ? (
          <p className='text-error text-xs font-semibold'>Still at the dock after 2 hours.</p>
        ) : null}
        {capa ? (
          <p className='text-xs'>
            Corrective action{' '}
            <Link href={'/corrective-actions/' + capa.id} className='text-primary hover:underline' data-dock-capa={capa.action_number}>
              {capa.action_number}
            </Link>{' '}
            ({capa.status.replace(/_/g, ' ')})
          </p>
        ) : null}
        <div className='flex flex-wrap gap-2'>
          {!check.released_at && here.inspect ? <ReleaseTrailerButton checkId={check.id} trailer={check.trailer_number} /> : null}
          {check.result === 'unsafe' && !check.capa_id && here.manage ? (
            <OpenCapaButton subject='dock_check' subjectId={check.id} defaultTitle={`Fix unsafe dock conditions at door ${dock.door_number}`} defaultSeverity='high' people={people} today={today} />
          ) : null}
        </div>
      </li>
    )
  }

  return (
    <div className='flex flex-col gap-6'>
      <WarehouseTabs active='docks' canManage={page.canSettings} />
      <div className='flex flex-wrap items-start justify-between gap-3'>
        <div>
          <p className='text-textSecondary text-sm'>
            <Link href='/warehouse/docks' className='hover:underline'>
              Docks
            </Link>
          </p>
          <h1 className='text-textPrimary mt-1 flex flex-wrap items-center gap-3 text-3xl font-bold' data-dock-heading={dock.door_number}>
            Door {dock.door_number}
            <Badge size='sm' variant={dock.status === 'in_service' ? 'tonalSuccess' : 'destructive'}>
              {DOCK_STATUS_LABELS[dock.status] || dock.status}
            </Badge>
          </h1>
          <p className='text-textSecondary mt-1'>
            {locations.get(dock.location_id) || ''}
            {zone ? ` · ${zone.name}` : ''}
          </p>
        </div>
        <div className='flex flex-wrap gap-2'>
          {here.inspect && dock.status === 'in_service' ? (
            <Button asChild>
              <Link href={`/warehouse/docks/${dock.id}/check`} data-dock-check-start>
                Dock check
              </Link>
            </Button>
          ) : null}
          {here.manage ? (
            <Button asChild variant='outline'>
              <Link href={`/warehouse/docks/${dock.id}/edit`} data-dock-edit>
                Edit
              </Link>
            </Button>
          ) : null}
        </div>
      </div>

      <Card>
        <CardContent className='pt-6'>
          <dl className='grid gap-3 text-sm md:grid-cols-3'>
            <Detail label='Leveler or plate'>{LEVELER_TYPE_LABELS[dock.leveler_type as LevelerType] || dock.leveler_type}</Detail>
            <Detail label='Plate rating'>{dock.plate_capacity_lb ? `${dock.plate_capacity_lb} lb` : ''}</Detail>
            <Detail label='Trailers held by'>{RESTRAINT_LABELS[dock.restraint as Restraint] || dock.restraint}</Detail>
            <Detail label='Dock lights'>{dock.has_lights ? 'Yes' : 'No'}</Detail>
            <Detail label='Driver signal light'>{dock.has_signal_light ? 'Yes' : 'No'}</Detail>
            {dock.notes ? <Detail label='Notes'>{dock.notes}</Detail> : null}
          </dl>
        </CardContent>
      </Card>

      <Card data-dock-waiting-card>
        <CardHeader>
          <CardTitle className='text-lg'>
            Unsafe trailers still at the door <span className='text-textSecondary text-sm font-normal'>({waiting.length})</span>
          </CardTitle>
        </CardHeader>
        <CardContent>{waiting.length ? <ul className='flex flex-col gap-2'>{waiting.map(row)}</ul> : <p className='text-textSecondary text-sm'>None.</p>}</CardContent>
      </Card>

      <Card data-dock-checks>
        <CardHeader>
          <CardTitle className='text-lg'>Recent checks</CardTitle>
        </CardHeader>
        <CardContent>
          {checks.length ? (
            <ul className='flex flex-col gap-2'>{checks.filter(check => !waiting.includes(check)).map(row)}</ul>
          ) : (
            <p className='text-textSecondary text-sm'>No checks yet.</p>
          )}
        </CardContent>
      </Card>

      <WarehouseQrCard organizationId={organizationId} targetType='warehouse_dock' targetId={dock.id} canCreate={here.manage && page.canCreateQr} />

      <Card>
        <CardHeader>
          <CardTitle className='text-lg'>Activity</CardTitle>
        </CardHeader>
        <CardContent className='text-sm'>
          {activity.length ? (
            <ul className='flex flex-col gap-1'>
              {activity.map(item => (
                <li key={item.id}>
                  <span className='text-textSecondary text-xs'>{formatWhen(item.created_at, timeZone)}</span> {item.message}
                </li>
              ))}
            </ul>
          ) : (
            <p className='text-textSecondary'>No activity yet.</p>
          )}
        </CardContent>
      </Card>
    </div>
  )
}

export default DockPage
