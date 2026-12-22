import Link from 'next/link'
import type { Metadata } from 'next'
import { redirect } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@repo/ui/components/ui/card'
import { Input } from '@repo/ui/components/ui/input'
import { Label } from '@repo/ui/components/ui/label'
import { createServiceRoleClient } from '@repo/supabase/server'

import LotoTabs from '../LotoTabs'
import FormPrintButton from '@/components/forms/FormPrintButton'
import { appPath } from '@/lib/appPath'
import { formPlacementOptions } from '@/lib/forgeFormSubmissions'
import type { LotoAcknowledgmentRow } from '@/lib/forgeLotoAcknowledgments'
import { listLotoAcknowledgments, organizationTimeZone } from '@/lib/forgeLotoAcknowledgments'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

export const metadata: Metadata = { title: 'LOTO Policy Acknowledgments' }

const one = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value) || ''

const selectClass = 'border-input bg-background h-10 rounded-md border px-3 text-sm'

// On paper only the report prints, landscape, with the table header repeated on each page and no row split.
const PRINT_CSS = `@page { size: letter landscape; margin: 0.4in; }
[data-loto-ack-report] .loto-ack-sig { max-height: 44px; max-width: 170px; object-fit: contain; background: #fff; }
[data-loto-ack-report] table { width: 100%; border-collapse: collapse; }
[data-loto-ack-report] th, [data-loto-ack-report] td { text-align: left; vertical-align: middle; padding: 6px 8px; border-bottom: 1px solid #e5e7eb; }
[data-loto-ack-report] [data-print-only] { display: none; }
[data-loto-ack-report] .loto-ack-nowrap { white-space: nowrap; }
[data-loto-ack-report] .loto-ack-scroll { overflow-x: auto; }
@media print {
  html, body { background: #fff !important; }
  body * { visibility: hidden !important; transition: none !important; backdrop-filter: none !important; }
  [data-loto-ack-report], [data-loto-ack-report] * { visibility: visible !important; }
  [data-loto-ack-report] { position: absolute; inset: 0 auto auto 0; width: 100%; margin: 0; padding: 0; border: 0; box-shadow: none; color: #111827; background: #fff; font-size: 9pt; }
  [data-print-hide] { display: none !important; }
  [data-loto-ack-report] [data-print-only] { display: block; }
  [data-loto-ack-report] .loto-ack-scroll { overflow: visible; }
  [data-loto-ack-report] thead { display: table-header-group; }
  [data-loto-ack-report] tr { break-inside: avoid; page-break-inside: avoid; }
  [data-loto-ack-report] th, [data-loto-ack-report] td { padding: 3px 6px; border-bottom: 1px solid #9ca3af; }
  [data-loto-ack-report] a { color: inherit; text-decoration: none; }
  * { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
}`

const METHOD_LABELS: Record<string, string> = { kiosk: 'Employee kiosk', imported: 'Forge 1.0', in_app: 'In the app', remote_link: 'By link', automatic: 'Automatic (EHS Director)' }

const employmentLabel = (status: string) => {
  const words = status.replace(/_/g, ' ')

  return words.charAt(0).toUpperCase() + words.slice(1)
}

const formatDate = (value: string | null, timeZone: string) => {
  if (!value) return ''

  const date = new Date(value)

  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString('en-US', { timeZone, year: 'numeric', month: 'short', day: 'numeric' })
}

const formatDay = (value: string) => {
  const date = new Date(`${value}T12:00:00Z`)

  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString('en-US', { timeZone: 'UTC', year: 'numeric', month: 'short', day: 'numeric' })
}

