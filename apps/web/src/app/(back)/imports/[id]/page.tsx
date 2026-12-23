import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'
import { TbDownload } from 'react-icons/tb'
import { Button } from '@repo/ui/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@repo/ui/components/ui/card'

import { formatWhen, ImportStatusBadge, ImportTabs, RowStatusBadge } from '@/components/imports/ImportBits'
import { ImportApproval, ImportBackgroundToggle, ImportRetryButton, ImportRollback, ImportRunButton, ImportScanReview, ImportStartInBackground, ImportTakeOver } from '@/components/imports/ImportJobControls'
import ImportMappingForm from '@/components/imports/ImportMappingForm'
import { appPath } from '@/lib/appPath'
import type { ImportOptions } from '@/lib/forgeImportAdapters'
import { vehicleColumns } from '@/lib/forgeImportAdapters'
import { companyWideGrant, importRights, maySeePersonalData, runnableTypes, runProblem } from '@/lib/forgeImportAccess'
import {
  fieldsFor,
  importActionProblem,
  importRowLabel,
  IMPORT_TYPE_LABELS,
  mapImportHeaders,
  OPERATION_LABELS,
  PERSONAL_IMPORT_PERMISSION,
  personalHeaders,
  rollbackOpen,
  ROW_STATUS_LABELS,
  rowsLabel,
  SCAN_VERDICT_LABELS,
  scanPassed
} from '@/lib/forgeImportRules'
import {
  activeLocations,
  importFilePreview,
  importPersonnelChanges,
  loadImportJob,
  loadImportJournal,
  loadImportProfile,
  loadImportRows,
  loadImportSettings,
  importRunsAs,
  sameFileImports,
  takeOverProblem,
  userNames
} from '@/lib/forgeImportServer'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

export const metadata: Metadata = { title: 'Import' }

const STARTED = ['running', 'completed', 'completed_with_errors', 'failed', 'rolling_back', 'rolled_back', 'partially_rolled_back']
const ROW_FILTERS = ['all', 'invalid', 'warnings', 'names', 'duplicates', 'create', 'update', 'skip', 'created', 'updated', 'skipped', 'failed', 'rolled_back', 'rollback_refused']
const FILTER_LABELS: Record<string, string> = { all: 'All', warnings: 'With warnings', names: 'Name changes', duplicates: 'Matches a record', create: 'To create', update: 'To update', skip: 'To skip', ...ROW_STATUS_LABELS }
const MAX_SHOWN = 1000

const Stat = ({ label, value, name, tone }: { label: string; value: number; name: string; tone?: string }) => (
  <div className='flex flex-col' data-import-count={name}>
    <span className={'text-2xl font-semibold ' + (tone || 'text-textPrimary')}>{value}</span>
    <span className='text-textSecondary text-xs'>{label}</span>
  </div>
)

/**
 * Port slice 23: one import: column mapping, the checked preview (problems, warnings, matches and the planned
 * operation per row), approval, the run with progress, the results (retry, errors CSV), rollback and the journal.
 * Slice 23c: the malware scan result (a scan that couldn't finish waits for a manager's review; an infected or
 * suspicious file is quarantined, with no mapping, run or file), the sheet read from a workbook, and background runs.
 */
