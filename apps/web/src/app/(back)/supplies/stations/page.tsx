import type { Metadata } from 'next'
import Link from 'next/link'
import { Badge } from '@repo/ui/components/ui/badge'
import { Button } from '@repo/ui/components/ui/button'
import { Card, CardContent } from '@repo/ui/components/ui/card'

import { SupplyHeader, SupplyTabs } from '@/components/supplies/SupplyBadges'
import { nameMaps } from '@/lib/forgeSupplyAccess'
import { listStations } from '@/lib/forgeSupplyRequests'
import { STATION_CATALOG_LABELS } from '@/lib/forgeSupplyRules'
import type { StationCatalogMode } from '@/lib/forgeSupplyRules'
import { supplyPage } from '@/lib/forgeSupplyServer'

export const metadata: Metadata = { title: 'Supply request stations' }

/** Port slice 28b: QR request stations. Each one's QR sticker lets people ask for supplies from a supply room. */
const StationsPage = async ({
  searchParams
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) => {
  const params = await searchParams
  const page = await supplyPage()
  const archived = params.archived === '1'

  const [stations, names] = await Promise.all([
    listStations(page.organizationId, page.grant, { archived }),
    nameMaps(page.organizationId)
  ])

  return (
    <div className='flex flex-col gap-6'>
      <SupplyHeader
        title='Request stations'
        description='Put a station’s QR code where people need supplies. Scanning it lets them ask the supply room for what they need.'
      >
        {page.rights.manage ? (
          <Button asChild>
            <Link href='/supplies/stations/new'>Add station</Link>
          </Button>
        ) : null}
        <Button asChild variant='outline'>
          <Link href={archived ? '/supplies/stations' : '/supplies/stations?archived=1'}>
            {archived ? 'Current stations' : 'Archived'}
          </Link>
        </Button>
      </SupplyHeader>
      <SupplyTabs active='stations' canManage={page.canCatalog} />
      <Card>
        <CardContent className='overflow-x-auto p-0'>
          {stations.length ? (
            <table className='w-full text-sm'>
              <thead className='text-textSecondary border-b text-left text-xs uppercase'>
                <tr>
                  <th className='px-3 py-2'>Station</th>
                  <th className='px-3 py-2'>Supply room</th>
                  <th className='px-3 py-2'>Offers</th>
                  <th className='px-3 py-2'>Who can use it</th>
                </tr>
              </thead>
              <tbody>
                {stations.map(station => (
                  <tr key={station.id} className='border-b last:border-0' data-station-row={station.name}>
                    <td className='px-3 py-2'>
                      <Link href={'/supplies/stations/' + station.id} className='font-medium hover:underline'>
                        {station.name}
                      </Link>
                      {station.status === 'inactive' ? (
                        <Badge size='sm' className='bg-muted text-textSecondary ml-2'>
                          Paused
                        </Badge>
                      ) : null}
                      {station.work_area ? (
                        <span className='text-textSecondary block text-xs'>{station.work_area}</span>
                      ) : null}
                    </td>
                    <td className='px-3 py-2'>{names.rooms.get(station.supply_location_id)}</td>
                    <td className='px-3 py-2'>{STATION_CATALOG_LABELS[station.catalog_mode as StationCatalogMode]}</td>
                    <td className='px-3 py-2'>
                      {station.allow_contractors ? 'Anyone, including contractors' : 'Employees'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className='text-textSecondary p-4 text-sm'>
              {archived ? 'No archived stations.' : 'No request stations yet.'}
            </p>
          )}
        </CardContent>
      </Card>
    </div>
  )
}

export default StationsPage