// On a phone the table scrolls sideways inside the card instead of widening the page; on paper it prints in full.
const Rows = ({ rows, timeZone, showForm }: { rows: LotoAcknowledgmentRow[]; timeZone: string; showForm: boolean }) => (
  <div className='loto-ack-scroll'>
  <table data-testid='loto-ack-table' className='min-w-[760px]'>
    <thead>
      <tr className='text-textSecondary text-xs uppercase tracking-wide'>
        <th>Employee</th>
        <th>Employee no.</th>
        <th>Department / position</th>
        <th>Location</th>
        <th>{showForm ? 'Form / version' : 'Version'}</th>
        <th>Date signed</th>
        <th>Signature</th>
      </tr>
    </thead>
    <tbody>
      {rows.map(row => (
        <tr key={row.id} data-loto-ack-row={row.submissionNumber} data-employee-number={row.employeeNumber} className='text-sm'>
          <td>
            <Link href={`/forms/submissions/${row.id}`} className='text-primary font-medium hover:underline'>
              {row.employeeName}
            </Link>
            {!row.linked ? <div className='text-textSecondary text-xs'>Not linked to a personnel profile</div> : null}
            {row.employmentStatus && row.employmentStatus !== 'active' ? (
              <div className='text-textSecondary text-xs'>{employmentLabel(row.employmentStatus)}</div>
            ) : null}
          </td>
          <td className='loto-ack-nowrap'>{row.employeeNumber || '—'}</td>
          <td>
            {row.department || row.position ? (
              <>
                {row.department ? <div>{row.department}</div> : null}
                {row.position ? <div className='text-textSecondary text-xs'>{row.position}</div> : null}
              </>
            ) : (
              '—'
            )}
          </td>
          <td>{row.locationName || '—'}</td>
          <td>
            {showForm ? <div>{row.formTitle}</div> : null}
            <div className={'loto-ack-nowrap' + (showForm ? ' text-textSecondary text-xs' : '')}>{row.version ? `Version ${row.version}` : 'Draft form'}</div>
          </td>
          <td data-signed-at={row.signedAt || ''}>
            <div>{formatDate(row.signedAt, timeZone) || '—'}</div>
            <div className='text-textSecondary text-xs'>
              {[row.method ? METHOD_LABELS[row.method] : '', row.status === 'pending_signature' ? 'Awaiting supervisor signature' : row.supervisorSigned ? 'Supervisor signed' : '']
                .filter(Boolean)
                .join(' · ')}
            </div>
          </td>
          <td>
            {row.signatureImage ? (
              <img src={row.signatureImage} alt={`${row.employeeName} signature`} className='loto-ack-sig' data-testid='loto-ack-signature' />
            ) : (
              <span className='text-xs italic'>{row.signedByName ? `Signed by ${row.signedByName}` : 'Signed (no image)'}</span>
            )}
          </td>
        </tr>
      ))}
    </tbody>
  </table>
  </div>
)

/**
 * Every signed LOTO policy acknowledgment (the Lockout/Tagout policy form employees sign at the kiosk, in Forms or in
 * 1.0), filtered by form, location and the date signed, printable. Needs loto.view and forms.view; what you see
 * follows the forms.view scope. See forgeLotoAcknowledgments.ts for which records count.
 */
