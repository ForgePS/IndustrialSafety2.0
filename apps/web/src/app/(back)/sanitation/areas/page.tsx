import type { Metadata } from 'next'
import Link from 'next/link'
import { Button } from '@repo/ui/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@repo/ui/components/ui/card'

import { StandardZonesButton } from '@/components/sanitation/SanitationButtons'
import { SanitationHeader, SanitationTabs } from '@/components/sanitation/SanitationBits'
import { companyLocations, covers, listAreas, listZones, locationsIn } from '@/lib/forgeSanitation'
import { AREA_TYPES } from '@/lib/forgeSanitationRules'
import type { AreaType } from '@/lib/forgeSanitationRules'
import { sanitationPage } from '@/lib/forgeSanitationServer'

export const metadata: Metadata = { title: 'Sanitation zones and areas' }

/**
 * Port slice 30a: each location's sanitation zones (Z1 food contact to Z4 remote, or the company's own) and the areas
 * inspected in them. Priority housekeeping areas are held to the dust action level.
 */
const AreasPage = async () => {
  const page = await sanitationPage()
  const { organizationId, rights, grant } = page
  const [all, zones, areas] = await Promise.all([companyLocations(organizationId), listZones(organizationId, grant), listAreas(organizationId, grant)])
  const locations = locationsIn(grant, all)

  return (
    <div className='flex flex-col gap-6'>
      <SanitationHeader title='Zones and areas' description='What gets inspected at each location, grouped into sanitation zones.'>
        {rights.manage ? (
          <>
            <Button asChild>
              <Link href='/sanitation/areas/new' data-new-area>
                Add area
              </Link>
            </Button>
            <Button asChild variant='outline'>
              <Link href='/sanitation/zones/new' data-new-zone>
                Add zone
              </Link>
            </Button>
          </>
        ) : null}
      </SanitationHeader>
      <SanitationTabs active='areas' />
      {locations.length ? (
        locations.map(location => {
          const here = zones.filter(zone => zone.location_id === location.id)
          const hereAreas = areas.filter(area => area.location_id === location.id)
          const manage = covers(rights.manage, location.id)
          const groups = [...here.map(zone => ({ zone, areas: hereAreas.filter(area => area.zone_id === zone.id) })), { zone: null, areas: hereAreas.filter(area => !area.zone_id) }]

          return (
            <Card key={location.id} data-area-location={location.name}>
              <CardHeader className='flex flex-row flex-wrap items-center justify-between gap-2'>
                <CardTitle className='text-lg'>{location.name}</CardTitle>
                {manage ? (
                  <span className='flex flex-wrap items-center gap-3 text-sm'>
                    {!here.length ? <StandardZonesButton locationId={location.id} /> : null}
                    <Link href={'/sanitation/areas/new?location=' + location.id} className='text-primary hover:underline'>
                      Add an area here
                    </Link>
                  </span>
                ) : null}
              </CardHeader>
              <CardContent className='flex flex-col gap-4 text-sm'>
                {!here.length && !hereAreas.length ? <p className='text-textSecondary'>No zones or areas yet.</p> : null}
                {groups
                  .filter(group => group.zone || group.areas.length)
                  .map(group => (
                    <div key={group.zone?.id || 'none'} className='flex flex-col gap-2' data-zone={group.zone?.code || group.zone?.name || 'none'}>
                      <div className='flex flex-wrap items-center gap-2'>
                        <span className='font-semibold'>{group.zone ? `${group.zone.code ? group.zone.code + ': ' : ''}${group.zone.name}` : 'No zone'}</span>
                        {group.zone?.is_food_contact ? <span className='text-textSecondary'>· food contact</span> : null}
                        {group.zone && manage ? (
                          <Link href={`/sanitation/zones/${group.zone.id}/edit`} className='text-primary hover:underline'>
                            Edit
                          </Link>
                        ) : null}
                      </div>
                      {group.zone?.description ? <p className='text-textSecondary'>{group.zone.description}</p> : null}
                      {group.areas.length ? (
                        <ul className='flex flex-col gap-1 pl-4'>
                          {group.areas.map(area => (
                            <li key={area.id} className='flex flex-wrap items-center gap-2' data-area={area.name}>
                              <Link href={'/sanitation/areas/' + area.id} className='font-medium hover:underline'>
                                {area.name}
                              </Link>
                              <span className='text-textSecondary'>{AREA_TYPES[area.area_type as AreaType] || area.area_type}</span>
                              {area.building ? <span className='text-textSecondary'>· {area.building}</span> : null}
                              {area.is_priority ? <span className='text-destructive'>· priority housekeeping</span> : null}
                              <Link href={'/sanitation/inspections?area=' + area.id} className='text-primary hover:underline'>
                                Inspections
                              </Link>
                              {covers(rights.inspect, location.id) ? (
                                <Link href={'/sanitation/inspections/new?area=' + area.id} className='text-primary hover:underline'>
                                  Inspect
                                </Link>
                              ) : null}
                              {manage ? (
                                <Link href={`/sanitation/areas/${area.id}/edit`} className='text-primary hover:underline'>
                                  Edit
                                </Link>
                              ) : null}
                            </li>
                          ))}
                        </ul>
                      ) : group.zone ? (
                        <p className='text-textSecondary pl-4'>No areas in this zone.</p>
                      ) : null}
                    </div>
                  ))}
              </CardContent>
            </Card>
          )
        })
      ) : (
        <p className='text-textSecondary'>No locations.</p>
      )}
    </div>
  )
}

export default AreasPage