const ImportJobPage = async ({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ rows?: string }> }) => {
  const context = await requireTenantPermission('imports.view')
  const rights = importRights(context.access)

  if (!rights.view) redirect('/dashboard')
  const organizationId = context.activeOrganization.id
  const { id } = await params
  const job = await loadImportJob(organizationId, id)

  if (!job) notFound()
  const { rows: filterParam } = await searchParams
  const filter = ROW_FILTERS.includes(filterParam || '') ? (filterParam as string) : 'all'
  const type = job.import_type
  const started = STARTED.includes(job.status)
  const quarantined = job.status === 'quarantined'
  const passed = scanPassed(job.scan_verdict) && !quarantined
  const checked = job.status !== 'uploaded' && !quarantined

  const [settings, rows, journal, earlier, locations, profile] = await Promise.all([
    loadImportSettings(organizationId),
    checked ? loadImportRows(job.id) : Promise.resolve([]),
    loadImportJournal(job.id),
    sameFileImports(job),
    activeLocations(organizationId),
    loadImportProfile(organizationId, job.profile_id)
  ])

  const names = await userNames([job.created_by, job.approved_by, job.rollback_requested_by, job.scan_override_by, job.run_by, ...journal.map(entry => entry.actor_user_id)])

  const runIssue = runProblem(rights, type, job.options?.duplicate_mode)
  const canRun = !runIssue
  const userId = context.user.id

  // Private personnel columns are offered only to someone who may import them, and their values shown only to someone who may see them.
  const personalData = companyWideGrant(context.access, PERSONAL_IMPORT_PERMISSION)
  const initialMapping = Object.keys(job.mapping || {}).length ? job.mapping : mapImportHeaders(type, job.headers, (profile?.mapping as Record<string, string | null>) || {}, { personalData }).mapping
  const initialOptions = { ...(profile?.options || {}), ...(checked ? job.options : {}) }

  // The first value of each column, and (slice 23f) the location, department and position values that need matching.
  const { sample: firstValues, survey } =
    passed && ['uploaded', 'validated', 'awaiting_approval'].includes(job.status)
      ? await importFilePreview({ organizationId, userId, access: context.access }, job, initialMapping, { duplicate_mode: 'skip', ...(initialOptions as object) } as ImportOptions)
      : { sample: {} as Record<string, string>, survey: [] }

  const hidden = maySeePersonalData(context.access) ? new Set<string>() : personalHeaders(type, job.headers, initialMapping)
  const sample = Object.fromEntries(Object.entries(firstValues).map(([header, value]) => [header, value && hidden.has(header) ? 'Hidden' : value]))

  // Before the run: what each update would change. Only for someone who may open anyone's record, private details only if they may see them.
  const showChanges = checked && !started && type === 'personnel' && job.to_update > 0 && companyWideGrant(context.access, 'personnel.view')
  const changes = showChanges ? await importPersonnelChanges({ organizationId, userId, access: context.access }, job, rows, maySeePersonalData(context.access)) : null

  const shown = rows.filter(row => {
    if (filter === 'all') return true
    if (filter === 'names') return Boolean(changes?.get(row.id)?.some(change => ['first_name', 'last_name'].includes(change.key)))
    if (filter === 'warnings') return row.warnings.length > 0
    if (filter === 'duplicates') return Boolean(row.duplicate_of || row.duplicate_reason)
    if (['create', 'update', 'skip'].includes(filter)) return row.status !== 'invalid' && row.operation === filter

    return row.status === filter
  })

  const decideProblem = job.status === 'awaiting_approval' && rights.approve ? importActionProblem(job, 'approve', userId, settings) : null
  const rollbackTotal = job.created_count + job.updated_count
  const mayRollBack = rights.manage && rights.create[type]
  const errorsCount = job.invalid_rows + job.failed_count + job.rollback_refused_count
  const mayReviewScan = job.scan_verdict === 'failed' && !quarantined && rights.manage && job.created_by !== userId
  const background = job.run_in_background && ['running', 'rolling_back'].includes(job.status)

  // Slice 23e: a run whose person can no longer continue it can be taken over by someone who can.
  const takeOver = ['running', 'rolling_back'].includes(job.status) ? await takeOverProblem({ userId }, job) : null
  const runsAs = ['running', 'rolling_back'].includes(job.status) ? importRunsAs(job) : null
  const runsAsName = runsAs ? (await userNames([runsAs])).get(runsAs) || 'Unknown user' : null

  return (
    <div className='flex flex-col gap-6' data-import-page={job.job_number}>
      <div className='flex flex-wrap items-start justify-between gap-4'>
        <div>
          <p className='text-textSecondary text-sm'>
            <Link href='/imports' className='hover:underline'>
              Import Center
            </Link>{' '}
            / {job.job_number}
          </p>
          <h1 className='text-textPrimary mt-1 text-3xl font-bold'>
            {IMPORT_TYPE_LABELS[type]}: {job.file_name}
          </h1>
          <p className='text-textSecondary mt-2 text-sm'>
            Uploaded by {names.get(job.created_by || '') || 'Unknown user'} on {formatWhen(job.created_at)}
            {job.approved_by ? ` · Approved by ${names.get(job.approved_by) || 'Unknown user'} on ${formatWhen(job.approved_at)}` : ''}
          </p>
          <p className='text-textSecondary mt-1 text-sm' data-import-file-format={job.file_format}>
            {job.file_format === 'xlsx' ? 'Excel workbook' : 'CSV file'}
            {job.file_format === 'xlsx' && job.sheet_name ? (
              <>
                {' · Sheet '}
                <span className='text-textPrimary font-medium' data-import-sheet>
                  {job.sheet_name}
                </span>
              </>
            ) : null}
            {job.run_by ? ` · Run by ${names.get(job.run_by) || 'Unknown user'}` : ''}
          </p>
        </div>
        <ImportStatusBadge status={job.status} />
      </div>
      <ImportTabs active='history' canRun={runnableTypes(rights).length > 0} canManage={rights.manage} />

      {quarantined ? (
        <div className='border-error text-error rounded-md border p-4 text-sm' data-import-quarantined>
          <p className='font-semibold'>Quarantined: this file failed its malware scan.</p>
          <p className='mt-1'>
            {job.scan_detail ? job.scan_detail + '.' : 'The scanner flagged it.'} The file was not kept and nothing can be imported from it; this record stays as evidence. Check where the file came from, then upload a
            clean copy.
          </p>
        </div>
      ) : null}
      {job.scan_verdict === 'failed' && !quarantined ? (
        <div className='border-warning rounded-md border p-4 text-sm' data-import-scan-waiting>
          <p className='text-warning font-semibold'>Waiting for a scan review.</p>
          <p className='mt-1'>
            The malware scan couldn&apos;t finish ({job.scan_detail || 'no verdict'}), so the file stays closed until someone with imports.manage, other than the uploader, reviews it.
          </p>
          {mayReviewScan ? (
            <div className='mt-3'>
              <ImportScanReview jobId={job.id} />
            </div>
          ) : (
            <p className='text-textSecondary mt-2 text-xs'>{job.created_by === userId ? 'You uploaded it, so someone else reviews it.' : 'Ask an Import Center manager to review it.'}</p>
          )}
          {canRun && job.status === 'uploaded' ? (
            <div className='mt-3'>
              <ImportApproval jobId={job.id} canSubmit={false} canDecide={false} decideProblem={null} canCancel />
            </div>
          ) : null}
        </div>
      ) : null}

      {earlier.length ? (
        <p className='border-warning text-warning rounded-md border p-3 text-sm' data-same-file>
          This file was imported before ({earlier.map(item => item.job_number).join(', ')}). Running it again skips or updates the records it matches.
        </p>
      ) : null}
      {job.approval_note && job.status === 'validated' ? (
        <p className='border-warning text-warning rounded-md border p-3 text-sm' data-sent-back>
          Sent back: {job.approval_note}
        </p>
      ) : null}
      {runIssue && rights.run ? <p className='text-textSecondary text-sm'>{runIssue}</p> : null}

      {!started && passed && job.status !== 'canceled' ? (
        <Card data-import-step='mapping'>
          <CardHeader>
            <CardTitle>1. Match the columns</CardTitle>
          </CardHeader>
          <CardContent>
            <ImportMappingForm
              jobId={job.id}
              type={type}
              headers={job.headers}
              sample={sample}
              fields={fieldsFor(type, { personalData })}
              initialMapping={initialMapping}
              initialOptions={initialOptions as any}
              locations={locations}
              vehicleColumns={type === 'vehicles' ? vehicleColumns(job.headers) : null}
              editable={canRun && ['uploaded', 'validated', 'awaiting_approval'].includes(job.status)}
              canApproveTraining={rights.approveTraining}
              checked={checked}
              survey={survey}
            />
          </CardContent>
        </Card>
      ) : null}

      {checked ? (
        <Card data-import-step={started ? 'results' : 'preview'}>
          <CardHeader>
            <CardTitle>{started ? 'Results' : '2. Check the rows'}</CardTitle>
          </CardHeader>
          <CardContent className='flex flex-col gap-4'>
            <div className='flex flex-wrap gap-8' data-import-counts>
              <Stat label='Rows' value={job.total_rows} name='total' />
              <Stat label='With problems' value={job.invalid_rows} name='invalid' tone={job.invalid_rows ? 'text-error' : undefined} />
              <Stat label='Match a record' value={job.duplicate_rows} name='duplicates' />
              {started ? (
                <>
                  <Stat label='Created' value={job.created_count} name='created' />
                  <Stat label='Updated' value={job.updated_count} name='updated' />
                  <Stat label='Skipped' value={job.skipped_count} name='skipped' />
                  <Stat label='Failed' value={job.failed_count} name='failed' tone={job.failed_count ? 'text-error' : undefined} />
                  {job.rolled_back_count || job.rollback_refused_count ? (
                    <>
                      <Stat label='Rolled back' value={job.rolled_back_count} name='rolled_back' />
                      <Stat label='Kept' value={job.rollback_refused_count} name='rollback_refused' />
                    </>
                  ) : null}
                </>
              ) : (
                <>
                  <Stat label='To create' value={job.to_create} name='to_create' />
                  <Stat label='To update' value={job.to_update} name='to_update' />
                  <Stat label='To skip' value={job.to_skip} name='to_skip' />
                </>
              )}
            </div>
            <div className='flex flex-wrap items-center gap-2 text-sm' data-row-filters>
              {ROW_FILTERS.filter(item => item !== 'names' || changes).map(item => (
                <Link
                  key={item}
                  href={`/imports/${job.id}${item === 'all' ? '' : `?rows=${item}`}`}
                  scroll={false}
                  data-row-filter={item}
                  aria-current={filter === item ? 'true' : undefined}
                  className={'rounded-full border px-3 py-1 ' + (filter === item ? 'border-primary text-primary' : 'text-textSecondary')}
                >
                  {FILTER_LABELS[item] || item}
                </Link>
              ))}
              {errorsCount ? (
                <Button variant='outline' size='sm' asChild>
                  {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
                  <a href={appPath(`/imports/${job.id}/errors`)} download data-import-errors-csv>
                    <TbDownload />
                    Rows not imported (CSV)
                  </a>
                </Button>
              ) : null}
            </div>
            {showChanges && !changes ? <p className='text-warning text-sm'>The old and new values couldn&apos;t be loaded. Reload the page to try again.</p> : null}
            {shown.length ? (
              <div className='overflow-x-auto'>
                <table className='w-full border-collapse text-sm' data-import-rows>
                  <thead>
                    <tr className='border-b text-left'>
                      <th className='px-3 py-2 font-semibold'>Row</th>
                      <th className='px-3 py-2 font-semibold'>Record</th>
                      <th className='px-3 py-2 font-semibold'>{started ? 'Outcome' : 'Plan'}</th>
                      <th className='px-3 py-2 font-semibold'>Matches</th>
                      {changes ? <th className='px-3 py-2 font-semibold'>Changes</th> : null}
                      <th className='px-3 py-2 font-semibold'>Notes</th>
                    </tr>
                  </thead>
                  <tbody>
                    {shown.slice(0, MAX_SHOWN).map(row => (
                      <tr key={row.id} className='border-b align-top last:border-0' data-import-line={row.row_number} data-line-status={row.status} data-line-operation={row.operation}>
                        <td className='px-3 py-2'>{row.row_number}</td>
                        <td className='px-3 py-2'>{importRowLabel(type, row.mapped, row.row_number)}</td>
                        <td className='px-3 py-2'>
                          {started || row.status === 'invalid' ? <RowStatusBadge status={row.status} /> : <span data-plan={row.operation}>{OPERATION_LABELS[row.operation]}</span>}
                        </td>
                        <td className='text-textSecondary px-3 py-2 text-xs'>{row.duplicate_reason || ''}</td>
                        {changes ? (
                          <td className='px-3 py-2 text-xs' data-row-changes>
                            {changes.get(row.id)?.map(change => (
                              <p key={change.key} data-row-change={change.key}>
                                <span className='text-textSecondary'>{change.label}:</span> {change.from || '(blank)'} → {change.to}
                              </p>
                            ))}
                            {changes.get(row.id)?.length === 0 ? <p className='text-textSecondary'>{maySeePersonalData(context.access) ? 'Nothing to change' : 'Nothing to change that you can see'}</p> : null}
                          </td>
                        ) : null}
                        <td className='px-3 py-2 text-xs'>
                          {row.problems.map(problem => (
                            <p key={problem} className='text-error' data-row-problem>
                              {problem}
                            </p>
                          ))}
                          {row.error ? (
                            <p className={row.status === 'failed' ? 'text-error' : 'text-textSecondary'} data-row-error>
                              {row.error}
                            </p>
                          ) : null}
                          {row.after_data?._note ? <p className='text-warning'>{String(row.after_data._note)}</p> : null}
                          {row.rollback_note ? <p data-row-rollback-note>{row.rollback_note}</p> : null}
                          {row.warnings.map(warning => (
                            <p key={warning} className='text-warning' data-row-warning>
                              {warning}
                            </p>
                          ))}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {shown.length > MAX_SHOWN ? <p className='text-textSecondary mt-2 text-xs'>Showing the first {MAX_SHOWN} of {shown.length} rows. Download the CSV for the rest.</p> : null}
              </div>
            ) : (
              <p className='text-textSecondary text-sm'>No rows here.</p>
            )}
          </CardContent>
        </Card>
      ) : null}

      {['validated', 'awaiting_approval', 'approved', 'uploaded'].includes(job.status) && checked ? (
        <Card data-import-step='run'>
          <CardHeader>
            <CardTitle>3. Run it</CardTitle>
          </CardHeader>
          <CardContent className='flex flex-col gap-4'>
            {job.needs_approval ? (
              <p className='text-sm' data-needs-approval>
                {rowsLabel(job.to_create + job.to_update)} would be created or updated, so someone other than the uploader approves it first (from {settings.approval_row_threshold} rows).
              </p>
            ) : null}
            {job.status === 'awaiting_approval' ? <p className='text-sm'>Waiting for approval.</p> : null}
            <ImportApproval
              jobId={job.id}
              canSubmit={canRun && job.status === 'validated' && job.needs_approval}
              canDecide={rights.approve && job.status === 'awaiting_approval' && !decideProblem}
              decideProblem={decideProblem}
              canCancel={canRun && ['uploaded', 'validated', 'awaiting_approval', 'approved'].includes(job.status)}
            />
            {canRun && ((job.status === 'validated' && !job.needs_approval) || job.status === 'approved') ? (
              job.to_create + job.to_update > 0 ? (
                <div className='flex flex-wrap items-start gap-2'>
                  <ImportRunButton jobId={job.id} total={job.to_create + job.to_update} label={`Import ${rowsLabel(job.to_create + job.to_update)}`} resume={false} />
                  <ImportStartInBackground jobId={job.id} />
                </div>
              ) : (
                <p className='text-textSecondary text-sm'>There is nothing to import: every row has problems or is skipped.</p>
              )
            ) : null}
          </CardContent>
        </Card>
      ) : null}

      {takeOver && 'reason' in takeOver ? (
        <Card data-import-step='take-over'>
          <CardHeader>
            <CardTitle>{job.status === 'rolling_back' ? 'Take over the rollback' : 'Take over the run'}</CardTitle>
          </CardHeader>
          <CardContent className='flex flex-col gap-3'>
            <p className='text-sm' data-import-take-over-reason>
              It runs as {runsAsName}, but {takeOver.reason.replace(/^the person who (started it|asked for the rollback) /, 'they ')}. The scheduled worker can&apos;t continue it as them. Take it over to have it
              continue as you; the note goes to the journal.
            </p>
            <ImportTakeOver jobId={job.id} />
          </CardContent>
        </Card>
      ) : null}

      {job.status === 'running' && canRun ? (
        <Card data-import-step='running'>
          <CardHeader>
            <CardTitle>Running</CardTitle>
          </CardHeader>
          <CardContent className='flex flex-col gap-4'>
            <ImportBackgroundToggle jobId={job.id} on={background} heartbeat={job.background_heartbeat_at} />
            {background ? (
              <p className='text-sm' data-import-background-progress>
                {rowsLabel(rows.filter(row => row.status === 'pending').length)} left to apply.
              </p>
            ) : (
              <ImportRunButton jobId={job.id} total={rows.filter(row => row.status === 'pending').length} label='Continue the import' resume />
            )}
          </CardContent>
        </Card>
      ) : null}

      {['completed_with_errors', 'failed'].includes(job.status) && job.failed_count > 0 && canRun ? (
        <Card data-import-step='retry'>
          <CardHeader>
            <CardTitle>Failed rows</CardTitle>
          </CardHeader>
          <CardContent className='flex flex-col gap-2'>
            <p className='text-textSecondary text-sm'>Fix what the note says (for example add the missing course), then retry. A row is tried at most 5 times.</p>
            <ImportRetryButton jobId={job.id} failed={job.failed_count} />
          </CardContent>
        </Card>
      ) : null}

      {mayRollBack && ((rollbackOpen(job, settings) && rollbackTotal > 0) || job.status === 'rolling_back') ? (
        <Card data-import-step='rollback'>
          <CardHeader>
            <CardTitle>Roll back</CardTitle>
          </CardHeader>
          <CardContent className='flex flex-col gap-2'>
            <p className='text-textSecondary text-sm'>
              Removes the records this import created and puts back what it updated, newest first. A record something else now depends on, or that was changed since, is kept and the row says why.
            </p>
            {job.status === 'rolling_back' ? <ImportBackgroundToggle jobId={job.id} on={background} heartbeat={job.background_heartbeat_at} /> : null}
            {background ? null : <ImportRollback jobId={job.id} total={rollbackTotal} inProgress={job.status === 'rolling_back'} />}
          </CardContent>
        </Card>
      ) : null}
      {job.rollback_reason ? (
        <p className='text-sm' data-rollback-reason>
          Rolled back by {names.get(job.rollback_requested_by || '') || 'Unknown user'}: {job.rollback_reason}
        </p>
      ) : null}

      <Card data-import-scan={job.scan_verdict}>
        <CardHeader>
          <CardTitle>Malware scan</CardTitle>
        </CardHeader>
        <CardContent className='flex flex-col gap-1 text-sm'>
          <p>
            <span className='font-medium' data-import-scan-verdict>
              {SCAN_VERDICT_LABELS[job.scan_verdict] || job.scan_verdict}
            </span>
            {job.scan_detail ? <span className='text-textSecondary'> · {job.scan_detail}</span> : null}
          </p>
          <p className='text-textSecondary text-xs' data-import-scan-engine>
            Scanned by {job.scan_engine || 'unknown engine'}
            {job.scanned_at ? ` on ${formatWhen(job.scanned_at)}` : ''}
          </p>
          {job.scan_override_by ? (
            <p className='text-xs' data-import-scan-override>
              Released by {names.get(job.scan_override_by) || 'Unknown user'} on {formatWhen(job.scan_override_at)}: {job.scan_override_note}
            </p>
          ) : null}
        </CardContent>
      </Card>

      <Card data-import-journal>
        <CardHeader>
          <CardTitle>Journal</CardTitle>
        </CardHeader>
        <CardContent>
          <ul className='flex flex-col gap-2 text-sm'>
            {journal.map(entry => (
              <li key={entry.id} className='flex flex-wrap gap-2 border-b pb-2 last:border-0' data-journal-action={entry.action}>
                <span className='text-textSecondary w-44 shrink-0 text-xs'>{formatWhen(entry.created_at)}</span>
                <span>{entry.message}</span>
                <span className='text-textSecondary text-xs'>{names.get(entry.actor_user_id || '') || ''}</span>
              </li>
            ))}
          </ul>
        </CardContent>
      </Card>
    </div>
  )
}

export default ImportJobPage
