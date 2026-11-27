import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@repo/ui/components/ui/card'

import CraneIncidentLinks from '@/components/cranes/CraneIncidentLinks'
import { DueBadge, RiggingStatusBadge } from '@/components/cranes/CraneStatusBadge'
import CraneTabs from '@/components/cranes/CraneTabs'
import RiggingActionButtons from '@/components/cranes/RiggingActionButtons'
import { Detail } from '@/components/permits/PermitDetails'
import { formatWhen } from '@/components/permits/format'
import {
  companyPersonnel,
  companyTimeZone,
  craneRights,
  listRiggingInspections,
  loadActivity,
  loadCraneSettings,
  loadRigging,
  locationNames,
  personnelForUser,
  riggingRightsAt,
  userNameMap
} from '@/lib/forgeCraneAccess'
import { criteriaFor, effectiveCapacity, formatDate, formatLb, inspectionDue, RIGGING_CATEGORY_LABELS, RIGGING_TYPES, todayIn } from '@/lib/forgeCraneRules'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

export const metadata: Metadata = { title: 'Rigging item' }

const HITCH_ROWS = [
  { hitch: 'vertical', label: 'Vertical' },
  { hitch: 'choker', label: 'Choker' },
  { hitch: 'basket', label: 'Basket' }
]

const ANGLES = [90, 60, 45]