const LotoAcknowledgmentsPage = async ({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) => {
  const context = await requireTenantPermission('forms.view')
  const allowed = (key: string) => context.access.effective.some(item => item.permissionKey === key && item.allowed)

  if (!allowed('loto.view')) redirect('/dashboard')

  const organizationId = context.activeOrganization.id
  const userId = context.user.id
  const scope = context.permission.scope ?? null
  const params = await searchParams

  const filters = {
    templateId: one(params.form),
    locationId: one(params.location),
    from: one(params.from),
    to: one(params.to),
    status: one(params.status),
    q: one(params.q),
    sort: one(params.sort) === 'date' ? 'date' : 'name'
  }

  const timeZone = await organizationTimeZone(organizationId)

  const [{ forms, rows }, placement, { data: allLocations }] = await Promise.all([
    listLotoAcknowledgments({ organizationId, userId, scope, filters, timeZone }),
    formPlacementOptions({ organizationId, userId, scope }),
    createServiceRoleClient().from('locations').select('id, name').eq('organization_id', organizationId).eq('is_active', true).order('name')
  ])

  // Location choices: your scope's locations (every location for organization and own scope).
  const locations = scope === 'location' ? placement.locations : ((allLocations || []) as { id: string; name: string }[]).map(row => ({ id: row.id, label: row.name }))
  const selectedForm = forms.find(form => form.id === filters.templateId) || null
  const selectedLocation = locations.find(item => item.id === filters.locationId) || null
  const showForm = forms.length > 1 && !selectedForm
  const employees = new Set(rows.map(row => row.employeeNumber || row.employeeName.toLowerCase())).size

  const filterSummary = [
    selectedForm ? selectedForm.title : forms.length === 1 ? forms[0]!.title : forms.length ? 'All LOTO acknowledgment forms' : '',
    selectedLocation ? selectedLocation.label : 'All locations',
    filters.from || filters.to
      ? `Signed ${filters.from ? `from ${formatDay(filters.from)}` : ''}${filters.from && filters.to ? ' ' : ''}${filters.to ? `through ${formatDay(filters.to)}` : ''}`
      : 'Any date',
    filters.status === 'submitted' ? 'Complete only' : filters.status === 'pending_signature' ? 'Awaiting supervisor only' : '',
    filters.q ? `Matching “${filters.q}”` : ''
  ].filter(Boolean)

  const printedAt = new Date().toLocaleString('en-US', { timeZone, dateStyle: 'medium', timeStyle: 'short' })

  return (
    <div className='flex flex-col gap-6'>
      <style>{PRINT_CSS}</style>
      <div className='flex flex-col gap-6' data-print-hide>
        <div className='flex flex-wrap items-end justify-between gap-4'>
          <div>
            <p className='text-primary text-sm font-semibold uppercase tracking-wide'>{context.activeOrganization.name}</p>
            <h1 className='text-textPrimary mt-1 text-3xl font-bold'>Lockout / Tagout</h1>
            <p className='text-textSecondary mt-2'>Every signed LOTO policy acknowledgment: from the employee kiosk, Forms, and those brought across from Forge 1.0.</p>
          </div>
          {rows.length && allowed('forms.export') ? <FormPrintButton /> : null}
        </div>

        <LotoTabs active='acknowledgments' showSettings={allowed('loto.settings')} showAcknowledgments />

        <Card>
          <CardContent className='pt-6'>
            <form method='get' action={appPath('/loto/acknowledgments')} className='grid gap-3 md:grid-cols-3 xl:grid-cols-6' data-testid='loto-ack-filters'>
              <div className='flex flex-col gap-1 xl:col-span-2'>
                <Label htmlFor='ack-q'>Employee</Label>
                <Input id='ack-q' name='q' defaultValue={filters.q} placeholder='Name or employee number' />
              </div>
              {forms.length > 1 ? (
                <div className='flex flex-col gap-1 xl:col-span-2'>
                  <Label htmlFor='ack-form'>Form</Label>
                  <select id='ack-form' name='form' defaultValue={filters.templateId} className={selectClass}>
                    <option value=''>All LOTO acknowledgment forms</option>
                    {forms.map(form => (
                      <option key={form.id} value={form.id}>
                        {form.title}
                      </option>
                    ))}
                  </select>
                </div>
              ) : null}
              <div className='flex flex-col gap-1'>
                <Label htmlFor='ack-location'>Location</Label>
                <select id='ack-location' name='location' defaultValue={filters.locationId} className={selectClass}>
                  <option value=''>All locations</option>
                  {locations.map(item => (
                    <option key={item.id} value={item.id}>
                      {item.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className='flex flex-col gap-1'>
                <Label htmlFor='ack-status'>Status</Label>
                <select id='ack-status' name='status' defaultValue={filters.status} className={selectClass}>
                  <option value=''>All signed</option>
                  <option value='submitted'>Complete</option>
                  <option value='pending_signature'>Awaiting supervisor</option>
                </select>
              </div>
              <div className='flex flex-col gap-1'>
                <Label htmlFor='ack-from'>Signed from</Label>
                <Input id='ack-from' name='from' type='date' defaultValue={filters.from} />
              </div>
              <div className='flex flex-col gap-1'>
                <Label htmlFor='ack-to'>Signed to</Label>
                <Input id='ack-to' name='to' type='date' defaultValue={filters.to} />
              </div>
              <div className='flex flex-col gap-1'>
                <Label htmlFor='ack-sort'>Sort by</Label>
                <select id='ack-sort' name='sort' defaultValue={filters.sort} className={selectClass}>
                  <option value='name'>Employee name</option>
                  <option value='date'>Date signed (newest first)</option>
                </select>
              </div>
              <div className='flex items-end gap-2 md:col-span-3 xl:col-span-6'>
                <Button type='submit'>Apply filters</Button>
                <Button variant='ghost' asChild>
                  <Link href='/loto/acknowledgments'>Clear</Link>
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>
      </div>

      {!forms.length ? (
        <Card data-testid='loto-ack-no-form'>
          <CardHeader>
            <CardTitle>No LOTO acknowledgment form yet</CardTitle>
            <CardDescription>
              This report lists signatures on the Lockout/Tagout policy acknowledgment form. Add the form in{' '}
              <Link href='/forms' className='text-primary hover:underline'>
                Forms
              </Link>{' '}
              (its title names Lockout/Tagout or LOTO) and offer it on the employee kiosk.
            </CardDescription>
          </CardHeader>
        </Card>
      ) : (
        <Card data-loto-ack-report data-testid='loto-ack-report' data-count={rows.length}>
          <CardHeader>
            <div data-print-only>
              <div className='text-xs font-semibold uppercase tracking-wide'>{context.activeOrganization.name}</div>
            </div>
            <CardTitle>LOTO Policy Acknowledgments</CardTitle>
            <CardDescription data-testid='loto-ack-summary'>
              {rows.length} signed acknowledgment{rows.length === 1 ? '' : 's'} by {employees} employee{employees === 1 ? '' : 's'} · {filterSummary.join(' · ')}
            </CardDescription>
            <div data-print-only className='text-xs'>
              Printed {printedAt}
            </div>
          </CardHeader>
          <CardContent>
            {rows.length ? (
              <Rows rows={rows} timeZone={timeZone} showForm={showForm} />
            ) : (
              <p className='text-textSecondary' data-testid='loto-ack-empty'>
                No signed acknowledgments match these filters.
              </p>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  )
}

export default LotoAcknowledgmentsPage
