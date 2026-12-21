import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@repo/ui/components/ui/card'

import { Detail } from '@/components/permits/PermitDetails'
import { formatWhen } from '@/components/permits/format'
import { LoadCheck, OffloadButton, OpenCapaButton, RemoveRackButton, RepairButton } from '@/components/warehouse/WarehouseActionButtons'
import { DueBadge, RackStatusBadge, SeverityBadge, WarehouseTabs } from '@/components/warehouse/WarehouseBadges'
import WarehouseQrCard from '@/components/warehouse/WarehouseQrCard'
import {
  capaSummaries,
  companyForklifts,
  companyPersonnel,
  companyTimeZone,
  listDamage,
  listRackInspections,
  loadActivity,
  loadRack,
  loadWarehouseSettings,
  loadZone,
  locationNames,
  rackStandingFromDb,
  rightsAt,
  userNameMap
} from '@/lib/forgeWarehouseAccess'
import {
  COMPONENT_LABELS,
  DAMAGE_CAUSE_LABELS,
  DAMAGE_STATUS_LABELS,
  dueState,
  formatDate,
  MEASUREMENT_KIND_LABELS,
  RACK_TYPE_LABELS,
  REPORTED_VIA_LABELS,
  todayIn,
  WAREHOUSE_RACK_CHECKLIST,
  ZONE_TYPE_LABELS
} from '@/lib/forgeWarehouseRules'
import { appPath } from '@/lib/appPath'
import type { Component, DamageCause, MeasurementKind, RackType, ZoneType } from '@/lib/forgeWarehouseRules'
import { warehousePage } from '@/lib/forgeWarehouseServer'

export const metadata: Metadata = { title: 'Rack' }

const yes = (value: boolean) => (value ? 'Yes' : 'No')

/**
 * Port slice 24: one rack: what is wrong with it now (forge_warehouse_rack_standing), its plaque and capacities, due
 * inspections, the damage with offload, repair and corrective actions, the inspection history, a "can this load go
 * here" check, its QR sticker and its activity.
 */
const RackPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params
  const page = await warehousePage()
  const { organizationId } = page
  const rack = await loadRack(organizationId, id)

  if (!rack) notFound()
  const here = rightsAt(page.rights, rack.location_id)

  if (!here.view) notFound()

  const [standingMap, zone, damage, inspections, activity, settings, timeZone, locations, people] = await Promise.all([
    rackStandingFromDb(organizationId, rack.id),
    rack.zone_id ? loadZone(organizationId, rack.zone_id) : Promise.resolve(null),
    listDamage({ organizationId, rackIds: [rack.id] }),
    listRackInspections(organizationId, rack.id),
    loadActivity(organizationId, { rackId: rack.id }),
    loadWarehouseSettings(organizationId),
    companyTimeZone(organizationId),
    locationNames(organizationId),
    here.manage ? companyPersonnel(organizationId) : Promise.resolve([])
  ])

  const standing = standingMap.get(rack.id)
  const today = todayIn(timeZone)

  const [capas, names, forklifts] = await Promise.all([
    capaSummaries(organizationId, damage.map(item => item.capa_id)),
    userNameMap([...damage.flatMap(item => [item.reported_by_user_id, item.offloaded_by, item.repaired_by]), ...inspections.map(item => item.inspector_user_id), ...activity.map(item => item.actor_user_id)]),
    damage.some(item => item.forklift_id) ? companyForklifts(organizationId, null, damage.map(item => item.forklift_id)) : Promise.resolve([])
  ])

  const forkliftName = new Map(forklifts.map(item => [item.id, item.name]))

  const removed = rack.status === 'removed'
  const open = damage.filter(item => item.status === 'open')
  const closed = damage.filter(item => item.status !== 'open')
  const blocked = rack.status === 'out_of_service' ? 'The rack is out of service: nothing goes on it until the red damage is repaired.' : null

  return (
    <div className='flex flex-col gap-6'>
      <WarehouseTabs active='racks' canManage={page.canSettings} />
      <div className='flex flex-wrap items-start justify-between gap-3'>
        <div>
          <p className='text-textSecondary text-sm'>
            <Link href='/warehouse/racks' className='hover:underline'>
              Racks
            </Link>{' '}
            / {rack.rack_number}
          </p>
          <h1 className='text-textPrimary mt-1 flex flex-wrap items-center gap-3 text-3xl font-bold' data-rack-heading={rack.rack_number}>
            {rack.label} <RackStatusBadge status={rack.status} />
          </h1>
          <p className='text-textSecondary mt-1'>
            {RACK_TYPE_LABELS[rack.rack_type as RackType] || rack.rack_type} · {locations.get(rack.location_id) || ''}
            {zone ? ` · ${zone.name}` : ''}
          </p>
        </div>
        {!removed ? (
          <div className='flex flex-wrap gap-2'>
            {here.inspect || here.manage ? (
              <Button asChild>
                <Link href={`/warehouse/racks/${rack.id}/inspect`} data-rack-inspect>
                  Inspect
                </Link>
              </Button>
            ) : null}
            {here.report || here.inspect || here.manage ? (
              <Button asChild variant='outline'>
                <Link href={`/warehouse/racks/${rack.id}/report`} data-rack-report>
                  Report damage
                </Link>
              </Button>
            ) : null}
            {here.manage ? (
              <>
                <Button asChild variant='outline'>
                  <Link href={`/warehouse/racks/${rack.id}/edit`} data-rack-edit>
                    Edit
                  </Link>
                </Button>
                <RemoveRackButton rackId={rack.id} />
              </>
            ) : null}
          </div>
        ) : null}
      </div>

      {removed ? (
        <p className='rounded-md border p-3 text-sm' data-rack-removed>
          Removed{rack.removed_note ? `: ${rack.removed_note}` : '.'}
        </p>
      ) : null}
      {rack.status === 'out_of_service' ? (
        <p className='border-error text-error rounded-md border p-3 text-sm font-semibold' data-rack-oos>
          Out of service. Offload and isolate the damaged bays; nothing is stored here until the red damage is repaired.
        </p>
      ) : rack.status === 'restricted' ? (
        <p className='border-warning text-warning rounded-md border p-3 text-sm' data-rack-restricted>
          Restricted: amber damage must be repaired by its due date. Don&apos;t reload bays once they are emptied.
        </p>
      ) : null}

      {standing && !removed ? (
        <Card data-rack-standing>
          <CardHeader>
            <CardTitle className='text-lg'>Standing</CardTitle>
          </CardHeader>
          <CardContent className='flex flex-col gap-3 text-sm'>
            <div className='flex flex-wrap gap-2'>
              <DueBadge state={dueState(standing.internal_due_on, today, settings.reminder_days)} dueOn={standing.internal_due_on} label='Internal inspection' />
              <DueBadge state={dueState(standing.expert_due_on, today, settings.reminder_days)} dueOn={standing.expert_due_on} label='Expert inspection' />
            </div>
            {standing.problems.length ? (
              <ul className='text-warning flex list-disc flex-col gap-1 pl-5' data-rack-problems={standing.problems.length}>
                {standing.problems.map(problem => (
                  <li key={problem}>{problem}</li>
                ))}
              </ul>
            ) : (
              <p className='text-success'>No problems.</p>
            )}
          </CardContent>
        </Card>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle className='text-lg'>Plaque and set-up</CardTitle>
        </CardHeader>
        <CardContent>
          <dl className='grid gap-3 text-sm md:grid-cols-3'>
          <Detail label='Rack number'>{rack.rack_number}</Detail>
          <Detail label='Manufacturer'>{rack.manufacturer || ''}</Detail>
          <Detail label='Installed'>{formatDate(rack.installed_on)}</Detail>
          <Detail label='Bays'>{rack.bays ?? ''}</Detail>
          <Detail label='Beam levels'>{rack.levels ?? ''}</Detail>
          <Detail label='Capacity per beam level'>{rack.beam_capacity_lb ? `${rack.beam_capacity_lb} lb` : 'Not recorded'}</Detail>
          <Detail label='Capacity per bay'>{rack.bay_capacity_lb ? `${rack.bay_capacity_lb} lb` : 'Not recorded'}</Detail>
          <Detail label='Top of storage'>{rack.top_of_storage_in ? `${rack.top_of_storage_in} in` : ''}</Detail>
          <Detail label='Flue space'>{rack.flue_space_in !== null ? `${rack.flue_space_in} in` : ''}</Detail>
          <Detail label='Load plaque posted'>{yes(rack.load_plaque_posted)}</Detail>
          <Detail label='Anchored'>{yes(rack.anchored)}</Detail>
          <Detail label='Column protectors'>{yes(rack.column_protection)}</Detail>
          <Detail label='End-of-aisle guards'>{yes(rack.end_of_aisle_guards)}</Detail>
          {zone ? (
            <Detail label='Zone'>{`${zone.name} (${ZONE_TYPE_LABELS[zone.zone_type as ZoneType] || zone.zone_type}${zone.sprinkler_deflector_in ? `, sprinklers at ${zone.sprinkler_deflector_in} in` : ''})`}</Detail>
          ) : null}
          {rack.notes ? <Detail label='Notes'>{rack.notes}</Detail> : null}
          </dl>
        </CardContent>
      </Card>

      {!removed ? (
        <Card data-rack-load-check>
          <CardHeader>
            <CardTitle className='text-lg'>Can this load go here?</CardTitle>
          </CardHeader>
          <CardContent>
            <LoadCheck beamCapacityLb={rack.beam_capacity_lb} bayCapacityLb={rack.bay_capacity_lb} blocked={blocked} />
          </CardContent>
        </Card>
      ) : null}

      <Card data-rack-damage>
        <CardHeader>
          <CardTitle className='text-lg'>
            Damage <span className='text-textSecondary text-sm font-normal'>({open.length} open)</span>
          </CardTitle>
        </CardHeader>
        <CardContent className='flex flex-col gap-3 text-sm'>
          {[...open, ...closed].length ? (
            [...open, ...closed].map(item => {
              const capa = item.capa_id ? capas.get(item.capa_id) : null

              return (
                <div key={item.id} id={'damage-' + item.id} className='flex flex-col gap-2 rounded-md border p-3' data-damage-item={item.severity} data-damage-status={item.status}>
                  <div className='flex flex-wrap items-center justify-between gap-2'>
                    <span className='flex flex-wrap items-center gap-2 font-medium'>
                      <SeverityBadge severity={item.severity} />
                      {COMPONENT_LABELS[item.component as Component] || item.component}
                      {item.bay ? ` · bay ${item.bay}` : ''}
                      {item.level ? ` · level ${item.level}` : ''}
                    </span>
                    <span className='text-textSecondary text-xs'>
                      {DAMAGE_STATUS_LABELS[item.status] || item.status} · {REPORTED_VIA_LABELS[item.reported_via] || item.reported_via} {formatDate(item.reported_on)} by{' '}
                      {item.reported_by_user_id ? names.get(item.reported_by_user_id) || 'a user' : item.reporter_name || 'someone'}
                    </span>
                  </div>
                  <p>{item.description}</p>
                  {item.cause !== 'unknown' || item.forklift_id ? (
                    <p className='text-textSecondary text-xs' data-damage-cause={item.cause}>
                      Cause: {DAMAGE_CAUSE_LABELS[item.cause as DamageCause] || item.cause}
                      {item.forklift_id ? (
                        <>
                          {' · '}
                          <Link href={'/forklifts/trucks/' + item.forklift_id} className='text-primary hover:underline' data-damage-forklift={item.forklift_id}>
                            {forkliftName.get(item.forklift_id) || 'Forklift'}
                          </Link>
                        </>
                      ) : null}
                    </p>
                  ) : null}
                  {item.measurement_kind !== 'none' ? (
                    <p className='text-textSecondary text-xs'>
                      {MEASUREMENT_KIND_LABELS[item.measurement_kind as MeasurementKind] || item.measurement_kind}: {item.measurement_mm} mm{item.span_mm ? ` over a ${item.span_mm} mm span` : ''}
                    </p>
                  ) : null}
                  {item.photo_paths.length ? (
                    <p className='flex flex-wrap gap-2 text-xs'>
                      {item.photo_paths.map((path, index) => (
                        <a key={path} href={appPath(`/warehouse/racks/${rack.id}/photos?path=${encodeURIComponent(path)}`)} target='_blank' rel='noreferrer' className='text-primary hover:underline'>
                          Photo {index + 1}
                        </a>
                      ))}
                    </p>
                  ) : null}
                  {item.status === 'open' ? (
                    <p className='text-xs' data-damage-next>
                      {item.severity === 'red'
                        ? item.offloaded_at
                          ? `Offloaded ${formatWhen(item.offloaded_at, timeZone)}${item.offload_note ? ': ' + item.offload_note : ''}. Waiting for repair.`
                          : 'Offload the bays and isolate them now.'
                        : `Repair by ${formatDate(item.repair_due_on)}.`}
                    </p>
                  ) : item.status === 'repaired' ? (
                    <p className='text-textSecondary text-xs'>
                      Repaired {formatWhen(item.repaired_at, timeZone)}
                      {item.repaired_by ? ` by ${names.get(item.repaired_by) || 'a user'}` : ''}: {item.repair_note}
                    </p>
                  ) : null}
                  {capa ? (
                    <p className='text-xs'>
                      Corrective action{' '}
                      <Link href={'/corrective-actions/' + capa.id} className='text-primary hover:underline' data-damage-capa={capa.action_number}>
                        {capa.action_number}
                      </Link>{' '}
                      ({capa.status.replace(/_/g, ' ')})
                    </p>
                  ) : null}
                  {item.status === 'open' && !removed ? (
                    <div className='flex flex-wrap gap-2'>
                      {item.severity === 'red' && !item.offloaded_at && (here.inspect || here.manage) ? <OffloadButton damageId={item.id} /> : null}
                      {item.severity !== 'green' && here.manage && (item.severity !== 'red' || item.offloaded_at) ? <RepairButton damageId={item.id} /> : null}
                      {item.severity !== 'green' && here.manage && !item.capa_id ? (
                        <OpenCapaButton
                          subject='damage'
                          subjectId={item.id}
                          defaultTitle={`Repair ${item.severity} rack damage on ${rack.rack_number}`}
                          defaultSeverity={item.severity === 'red' ? 'high' : 'moderate'}
                          people={people}
                          today={today}
                        />
                      ) : null}
                    </div>
                  ) : null}
                </div>
              )
            })
          ) : (
            <p className='text-textSecondary'>No damage recorded.</p>
          )}
        </CardContent>
      </Card>

      <Card data-rack-inspections>
        <CardHeader>
          <CardTitle className='text-lg'>Inspections</CardTitle>
        </CardHeader>
        <CardContent className='text-sm'>
          {inspections.length ? (
            <ul className='flex flex-col gap-2'>
              {inspections.map(item => {
                const failed = WAREHOUSE_RACK_CHECKLIST.filter(check => item.checklist?.[check.key] === 'no')

                return (
                  <li key={item.id} className='flex flex-wrap items-baseline justify-between gap-2 border-b pb-2 last:border-b-0' data-inspection-row={item.kind}>
                    <span>
                      <span className='font-medium'>{item.kind === 'expert' ? 'Expert' : 'Internal'}</span> {formatDate(item.inspected_on)} ·{' '}
                      {item.inspector_name || (item.inspector_user_id ? names.get(item.inspector_user_id) : '') || 'Unknown'} ·{' '}
                      {item.result === 'damage_found' ? 'damage found' : 'no damage'}
                      {failed.length ? <span className='text-warning'> · failed: {failed.map(check => check.label).join('; ')}</span> : null}
                    </span>
                    <Link href={`/warehouse/racks/${rack.id}/print?inspection=${item.id}`} className='text-primary text-xs hover:underline' data-inspection-print>
                      Printable record
                    </Link>
                  </li>
                )
              })}
            </ul>
          ) : (
            <p className='text-textSecondary'>No inspections recorded yet.</p>
          )}
        </CardContent>
      </Card>

      {!removed ? <WarehouseQrCard organizationId={organizationId} targetType='warehouse_rack' targetId={rack.id} canCreate={here.manage && page.canCreateQr} /> : null}

      <Card data-rack-activity>
        <CardHeader>
          <CardTitle className='text-lg'>Activity</CardTitle>
        </CardHeader>
        <CardContent className='text-sm'>
          {activity.length ? (
            <ul className='flex flex-col gap-1'>
              {activity.map(row => (
                <li key={row.id}>
                  <span className='text-textSecondary text-xs'>{formatWhen(row.created_at, timeZone)}</span> {row.message}
                  {row.actor_user_id ? <span className='text-textSecondary text-xs'> · {names.get(row.actor_user_id) || 'a user'}</span> : null}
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

export default RackPage
