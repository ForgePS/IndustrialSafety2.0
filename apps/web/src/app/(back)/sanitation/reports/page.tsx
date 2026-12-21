import type { Metadata } from 'next'

import { field, SanitationHeader, SanitationTabs } from '@/components/sanitation/SanitationBits'
import { appPath } from '@/lib/appPath'
import { companyLocations, companyTimeZone, locationsIn } from '@/lib/forgeSanitation'
import { AUDIT_SECTIONS, EXPORT_KINDS, MAX_EXPORT_ROWS, MAX_RANGE_DAYS, parseReportRange, reportDateTime } from '@/lib/forgeSanitationReportRules'
import type { ExportKind } from '@/lib/forgeSanitationReportRules'
import { isUuid } from '@/lib/forgeSanitationRules'
import { sanitationPage } from '@/lib/forgeSanitationServer'

export const metadata: Metadata = { title: 'Sanitation reports' }

const one = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value) || ''

/**
 * Port slice 30d: CSV exports of each kind of sanitation record and the audit package, for the person's locations.
 * The filters (location, dates) are carried into each export link.
 */
const ReportsPage = async ({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) => {
  const page = await sanitationPage()
  const params = await searchParams
  const [locations, timeZone] = await Promise.all([companyLocations(page.organizationId), companyTimeZone(page.organizationId)])
  const mine = locationsIn(page.grant, locations)
  const location = mine.some(item => item.id === one(params.location)) && isUuid(one(params.location)) ? one(params.location) : ''
  const from = one(params.from)
  const to = one(params.to)
  const { error } = parseReportRange(from, to, timeZone)

  const today = reportDateTime(new Date().toISOString(), timeZone).slice(0, 10)
  const monthAgo = reportDateTime(new Date(Date.now() - 29 * 86_400_000).toISOString(), timeZone).slice(0, 10)

  const query = new URLSearchParams()

  if (location) query.set('location', location)

  if (!error && from && to) {
    query.set('from', from)
    query.set('to', to)
  }

  const suffix = query.toString() ? '?' + query.toString() : ''

  return (
    <div className='flex flex-col gap-6'>
      <SanitationHeader title='Sanitation reports' description='Spreadsheets of each kind of record, and a printable audit package for a period.' />
      <SanitationTabs active='reports' />

      <section className='flex flex-col gap-3 rounded-md border p-4'>
        <h2 className='text-lg font-semibold'>Spreadsheet exports (CSV)</h2>
        <form method='get' action={appPath('/sanitation/reports')} className='flex flex-wrap items-end gap-3 text-sm' data-export-filters>
          <label className='flex flex-col gap-1 font-medium'>
            Location
            <select name='location' defaultValue={location} className={field}>
              <option value=''>All my locations</option>
              {mine.map(item => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
          </label>
          <label className='flex flex-col gap-1 font-medium'>
            From
            <input type='date' name='from' defaultValue={from} className={field} />
          </label>
          <label className='flex flex-col gap-1 font-medium'>
            To
            <input type='date' name='to' defaultValue={to} className={field} />
          </label>
          <button type='submit' className='hover:bg-muted rounded-md border px-4 py-2 font-medium'>
            Apply
          </button>
        </form>
        {error ? (
          <p className='text-destructive text-sm' data-range-error>
            {error}
          </p>
        ) : null}
        <p className='text-textSecondary text-sm'>
          Dates filter the records by when they happened (in the company&apos;s time zone, {timeZone}); lists without dates (the schedule, pest devices and
          chemicals) are exported whole. Each file holds up to {MAX_EXPORT_ROWS.toLocaleString('en-US')} rows, newest first.
        </p>
        <ul className='grid gap-2 text-sm sm:grid-cols-2 lg:grid-cols-3' data-exports>
          {(Object.entries(EXPORT_KINDS) as [ExportKind, (typeof EXPORT_KINDS)[ExportKind]][]).map(([kind, item]) => (
            <li key={kind}>
              <a href={appPath(`/sanitation/reports/export/${kind}${suffix}`)} className='text-primary hover:underline' data-export={kind} download>
                {item.label}
              </a>
              {!item.dated ? <span className='text-textSecondary'> (current list)</span> : null}
            </li>
          ))}
        </ul>
      </section>

      <section className='flex flex-col gap-3 rounded-md border p-4'>
        <h2 className='text-lg font-semibold'>Audit package</h2>
        <p className='text-textSecondary text-sm'>
          One printable report of the period for an auditor or inspector: completed inspections, findings, dust measurements, cleaning tasks, the master
          schedule, spills, concern reports, pest checks, samples, compressed-air requests and chemicals. Up to {MAX_RANGE_DAYS} days.
        </p>
        <form method='get' action={appPath('/sanitation/reports/audit')} className='flex flex-col gap-3 text-sm' data-audit-form>
          <div className='flex flex-wrap items-end gap-3'>
            <label className='flex flex-col gap-1 font-medium'>
              Location
              <select name='location' defaultValue={location} className={field}>
                <option value=''>All my locations</option>
                {mine.map(item => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
              </select>
            </label>
            <label className='flex flex-col gap-1 font-medium'>
              From
              <input type='date' name='from' defaultValue={from || monthAgo} required className={field} />
            </label>
            <label className='flex flex-col gap-1 font-medium'>
              To
              <input type='date' name='to' defaultValue={to || today} required className={field} />
            </label>
          </div>
          <fieldset className='flex flex-wrap gap-x-4 gap-y-1'>
            <legend className='mb-1 font-medium'>Include</legend>
            {AUDIT_SECTIONS.map(kind => (
              <label key={kind} className='flex items-center gap-2'>
                <input type='checkbox' name='include' value={kind} defaultChecked />
                {EXPORT_KINDS[kind].label}
              </label>
            ))}
          </fieldset>
          <div>
            <button type='submit' className='bg-primary text-primary-foreground rounded-md px-4 py-2 font-medium' data-audit-open>
              Open the audit package
            </button>
          </div>
        </form>
      </section>
    </div>
  )
}

export default ReportsPage
