import type { Metadata } from 'next'
import Link from 'next/link'
import { Button } from '@repo/ui/components/ui/button'

import { GenerateTasksButton } from '@/components/sanitation/SanitationButtons'
import { formatDateTime, SanitationHeader, SanitationTabs, TaskStatusBadge } from '@/components/sanitation/SanitationBits'
import { companyTimeZone, listAreas, locationNames } from '@/lib/forgeSanitation'
import { listTasks, namesFor, personnelForUser, TASK_FILTERS } from '@/lib/forgeSanitationCleaning'
import type { TaskFilter } from '@/lib/forgeSanitationCleaning'
import { isUuid } from '@/lib/forgeSanitationRules'
import { sanitationPage } from '@/lib/forgeSanitationServer'

export const metadata: Metadata = { title: 'Cleaning tasks' }

/** Port slice 30b: cleaning tasks from the master schedule (and one-off tasks), open first by default. */
const TasksPage = async ({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) => {
  const page = await sanitationPage()
  const params = await searchParams
  const filter = (Object.keys(TASK_FILTERS).includes(params.filter as string) ? params.filter : 'open') as TaskFilter
  const mineOnly = params.mine === '1'
  const scheduleId = isUuid(params.schedule) ? (params.schedule as string) : null
  const me = await personnelForUser(page.organizationId, page.userId)

  const [rows, locations, areas, timeZone] = await Promise.all([
    listTasks({ organizationId: page.organizationId, grant: page.grant, filter, personnelId: mineOnly ? me || '00000000-0000-0000-0000-000000000000' : null, scheduleId }),
    locationNames(page.organizationId),
    listAreas(page.organizationId, page.grant, true),
    companyTimeZone(page.organizationId)
  ])

  const people = await namesFor('forge_personnel', page.organizationId, rows.map(row => row.assigned_personnel_id))
  const areaNames = new Map(areas.map(area => [area.id, area.name]))

  const link = (next: Record<string, string>) => {
    const query = new URLSearchParams({ ...(filter !== 'open' ? { filter } : {}), ...(mineOnly ? { mine: '1' } : {}), ...(scheduleId ? { schedule: scheduleId } : {}), ...next })

    for (const [key, value] of [...query.entries()]) if (!value) query.delete(key)

    return '/sanitation/tasks' + (query.toString() ? '?' + query : '')
  }

  return (
    <div className='flex flex-col gap-6'>
      <SanitationHeader title='Cleaning' description='Cleaning tasks from the master sanitation schedule: clean, sign, then verify.'>
        {page.rights.manage ? (
          <>
            <GenerateTasksButton />
            <Button asChild variant='outline'>
              <Link href='/sanitation/tasks/new' data-new-task-link>
                New one-off task
              </Link>
            </Button>
          </>
        ) : null}
      </SanitationHeader>
      <SanitationTabs active='tasks' />
      <div className='flex flex-wrap gap-2 text-sm'>
        {Object.entries(TASK_FILTERS).map(([key, item]) => (
          <Link key={key} href={link({ filter: key === 'open' ? '' : key })} className={'rounded-md border px-3 py-1 ' + (filter === key ? 'border-primary text-primary' : '')}>
            {item.label}
          </Link>
        ))}
        {me ? (
          <>
            <span className='text-textSecondary self-center px-2'>|</span>
            <Link href={link({ mine: mineOnly ? '' : '1' })} className={'rounded-md border px-3 py-1 ' + (mineOnly ? 'border-primary text-primary' : '')} data-mine>
              Assigned to me
            </Link>
          </>
        ) : null}
      </div>
      {rows.length ? (
        <div className='overflow-x-auto rounded-md border'>
          <table className='w-full text-sm' data-tasks>
            <thead className='bg-muted/50 text-left'>
              <tr>
                <th className='p-2'>Number</th>
                <th className='p-2'>Cleaning</th>
                <th className='p-2'>Where</th>
                <th className='p-2'>Assigned to</th>
                <th className='p-2'>Due</th>
                <th className='p-2'>Status</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(row => (
                <tr key={row.id} className='border-t' data-task-row={row.task_number}>
                  <td className='p-2 font-medium'>
                    <Link href={'/sanitation/tasks/' + row.id} className='text-primary hover:underline'>
                      {row.task_number}
                    </Link>
                  </td>
                  <td className='p-2'>
                    {row.title}
                    {row.requires_loto ? <span className='text-destructive'> · lockout</span> : null}
                    {row.reclean_count ? <span className='text-textSecondary'> · recleaned {row.reclean_count}×</span> : null}
                  </td>
                  <td className='p-2'>
                    {locations.get(row.location_id)}
                    {row.area_id ? ` · ${areaNames.get(row.area_id) || ''}` : ''}
                  </td>
                  <td className='p-2'>{row.assigned_personnel_id ? people.get(row.assigned_personnel_id) : 'Anyone'}</td>
                  <td className='p-2'>{formatDateTime(row.due_at, timeZone)}</td>
                  <td className='p-2'>
                    <TaskStatusBadge status={row.status} dueAt={row.due_at} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className='text-textSecondary'>No cleaning tasks match.</p>
      )}
    </div>
  )
}

export default TasksPage
