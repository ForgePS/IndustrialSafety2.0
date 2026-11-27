import type { Metadata } from 'next'
import Link from 'next/link'
import { Button } from '@repo/ui/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@repo/ui/components/ui/card'

import { ArchiveZoneButton } from '@/components/warehouse/WarehouseActionButtons'
import { WarehouseTabs } from '@/components/warehouse/WarehouseBadges'
import { companyLocations, covers, listZones, locationsIn, zoneProblemsFromDb } from '@/lib/forgeWarehouseAccess'
import { aisleNeeded, SPRINKLER_TYPE_LABELS, TRAFFIC_LABELS, ZONE_TYPE_LABELS } from '@/lib/forgeWarehouseRules'
import type { SprinklerType, Traffic, ZoneType } from '@/lib/forgeWarehouseRules'
import { warehousePage } from '@/lib/forgeWarehouseServer'

export const metadata: Metadata = { title: 'Warehouse zones' }

/** Port slice 24: zones per location with their aisle, traffic, sprinkler clearance and mezzanine problems. */
const ZonesPage = async () => {
  const page = await warehousePage()
  const { organizationId, rights, grant } = page
  const [locations, zones, problems] = await Promise.all([companyLocations(organizationId), listZones({ organizationId, grant }), zoneProblemsFromDb(organizationId)])
  const byZone = new Map<string, typeof problems>()

  for (const problem of problems) byZone.set(problem.zone_id, [...(byZone.get(problem.zone_id) || []), problem])
  const visible = locationsIn(grant, locations).filter(location => zones.some(zone => zone.location_id === location.id) || covers(rights.manage, location.id))

  return (
    <div className='flex flex-col gap-6'>
      <div className='flex flex-wrap items-start justify-between gap-3'>
        <div>
          <h1 className='text-textPrimary text-3xl font-bold'>Zones</h1>
          <p className='text-textSecondary mt-2'>Storage areas, aisles, docks and mezzanines: aisle widths for the vehicles, pedestrian separation and sprinkler clearance (OSHA 1910.176(a), 1910.22; NFPA 13).</p>
        </div>
        {rights.manage ? (
          <Button asChild>
            <Link href='/warehouse/zones/new' data-new-zone>
              Add zone
            </Link>
          </Button>
        ) : null}
      </div>
      <WarehouseTabs active='zones' canManage={page.canSettings} />
      {visible.length ? (
        visible.map(location => {
          const here = zones.filter(zone => zone.location_id === location.id)
          const canManage = covers(rights.manage, location.id)

          return (
            <Card key={location.id} data-zone-location={location.name}>
              <CardHeader className='flex flex-row flex-wrap items-center justify-between gap-2'>
                <CardTitle className='text-lg'>{location.name}</CardTitle>
                {canManage ? (
                  <Link href={'/warehouse/zones/new?location=' + location.id} className='text-primary text-sm hover:underline'>
                    Add a zone here
                  </Link>
                ) : null}
              </CardHeader>
              <CardContent>
                {here.length ? (
                  <ul className='flex flex-col gap-3 text-sm'>
                    {here.map(zone => {
                      const list = byZone.get(zone.id) || []
                      const needed = aisleNeeded(zone.traffic as Traffic, zone.widest_vehicle_in)

                      return (
                        <li key={zone.id} className='flex flex-col gap-1 rounded-md border p-3' data-zone-row={zone.name} data-zone-problems={list.length}>
                          <div className='flex flex-wrap items-center justify-between gap-2'>
                            <span className='font-medium'>
                              {zone.name} <span className='text-textSecondary font-normal'>· {ZONE_TYPE_LABELS[zone.zone_type as ZoneType] || zone.zone_type}</span>
                            </span>
                            {canManage ? (
                              <span className='flex gap-2'>
                                <Button asChild size='sm' variant='outline'>
                                  <Link href={`/warehouse/zones/${zone.id}/edit`} data-zone-edit={zone.name}>
                                    Edit
                                  </Link>
                                </Button>
                                <ArchiveZoneButton zoneId={zone.id} name={zone.name} />
                              </span>
                            ) : null}
                          </div>
                          <span className='text-textSecondary text-xs'>
                            {TRAFFIC_LABELS[zone.traffic as Traffic] || zone.traffic}
                            {zone.aisle_width_in ? ` · aisle ${zone.aisle_width_in} in` : ''}
                            {needed ? ` (needs ${needed} in)` : ''} · sprinklers {SPRINKLER_TYPE_LABELS[zone.sprinkler_type as SprinklerType] || zone.sprinkler_type}
                            {zone.max_stack_height_in ? ` · storage to ${zone.max_stack_height_in} in` : ''}
                          </span>
                          {list.length ? (
                            <ul className='text-warning list-disc pl-5'>
                              {list.map(problem => (
                                <li key={problem.code} data-zone-db-problem={problem.code}>
                                  {problem.message}
                                </li>
                              ))}
                            </ul>
                          ) : (
                            <span className='text-success text-xs'>No layout problems.</span>
                          )}
                        </li>
                      )
                    })}
                  </ul>
                ) : (
                  <p className='text-textSecondary text-sm'>No zones here yet.</p>
                )}
              </CardContent>
            </Card>
          )
        })
      ) : (
        <p className='text-textSecondary text-sm'>No zones yet.</p>
      )}
    </div>
  )
}

export default ZonesPage