/** Port slice 20: one rigging item: rated load (with hitch and angle capacities for slings), inspections and history. */
const RiggingPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params
  const context = await requireTenantPermission('cranes.view')
  const organizationId = context.activeOrganization.id
  const userId = context.user.id
  const rights = await craneRights(organizationId, userId, context.access)
  const item = await loadRigging(organizationId, rights, id)

  if (!item) notFound()

  const here = riggingRightsAt(rights, item.location_id)

  const [timeZone, locations, inspections, activity, settings, own, people] = await Promise.all([
    companyTimeZone(organizationId),
    locationNames(organizationId),
    listRiggingInspections(organizationId, item.id),
    loadActivity({ riggingItemId: item.id }),
    loadCraneSettings(organizationId),
    personnelForUser(organizationId, userId),
    here.manage ? companyPersonnel(organizationId) : Promise.resolve([])
  ])

  const users = await userNameMap([...activity.map(row => row.actor_user_id), item.status_changed_by])
  const today = todayIn(timeZone)
  const earliest = new Date(Date.parse(today + 'T00:00:00Z') - 90 * 86400_000).toISOString().slice(0, 10)
  const due = inspectionDue(item.last_inspected_on, settings.rigging_inspection_months, today, settings.expiry_notice_days)
  const criteria = criteriaFor(item.item_type)
  const sling = item.category === 'sling'
  const typeLabel = RIGGING_TYPES[item.item_type]?.label || item.item_type

  // A failed inspection stores its findings' keys ("cuts, red_core; notes"); show their labels.
  const [head, ...tail] = (item.status_reason || '').split('; ')
  const keys = head.split(', ')
  const reason = keys.every(key => key in criteria) ? [keys.map(key => criteria[key]).join(', '), ...tail].join('; ') : item.status_reason

  return (
    <div className='flex flex-col gap-6' data-rigging-page={item.tag_number}>
      <div className='flex flex-wrap items-start justify-between gap-4'>
        <div>
          <Link href='/cranes/rigging' className='text-primary text-sm hover:underline'>
            ← Rigging
          </Link>
          <div className='mt-1 flex flex-wrap items-center gap-3'>
            <h1 className='text-textPrimary text-3xl font-bold'>{item.tag_number}</h1>
            <RiggingStatusBadge status={item.status} />
          </div>
          <p className='text-textSecondary mt-2' data-rigging-summary>
            {typeLabel} · {formatLb(item.wll_lb)}
            {sling ? ' vertical' : ''}
            {item.description ? ` · ${item.description}` : ''}
          </p>
        </div>
        <div className='flex flex-wrap gap-2'>
          <RiggingActionButtons
            riggingId={item.id}
            status={item.status}
            criteria={criteria}
            canInspect={here.inspect}
            canManage={here.manage}
            own={own ? { id: own.id, name: own.name } : null}
            people={people.map(person => ({ id: person.id, name: person.name }))}
            today={today}
            earliest={earliest}
          />
          {here.manage && item.status !== 'destroyed' ? (
            <Button asChild variant='outline'>
              <Link href={`/cranes/rigging/${item.id}/edit`}>Edit</Link>
            </Button>
          ) : null}
        </div>
      </div>
      <CraneTabs active='rigging' canManage={Boolean(rights.manage)} />

      {item.status !== 'in_service' ? (
        <div className='border-error bg-error/10 text-error rounded-md border-2 p-4' data-rigging-banner={item.status}>
          <p className='text-lg font-bold'>{item.status === 'destroyed' ? 'DESTROYED. This item may never be used again.' : 'REMOVED FROM SERVICE. Do not use this item.'}</p>
          <p className='mt-1 text-sm' data-rigging-reason>
            {reason || 'No reason given'} · {users.get(item.status_changed_by || '') || ''} {formatWhen(item.status_changed_at, timeZone)}
          </p>
        </div>
      ) : null}

      <div className='grid gap-4 md:grid-cols-2'>
        <Card>
          <CardHeader>
            <CardTitle>Item</CardTitle>
          </CardHeader>
          <CardContent>
            <dl className='grid gap-4 sm:grid-cols-2'>
              <Detail label='Type'>{`${typeLabel} (${RIGGING_CATEGORY_LABELS[item.category]})`}</Detail>
              <Detail label={sling ? 'Rated load, vertical' : 'Rated load'}>{formatLb(item.wll_lb)}</Detail>
              <Detail label='Location'>{item.location_id ? locations.get(item.location_id) || '' : 'Shared'}</Detail>
              <Detail label='Length'>{item.length_ft === null ? '' : `${item.length_ft} ft`}</Detail>
              <Detail label='Size'>{item.size || ''}</Detail>
              <Detail label='Grade'>{item.grade || ''}</Detail>
              <Detail label='Manufacturer'>{item.manufacturer || ''}</Detail>
              <Detail label='Serial number'>{item.serial_number || ''}</Detail>
              <Detail label='In service since'>{formatDate(item.in_service_on)}</Detail>
            </dl>
            {item.notes ? <p className='mt-4 whitespace-pre-wrap text-sm'>{item.notes}</p> : null}
          </CardContent>
        </Card>
        <Card data-rigging-due={due.standing}>
          <CardHeader>
            <CardTitle>Periodic inspection</CardTitle>
          </CardHeader>
          <CardContent className='flex flex-col gap-1 text-sm'>
            {item.status === 'in_service' ? <DueBadge standing={due.standing} dueOn={due.dueOn} /> : null}
            <p className='text-textSecondary' data-rigging-last-inspected>
              {item.last_inspected_on ? `Last passed ${formatDate(item.last_inspected_on)}. Every ${settings.rigging_inspection_months} months.` : 'No inspection on record.'}
            </p>
          </CardContent>
        </Card>
      </div>

      {sling ? (
        <Card>
          <CardHeader>
            <CardTitle>Rated capacity by hitch and sling angle</CardTitle>
          </CardHeader>
          <CardContent className='overflow-x-auto'>
            <table className='w-full max-w-xl border-collapse text-sm' data-capacity-table>
              <thead>
                <tr className='border-b text-left'>
                  <th className='px-3 py-2 font-semibold'>Hitch</th>
                  {ANGLES.map(angle => (
                    <th key={angle} className='px-3 py-2 font-semibold'>
                      {angle}°
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {HITCH_ROWS.map(row => (
                  <tr key={row.hitch} className='border-b last:border-0' data-capacity-row={row.hitch}>
                    <td className='px-3 py-2 font-medium'>{row.label}</td>
                    {ANGLES.map(angle => (
                      <td key={angle} className='px-3 py-2' data-capacity-angle={angle}>
                        {formatLb(effectiveCapacity(item.item_type, item.wll_lb, row.hitch, angle))}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
            <p className='text-textSecondary mt-2 text-xs'>One sling, angle measured from horizontal (ASME B30.9). Never use a sling angle under 30°.</p>
          </CardContent>
        </Card>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>Inspections</CardTitle>
        </CardHeader>
        <CardContent className='overflow-x-auto p-0'>
          {inspections.length ? (
            <table className='w-full border-collapse text-sm' data-rigging-inspections>
              <thead>
                <tr className='border-b text-left'>
                  <th className='px-4 py-2 font-semibold'>Date</th>
                  <th className='px-4 py-2 font-semibold'>Inspector</th>
                  <th className='px-4 py-2 font-semibold'>Result</th>
                  <th className='px-4 py-2 font-semibold'>Findings</th>
                </tr>
              </thead>
              <tbody>
                {inspections.map(row => (
                  <tr key={row.id} className='border-b last:border-0' data-rigging-inspection={row.result}>
                    <td className='px-4 py-2'>{formatDate(row.inspected_on)}</td>
                    <td className='px-4 py-2'>{row.inspector_name}</td>
                    <td className='px-4 py-2'>
                      <span className={row.result === 'fail' ? 'text-error font-semibold' : ''}>{row.result === 'pass' ? 'Passed' : 'Failed'}</span>
                      {row.removed_from_service ? <span className='text-error text-xs'> · removed from service</span> : null}
                      {row.returned_to_service ? <span className='text-xs'> · returned to service</span> : null}
                    </td>
                    <td className='px-4 py-2 text-xs'>
                      {(row.findings || []).map((key: string) => criteria[key] || key).join('; ')}
                      {row.notes ? <p className='text-textSecondary'>{row.notes}</p> : null}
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

      <CraneIncidentLinks organizationId={organizationId} subject={{ column: 'rigging_item_id', id: item.id }} canEdit={here.manage} />

      <Card>
        <CardHeader>
          <CardTitle>History</CardTitle>
        </CardHeader>
        <CardContent>
          {activity.length ? (
            <ul className='flex flex-col gap-1 text-sm' data-rigging-history>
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

export default RiggingPage
