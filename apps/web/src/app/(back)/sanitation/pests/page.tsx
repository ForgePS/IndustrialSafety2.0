import type { Metadata } from 'next'
import Link from 'next/link'
import { Button } from '@repo/ui/components/ui/button'

import { ActivityBadge, formatDateTime, SanitationHeader, SanitationTabs } from '@/components/sanitation/SanitationBits'
import { companyTimeZone, locationNames } from '@/lib/forgeSanitation'
import { listPestChecks, listPestDevices } from '@/lib/forgeSanitationField'
import { DEVICE_TYPES, deviceDue, TARGET_PESTS } from '@/lib/forgeSanitationRules'
import { sanitationPage } from '@/lib/forgeSanitationServer'

export const metadata: Metadata = { title: 'Pest control' }

/** Port slice 30c: pest devices with their next check, and recent pest activity. */
const PestsPage = async ({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) => {
  const page = await sanitationPage()
  const params = await searchParams
  const tab = params.tab === 'activity' ? 'activity' : 'devices'

  const [devices, checks, locations, timeZone] = await Promise.all([
    listPestDevices(page.organizationId, page.grant),
    tab === 'activity' ? listPestChecks({ organizationId: page.organizationId, grant: page.grant, activityOnly: true }) : Promise.resolve([]),
    locationNames(page.organizationId),
    companyTimeZone(page.organizationId)
  ])

  const deviceById = new Map(devices.map(device => [device.id, device]))
  const now = new Date()

  return (
    <div className='flex flex-col gap-6'>
      <SanitationHeader title='Pest control' description='Traps, bait stations and light traps, their checks, and any activity found.'>
        <div className='flex flex-wrap gap-2'>
          {page.rights.inspect ? (
            <Button asChild variant='outline'>
              <Link href='/sanitation/pests/check' data-new-pest-sighting>
                Record pest activity
              </Link>
            </Button>
          ) : null}
          {page.rights.manage ? (
            <Button asChild>
              <Link href='/sanitation/pests/new' data-new-pest-device>
                Add a device
              </Link>
            </Button>
          ) : null}
        </div>
      </SanitationHeader>
      <SanitationTabs active='pests' />
      <div className='flex flex-wrap gap-2 text-sm'>
        <Link href='/sanitation/pests' className={'rounded-md border px-3 py-1 ' + (tab === 'devices' ? 'border-primary text-primary' : '')}>
          Devices
        </Link>
        <Link href='/sanitation/pests?tab=activity' className={'rounded-md border px-3 py-1 ' + (tab === 'activity' ? 'border-primary text-primary' : '')}>
          Activity found
        </Link>
      </div>
      {tab === 'devices' ? (
        devices.length ? (
          <div className='overflow-x-auto rounded-md border'>
            <table className='w-full text-sm' data-pest-devices>
              <thead className='bg-muted/50 text-left'>
                <tr>
                  <th className='p-2'>Device</th>
                  <th className='p-2'>Type</th>
                  <th className='p-2'>Placement</th>
                  <th className='p-2'>Last checked</th>
                  <th className='p-2'>Next check</th>
                </tr>
              </thead>
              <tbody>
                {devices.map(device => (
                  <tr key={device.id} className='border-t' data-pest-device-row={device.device_number}>
                    <td className='p-2 font-medium'>
                      <Link href={'/sanitation/pests/' + device.id} className='text-primary hover:underline'>
                        {device.device_number}
                      </Link>
                      {device.status === 'inactive' ? <span className='text-textSecondary'> · inactive</span> : null}
                    </td>
                    <td className='p-2'>
                      {DEVICE_TYPES[device.device_type as keyof typeof DEVICE_TYPES] || device.device_type} · {TARGET_PESTS[device.target_pest as keyof typeof TARGET_PESTS]}
                    </td>
                    <td className='p-2'>
                      {locations.get(device.location_id)}
                      {device.placement ? ' · ' + device.placement : ''}
                    </td>
                    <td className='p-2'>{formatDateTime(device.last_checked_at, timeZone) || 'Never'}</td>
                    <td className={'p-2 ' + (deviceDue(device, now) ? 'text-destructive font-medium' : '')} data-due={deviceDue(device, now) ? 'yes' : undefined}>
                      {formatDateTime(device.next_check_at, timeZone)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className='text-textSecondary'>No pest devices yet.</p>
        )
      ) : checks.length ? (
        <div className='overflow-x-auto rounded-md border'>
          <table className='w-full text-sm' data-pest-activity>
            <thead className='bg-muted/50 text-left'>
              <tr>
                <th className='p-2'>When</th>
                <th className='p-2'>Where</th>
                <th className='p-2'>Activity</th>
                <th className='p-2'>Details</th>
                <th className='p-2'>Finding</th>
              </tr>
            </thead>
            <tbody>
              {checks.map(check => (
                <tr key={check.id} className='border-t'>
                  <td className='p-2'>{formatDateTime(check.observed_at, timeZone)}</td>
                  <td className='p-2'>
                    {locations.get(check.location_id)}
                    {check.device_id ? ' · ' + (deviceById.get(check.device_id)?.device_number || 'removed device') : ''}
                  </td>
                  <td className='p-2'>
                    <ActivityBadge level={check.activity_level} />
                  </td>
                  <td className='p-2'>
                    {[TARGET_PESTS[check.pest_category as keyof typeof TARGET_PESTS], check.species, check.number_observed != null ? `${check.number_observed} seen` : null, check.nesting && 'nesting', check.product_exposure && 'product exposed']
                      .filter(Boolean)
                      .join(' · ')}
                  </td>
                  <td className='p-2'>
                    {check.finding_id ? (
                      <Link href={'/sanitation/findings/' + check.finding_id} className='text-primary hover:underline'>
                        Open
                      </Link>
                    ) : (
                      '—'
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className='text-textSecondary'>No pest activity recorded.</p>
      )}
    </div>
  )
}

export default PestsPage
