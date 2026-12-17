import type { Metadata } from 'next'
import Link from 'next/link'
import { redirect } from 'next/navigation'
import { TbFileImport } from 'react-icons/tb'
import { Button } from '@repo/ui/components/ui/button'
import { Card, CardContent } from '@repo/ui/components/ui/card'

import { formatWhen, ImportStatusBadge, ImportTabs } from '@/components/imports/ImportBits'
import { importRights, runnableTypes } from '@/lib/forgeImportAccess'
import { IMPORT_STATUS_LABELS, IMPORT_STATUSES, IMPORT_TYPE_LABELS, IMPORT_TYPES } from '@/lib/forgeImportRules'
import { IMPORT_LIST_LIMIT, listImportJobs, userNames } from '@/lib/forgeImportServer'
import ListCapNote from '@/components/common/ListCapNote'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

export const metadata: Metadata = { title: 'Import Center' }

const field = 'bg-background rounded-md border px-3 py-2 text-sm'

/** Port slice 23: import history: status, type, counts, who and when. */
const ImportsPage = async ({ searchParams }: { searchParams: Promise<{ type?: string; status?: string }> }) => {
  const context = await requireTenantPermission('imports.view')
  const rights = importRights(context.access)

  if (!rights.view) redirect('/dashboard')
  const params = await searchParams
  const type = (IMPORT_TYPES as readonly string[]).includes(params.type || '') ? params.type : undefined
  const status = (IMPORT_STATUSES as readonly string[]).includes(params.status || '') ? params.status : undefined
  const jobs = await listImportJobs(context.activeOrganization.id, { type, status })
  const names = await userNames(jobs.map(job => job.created_by))
  const canRun = runnableTypes(rights).length > 0

  return (
    <div className='flex flex-col gap-6'>
      <div className='flex flex-wrap items-start justify-between gap-4'>
        <div>
          <h1 className='text-textPrimary text-3xl font-bold'>Import Center</h1>
          <p className='text-textSecondary mt-2'>Bring people, locations, training records, vehicles, chemicals, storage racks and dock doors in from CSV or Excel. Check the file first; nothing is saved until you run it.</p>
        </div>
        {canRun ? (
          <Button asChild>
            <Link href='/imports/new' data-new-import>
              <TbFileImport />
              New import
            </Link>
          </Button>
        ) : null}
      </div>
      <ImportTabs active='history' canRun={canRun} canManage={rights.manage} />
      <form className='flex flex-wrap items-end gap-3' method='get'>
        <label className='flex flex-col gap-1 text-sm font-medium'>
          Type
          <select name='type' defaultValue={type || ''} className={field}>
            <option value=''>All</option>
            {IMPORT_TYPES.map(item => (
              <option key={item} value={item}>
                {IMPORT_TYPE_LABELS[item]}
              </option>
            ))}
          </select>
        </label>
        <label className='flex flex-col gap-1 text-sm font-medium'>
          Status
          <select name='status' defaultValue={status || ''} className={field}>
            <option value=''>All</option>
            {IMPORT_STATUSES.map(item => (
              <option key={item} value={item}>
                {IMPORT_STATUS_LABELS[item]}
              </option>
            ))}
          </select>
        </label>
        <Button type='submit' variant='outline' size='sm'>
          Filter
        </Button>
      </form>
      <ListCapNote count={jobs.length} limit={IMPORT_LIST_LIMIT} what='imports' hint='Filter by type or status to see older ones.' />
      {jobs.length ? (
        <Card>
          <CardContent className='overflow-x-auto p-0'>
            <table className='w-full border-collapse text-sm' data-import-list>
              <thead>
                <tr className='border-b text-left'>
                  <th className='px-4 py-2 font-semibold'>Import</th>
                  <th className='px-4 py-2 font-semibold'>Type</th>
                  <th className='px-4 py-2 font-semibold'>Status</th>
                  <th className='px-4 py-2 font-semibold'>Rows</th>
                  <th className='px-4 py-2 font-semibold'>Result</th>
                  <th className='px-4 py-2 font-semibold'>Uploaded</th>
                </tr>
              </thead>
              <tbody>
                {jobs.map(job => (
                  <tr key={job.id} className='border-b align-top last:border-0' data-import-row={job.job_number}>
                    <td className='px-4 py-2'>
                      <Link href={'/imports/' + job.id} className='text-primary font-medium hover:underline'>
                        {job.job_number}
                      </Link>
                      <p className='text-textSecondary text-xs'>{job.file_name}</p>
                    </td>
                    <td className='px-4 py-2'>{IMPORT_TYPE_LABELS[job.import_type]}</td>
                    <td className='px-4 py-2'>
                      <ImportStatusBadge status={job.status} />
                    </td>
                    <td className='px-4 py-2'>
                      {job.total_rows}
                      {job.invalid_rows ? <span className='text-error text-xs'> ({job.invalid_rows} with problems)</span> : null}
                    </td>
                    <td className='px-4 py-2 text-xs'>
                      {job.started_at ? (
                        <>
                          {job.created_count} created, {job.updated_count} updated, {job.skipped_count} skipped
                          {job.failed_count ? <span className='text-error'>, {job.failed_count} failed</span> : null}
                          {job.rolled_back_count ? <span>, {job.rolled_back_count} rolled back</span> : null}
                        </>
                      ) : (
                        <span className='text-textSecondary'>
                          {job.to_create} to create, {job.to_update} to update
                        </span>
                      )}
                    </td>
                    <td className='px-4 py-2 text-xs'>
                      {names.get(job.created_by || '') || 'Unknown user'}
                      <p className='text-textSecondary'>{formatWhen(job.created_at)}</p>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </CardContent>
        </Card>
      ) : (
        <p className='text-textSecondary text-sm' data-import-empty>
          No imports yet.
        </p>
      )}
    </div>
  )
}

export default ImportsPage
