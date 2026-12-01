import type { Metadata } from 'next'
import Link from 'next/link'
import { Card, CardContent, CardHeader, CardTitle } from '@repo/ui/components/ui/card'

import { WarehouseTabs } from '@/components/warehouse/WarehouseBadges'
import { companyForklifts, companyTimeZone, listDamage, listRacks, listZones } from '@/lib/forgeWarehouseAccess'
import {
  countBy,
  DAMAGE_CAUSE_LABELS,
  formatDate,
  lastMonths,
  REPEAT_IMPACT_COUNT,
  REPEAT_IMPACT_DAYS,
  repeatImpactRacks,
  severeShare,
  todayIn
} from '@/lib/forgeWarehouseRules'
import type { DamageCause } from '@/lib/forgeWarehouseRules'
import { warehousePage } from '@/lib/forgeWarehouseServer'

export const metadata: Metadata = { title: 'Rack collisions' }

const Breakdown = ({ title, rows, name, empty }: { title: string; rows: { key: string; label: React.ReactNode; count: number }[]; name: string; empty: string }) => {
  const peak = Math.max(1, ...rows.map(row => row.count))

  return (
    <Card data-collisions-section={name}>
      <CardHeader>
        <CardTitle className='text-lg'>{title}</CardTitle>
      </CardHeader>
      <CardContent>
        {rows.length ? (
          <table className='w-full text-sm'>
            <tbody>
              {rows.map(row => (
                <tr key={row.key} className='border-t first:border-t-0' data-collisions-row={row.key}>
                  <td className='py-1 pr-2'>{row.label}</td>
                  <td className='w-12 py-1 pr-2 text-right font-medium' data-collisions-count>
                    {row.count}
                  </td>
                  <td className='w-1/3 py-1'>
                    <div className='bg-primary h-3 rounded' style={{ width: `${(row.count / peak) * 100}%` }} aria-hidden />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className='text-textSecondary text-sm'>{empty}</p>
        )}
      </CardContent>
    </Card>
  )
}

/**
 * Port slice 24d: forklift-to-rack collision analytics over the last 12 months of rack damage at the locations the
 * person can see: impacts by month, zone, forklift and cause, racks with repeat impacts (REPEAT_IMPACT_COUNT or more in
 * REPEAT_IMPACT_DAYS days) and the share graded red or amber. Every damage record counts as one impact.
 */
const WarehouseCollisionsPage = async () => {
  const page = await warehousePage()
  const { organizationId, grant } = page

  const [timeZone, racks, zones] = await Promise.all([companyTimeZone(organizationId), listRacks({ organizationId, grant, includeRemoved: true }), listZones({ organizationId, grant, includeArchived: true })])

  const today = todayIn(timeZone)
  const months = lastMonths(today, 12)
  const damage = await listDamage({ organizationId, rackIds: racks.map(rack => rack.id), since: months[0] + '-01' })
  const forklifts = damage.some(item => item.forklift_id) ? await companyForklifts(organizationId, null, damage.map(item => item.forklift_id)) : []

  const rackById = new Map(racks.map(rack => [rack.id, rack]))
  const zoneName = new Map(zones.map(zone => [zone.id, zone.name]))
  const forkliftName = new Map(forklifts.map(item => [item.id, item.name]))
  const share = severeShare(damage)
  const forkliftImpacts = damage.filter(item => item.cause === 'forklift_impact')
  const repeats = repeatImpactRacks(damage, today)

  const byMonth = months.map(month => {
    const rows = damage.filter(item => item.reported_on.startsWith(month))

    return { month, total: rows.length, forklift: rows.filter(item => item.cause === 'forklift_impact').length, severe: rows.filter(item => item.severity !== 'green').length }
  })

  const peak = Math.max(1, ...byMonth.map(row => row.total))

  const byZone = countBy(damage, item => rackById.get(item.rack_id)?.zone_id || null).map(row => ({ key: row.key || 'none', label: row.key ? zoneName.get(row.key) || 'Zone' : 'No zone', count: row.count }))

  const byForklift = countBy(forkliftImpacts, item => item.forklift_id).map(row => ({
    key: row.key || 'unnamed',
    label: row.key ? (
      <Link href={'/forklifts/trucks/' + row.key} className='text-primary hover:underline'>
        {forkliftName.get(row.key) || 'Forklift'}
      </Link>
    ) : (
      'Forklift not named'
    ),
    count: row.count
  }))

  const byCause = countBy(damage, item => item.cause).map(row => ({ key: row.key, label: DAMAGE_CAUSE_LABELS[row.key as DamageCause] || row.key, count: row.count }))

  const tiles = [
    { key: 'impacts', label: 'Rack damage, last 12 months', value: String(damage.length) },
    { key: 'forklift', label: 'Forklift impacts', value: String(forkliftImpacts.length) },
    { key: 'severe', label: 'Graded red or amber', value: `${share.percent}%`, extra: `${share.red} red · ${share.amber} amber` },
    { key: 'repeat', label: `Racks hit ${REPEAT_IMPACT_COUNT}+ times in ${REPEAT_IMPACT_DAYS} days`, value: String(repeats.length) }
  ]

  return (
    <div className='flex flex-col gap-6'>
      <div>
        <h1 className='text-textPrimary text-3xl font-bold'>Rack collisions</h1>
        <p className='text-textSecondary mt-2'>
          Where racks are being hit, by what, and how badly. Every damage record counts as one impact; record the cause and, for a forklift, which truck when you report or inspect.
        </p>
      </div>
      <WarehouseTabs active='collisions' canManage={page.canSettings} />

      <div className='grid gap-4 sm:grid-cols-2 lg:grid-cols-4' data-collisions-tiles>
        {tiles.map(tile => (
          <div key={tile.key} className='rounded-md border p-4' data-collisions-tile={tile.key}>
            <p className='text-sm font-semibold'>{tile.label}</p>
            <p className='text-2xl font-bold' data-tile-value>
              {tile.value}
            </p>
            {tile.extra ? <p className='text-textSecondary text-xs'>{tile.extra}</p> : null}
          </div>
        ))}
      </div>

      <Card data-collisions-section='months'>
        <CardHeader>
          <CardTitle className='text-lg'>Impacts by month</CardTitle>
        </CardHeader>
        <CardContent>
          <table className='w-full text-sm'>
            <thead>
              <tr className='text-textSecondary text-left text-xs'>
                <th className='py-1 pr-2 font-medium'>Month</th>
                <th className='py-1 pr-2 font-medium'>Impacts</th>
                <th className='py-1 pr-2 font-medium'>Forklift</th>
                <th className='py-1 pr-2 font-medium'>Red or amber</th>
                <th className='w-1/2 py-1 font-medium'>
                  <span className='sr-only'>Bar</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {byMonth.map(row => (
                <tr key={row.month} className='border-t' data-collisions-month={row.month}>
                  <td className='py-1 pr-2'>{new Date(row.month + '-15T12:00:00Z').toLocaleDateString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' })}</td>
                  <td className='py-1 pr-2' data-month-total>
                    {row.total}
                  </td>
                  <td className='py-1 pr-2' data-month-forklift>
                    {row.forklift}
                  </td>
                  <td className='py-1 pr-2'>{row.severe}</td>
                  <td className='py-1'>
                    <div className='flex h-3 w-full overflow-hidden rounded' aria-hidden>
                      <div className='bg-destructive' style={{ width: `${(row.severe / peak) * 100}%` }} />
                      <div className='bg-success' style={{ width: `${((row.total - row.severe) / peak) * 100}%` }} />
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </CardContent>
      </Card>

      <Card data-collisions-section='repeat'>
        <CardHeader>
          <CardTitle className='text-lg'>
            Racks with repeat impacts{' '}
            <span className='text-textSecondary text-sm font-normal'>
              ({REPEAT_IMPACT_COUNT} or more in {REPEAT_IMPACT_DAYS} days)
            </span>
          </CardTitle>
        </CardHeader>
        <CardContent>
          {repeats.length ? (
            <ul className='flex flex-col gap-2 text-sm'>
              {repeats.map(row => {
                const rack = rackById.get(row.rack_id)

                return (
                  <li key={row.rack_id} className='flex flex-wrap items-baseline justify-between gap-2' data-collisions-repeat={rack?.rack_number}>
                    <Link href={'/warehouse/racks/' + row.rack_id} className='text-primary font-medium hover:underline'>
                      {rack ? `${rack.rack_number} ${rack.label}` : 'Rack'}
                    </Link>
                    <span className='text-textSecondary text-xs'>
                      <span className='text-error font-semibold' data-repeat-count>
                        {row.count} impacts
                      </span>{' '}
                      · {formatDate(row.first_on)} to {formatDate(row.last_on)}
                      {rack?.zone_id ? ` · ${zoneName.get(rack.zone_id) || ''}` : ''}
                    </span>
                  </li>
                )
              })}
            </ul>
          ) : (
            <p className='text-textSecondary text-sm'>No rack was hit more than once in the last {REPEAT_IMPACT_DAYS} days.</p>
          )}
          <p className='text-textSecondary mt-3 text-xs'>A rack hit again and again usually needs column protectors, end-of-aisle guards, a wider aisle or slower traffic there.</p>
        </CardContent>
      </Card>

      <div className='grid gap-6 lg:grid-cols-3'>
        <Breakdown title='By zone' rows={byZone} name='zones' empty='No rack damage in the last 12 months.' />
        <Breakdown title='By forklift' rows={byForklift} name='forklifts' empty='No forklift impacts in the last 12 months.' />
        <Breakdown title='By cause' rows={byCause} name='causes' empty='No rack damage in the last 12 months.' />
      </div>
    </div>
  )
}

export default WarehouseCollisionsPage
