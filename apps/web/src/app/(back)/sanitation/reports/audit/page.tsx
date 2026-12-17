import type { Metadata } from 'next'
import Link from 'next/link'

import { PrintButton } from '@/components/sanitation/SanitationButtons'
import { SanitationHeader } from '@/components/sanitation/SanitationBits'
import { writeForgeAudit } from '@/lib/forgeAudit'
import { companyLocations, companyTimeZone, locationsIn } from '@/lib/forgeSanitation'
import { reportTable } from '@/lib/forgeSanitationReports'
import { auditSections, EXPORT_KINDS, MAX_AUDIT_ROWS, parseReportRange, reportDateTime } from '@/lib/forgeSanitationReportRules'
import { sanitationPage } from '@/lib/forgeSanitationServer'

export const metadata: Metadata = { title: 'Sanitation audit package' }

const one = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value) || ''

/**
 * Port slice 30d: the audit package (1.0's audit-package), a printable report of a period at the person's locations
 * (or one of them): a summary, then each section chosen as a table of up to 500 rows. Opening one is written to the
 * audit log.
 */
const AuditPackagePage = async ({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) => {
  const page = await sanitationPage()
  const params = await searchParams
  const [locations, timeZone] = await Promise.all([companyLocations(page.organizationId), companyTimeZone(page.organizationId)])
  const mine = locationsIn(page.grant, locations)
  const chosen = mine.find(item => item.id === one(params.location)) || null
  const { range, error } = parseReportRange(one(params.from), one(params.to), timeZone, true)
  const asked = params.include === undefined ? null : ([] as string[]).concat(params.include)
  const sections = auditSections(asked)

  if (error || !range || !page.grant) {
    return (
      <div className='flex flex-col gap-4'>
        <SanitationHeader title='Sanitation audit package' />
        <p className='text-destructive text-sm' data-range-error>
          {error || 'You do not have access to any sanitation records.'}
        </p>
        <Link href='/sanitation/reports' className='text-primary text-sm hover:underline'>
          Back to reports
        </Link>
      </div>
    )
  }

  const tables = await Promise.all(
    sections.map(kind =>
      reportTable({ kind, organizationId: page.organizationId, grant: page.grant!, locationId: chosen?.id || null, range, limit: MAX_AUDIT_ROWS, completedOnly: true })
    )
  )

  await writeForgeAudit({
    actorUserId: page.userId,
    organizationId: page.organizationId,
    action: 'sanitation.audit_package_opened',
    entityType: 'sanitation_audit_package',
    entityId: `${range.from}..${range.to}`,
    afterValue: { from: range.from, to: range.to, location_id: chosen?.id || null, sections, rows: Object.fromEntries(tables.map(table => [table.kind, table.total])) }
  })

  const generated = reportDateTime(new Date().toISOString(), timeZone)

  return (
    <div className='flex flex-col gap-6 print:gap-4' data-audit-package>
      <SanitationHeader
        title='Sanitation audit package'
        description={`${page.organizationName} · ${chosen ? chosen.name : mine.length === locations.length ? 'All locations' : mine.map(item => item.name).join(', ')} · ${range.from} to ${range.to}`}
      >
        <Link href='/sanitation/reports' className='hover:bg-muted rounded-md border px-4 py-2 text-sm font-medium'>
          Back to reports
        </Link>
        <PrintButton />
      </SanitationHeader>
      <p className='text-textSecondary text-sm'>
        Generated {generated} ({timeZone}). Times are in the company&apos;s time zone. Inspections are the ones completed in the period; the schedule, pest devices and
        chemicals are as they stand today.
      </p>

      <table className='w-full max-w-xl text-sm' data-audit-summary>
        <tbody>
          {tables.map(table => (
            <tr key={table.kind} className='border-t'>
              <td className='p-1'>{EXPORT_KINDS[table.kind].label}</td>
              <td className='p-1 text-right font-medium' data-audit-count={table.kind}>
                {table.total}
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      {tables.map(table => (
        <section key={table.kind} className='flex flex-col gap-2 break-inside-auto' data-audit-section={table.kind}>
          <h2 className='text-lg font-semibold'>
            {table.title} ({table.total})
          </h2>
          {table.total > table.rows.length ? (
            <p className='text-textSecondary text-sm'>
              Showing the latest {table.rows.length} of {table.total}. Export the spreadsheet for all of them.
            </p>
          ) : null}
          {table.rows.length ? (
            <div className='overflow-x-auto rounded-md border print:overflow-visible'>
              <table className='w-full text-xs'>
                <thead className='bg-muted/50 text-left'>
                  <tr>
                    {table.header.map(cell => (
                      <th key={cell} className='p-1 align-bottom'>
                        {cell}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {table.rows.map((row, index) => (
                    <tr key={index} className='border-t align-top'>
                      {row.map((cell, column) => (
                        <td key={column} className='p-1'>
                          {String(cell ?? '')}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className='text-textSecondary text-sm'>None in this period.</p>
          )}
        </section>
      ))}
    </div>
  )
}

export default AuditPackagePage
