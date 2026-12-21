import type { Metadata } from 'next'
import Link from 'next/link'
import { Button } from '@repo/ui/components/ui/button'
import { Card, CardContent } from '@repo/ui/components/ui/card'

import ChemicalTabs from '@/components/chemicals/ChemicalTabs'
import { appPath } from '@/lib/appPath'
import { chemicalRights, eitherGrant } from '@/lib/forgeChemicalAccess'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

import { tier2Report } from './data'
import Tier2Table from './Tier2Table'

export const metadata: Metadata = { title: 'Tier II report' }

/**
 * Port slice 22c: EPCRA Tier II (40 CFR 370) for one facility and reporting year: the chemicals whose maximum amount on
 * hand reached the threshold (10,000 lb; for an extremely hazardous substance 500 lb or its TPQ, whichever is lower),
 * with the maximum and average daily amounts and their range codes, hazard categories and storage, rebuilt from the
 * inventory history (forge_chemical_tier2). A CSV and a print view for filing.
 */
const Tier2Page = async ({ searchParams }: { searchParams: Promise<{ location?: string; year?: string; all?: string }> }) => {
  const query = await searchParams
  const context = await requireTenantPermission('chemicals.view')
  const organizationId = context.activeOrganization.id
  const rights = await chemicalRights(organizationId, context.user.id, context.access)
  const report = await tier2Report(organizationId, rights, query)
  const field = 'bg-background rounded-md border px-3 py-2 text-sm'
  const params = report.location ? `?location=${report.location.id}&year=${report.year}${report.showAll ? '&all=1' : ''}` : ''

  return (
    <div className='flex flex-col gap-6'>
      <div className='flex flex-wrap items-start justify-between gap-4'>
        <div>
          <h1 className='text-textPrimary text-3xl font-bold'>Tier II report</h1>
          <p className='text-textSecondary mt-2 max-w-3xl'>
            EPCRA section 312 (40 CFR 370): hazardous chemicals at a facility at or over 10,000 lb at any one time during the year, and extremely hazardous substances at or over 500 lb or
            their threshold planning quantity, whichever is lower. Amounts are rebuilt from the inventory history, in pounds.
          </p>
        </div>
        {report.location ? (
          <div className='flex flex-wrap gap-2'>
            <Button asChild variant='outline'>
              <Link href={'/chemicals/reports/tier2/print' + params} data-tier2-print>
                Print view
              </Link>
            </Button>
            <Button asChild variant='outline'>
              <a href={appPath('/chemicals/reports/tier2/export' + params)} data-tier2-csv>
                Export CSV
              </a>
            </Button>
          </div>
        ) : null}
      </div>
      <ChemicalTabs active='reports' canManage={Boolean(rights.manage)} canMonitor={Boolean(eitherGrant(rights.approve, rights.manage))} />
      <form method='get' className='flex flex-wrap items-end gap-2' data-tier2-filters>
        <label className='flex flex-col gap-1 text-xs font-medium'>
          Facility
          <select name='location' defaultValue={report.location?.id || ''} className={field}>
            {report.locations.map(item => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </label>
        <label className='flex flex-col gap-1 text-xs font-medium'>
          Reporting year
          <select name='year' defaultValue={String(report.year)} className={field}>
            {report.years.map(item => (
              <option key={item} value={item}>
                {item}
              </option>
            ))}
          </select>
        </label>
        <label className='flex items-center gap-2 pb-2 text-sm'>
          <input type='checkbox' name='all' value='1' defaultChecked={report.showAll} />
          Include chemicals under the threshold
        </label>
        <Button type='submit' variant='outline' size='sm'>
          Show
        </Button>
      </form>
      {!report.location ? (
        <Card>
          <CardContent className='text-textSecondary p-6 text-center text-sm'>No locations to report on.</CardContent>
        </Card>
      ) : report.shown.length ? (
        <Card>
          <CardContent className='overflow-x-auto p-0'>
            <Tier2Table rows={report.shown} />
          </CardContent>
        </Card>
      ) : (
        <Card>
          <CardContent className='text-textSecondary p-6 text-center text-sm' data-tier2-empty>
            {report.rows.length
              ? `No chemical at ${report.location.name} reached its threshold in ${report.year} (${report.rows.length} under it).`
              : `No chemicals were on hand at ${report.location.name} in ${report.year}.`}
          </CardContent>
        </Card>
      )}
      <p className='text-textSecondary text-xs'>
        Daily amounts use each container&apos;s count and location at the end of the day and its current size and unit. Weights are converted directly; volumes through the
        chemical&apos;s density or specific gravity. The extremely hazardous substance list is a starter subset of 40 CFR 355 Appendix A; mark others on the chemical.
      </p>
    </div>
  )
}

export default Tier2Page
