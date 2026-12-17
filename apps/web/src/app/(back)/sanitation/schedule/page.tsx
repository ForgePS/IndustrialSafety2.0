import type { Metadata } from 'next'
import Link from 'next/link'
import { Button } from '@repo/ui/components/ui/button'
import { Badge } from '@repo/ui/components/ui/badge'

import { GenerateTasksButton } from '@/components/sanitation/SanitationButtons'
import { formatDateTime, SanitationHeader, SanitationTabs } from '@/components/sanitation/SanitationBits'
import { companyTimeZone, covers, listAreas, locationNames } from '@/lib/forgeSanitation'
import { listSchedules, namesFor } from '@/lib/forgeSanitationCleaning'
import { FREQUENCIES } from '@/lib/forgeSanitationRules'
import { sanitationPage } from '@/lib/forgeSanitationServer'

export const metadata: Metadata = { title: 'Master sanitation schedule' }

/** Port slice 30b: the master sanitation schedule: what is cleaned, how often, by whom, and when it is next due. */
const SchedulePage = async () => {
  const page = await sanitationPage()

  const [rows, locations, areas, timeZone] = await Promise.all([
    listSchedules(page.organizationId, page.grant),
    locationNames(page.organizationId),
    listAreas(page.organizationId, page.grant, true),
    companyTimeZone(page.organizationId)
  ])

  const people = await namesFor('forge_personnel', page.organizationId, rows.map(row => row.assigned_personnel_id))
  const areaNames = new Map(areas.map(area => [area.id, area.name]))

  return (
    <div className='flex flex-col gap-6'>
      <SanitationHeader title='Master sanitation schedule' description='Each entry makes a cleaning task when it is due; the next one is scheduled once it is made.'>
        {page.rights.manage ? (
          <>
            <GenerateTasksButton />
            <Button asChild>
              <Link href='/sanitation/schedule/new' data-new-schedule>
                Add to the schedule
              </Link>
            </Button>
          </>
        ) : null}
      </SanitationHeader>
      <SanitationTabs active='schedule' />
      {rows.length ? (
        <div className='overflow-x-auto rounded-md border'>
          <table className='w-full text-sm' data-schedules>
            <thead className='bg-muted/50 text-left'>
              <tr>
                <th className='p-2'>What is cleaned</th>
                <th className='p-2'>Where</th>
                <th className='p-2'>How often</th>
                <th className='p-2'>Assigned to</th>
                <th className='p-2'>Next due</th>
                <th className='p-2'>Last done</th>
                <th className='p-2'></th>
              </tr>
            </thead>
            <tbody>
              {rows.map(row => (
                <tr key={row.id} className='border-t' data-schedule-row={row.title}>
                  <td className='p-2'>
                    <span className='font-medium'>{row.title}</span>
                    <span className='ml-2 inline-flex flex-wrap gap-1'>
                      {row.status === 'paused' ? <Badge size='sm'>Paused</Badge> : null}
                      {row.requires_loto ? (
                        <Badge size='sm' className='bg-destructive text-destructive-foreground'>
                          Lockout
                        </Badge>
                      ) : null}
                      {row.food_contact ? <Badge size='sm'>Food contact</Badge> : null}
                      {row.confined_space ? <Badge size='sm'>Confined space</Badge> : null}
                    </span>
                  </td>
                  <td className='p-2'>
                    {locations.get(row.location_id)}
                    {row.area_id ? ` · ${areaNames.get(row.area_id) || ''}` : ''}
                  </td>
                  <td className='p-2'>{FREQUENCIES[row.frequency as keyof typeof FREQUENCIES] || row.frequency}</td>
                  <td className='p-2'>{row.assigned_personnel_id ? people.get(row.assigned_personnel_id) : 'Anyone'}</td>
                  <td className='p-2'>{formatDateTime(row.next_due_at, timeZone)}</td>
                  <td className='p-2'>{formatDateTime(row.last_completed_at, timeZone) || 'Not yet'}</td>
                  <td className='p-2 whitespace-nowrap'>
                    <Link href={'/sanitation/tasks?filter=all&schedule=' + row.id} className='text-primary mr-3 hover:underline'>
                      Tasks
                    </Link>
                    {covers(page.rights.manage, row.location_id) ? (
                      <Link href={'/sanitation/schedule/' + row.id + '/edit'} className='text-primary hover:underline'>
                        Edit
                      </Link>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className='text-textSecondary'>Nothing is on the master sanitation schedule yet.</p>
      )}
    </div>
  )
}

export default SchedulePage
