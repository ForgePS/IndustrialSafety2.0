import type { Metadata } from 'next'
import Link from 'next/link'

import PrintButton from '@/components/common/PrintButton'
import { chemicalRights } from '@/lib/forgeChemicalAccess'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

import { tier2Report } from '../data'
import Tier2Table from '../Tier2Table'

export const metadata: Metadata = { title: 'Tier II report' }

const PRINT_CSS = `@page { size: letter landscape; margin: 0.4in; }
@media print {
  body * { visibility: hidden !important; }
  [data-tier2-printout], [data-tier2-printout] * { visibility: visible !important; }
  [data-tier2-printout] { position: absolute; inset: 0 auto auto 0; width: 100%; color: #111827; background: #fff; font-size: 9pt; }
  [data-print-hide] { display: none !important; }
}
[data-tier2-printout] table { width: 100%; border-collapse: collapse; }
[data-tier2-printout] th, [data-tier2-printout] td { border: 1px solid #9ca3af; padding: 3px 6px; text-align: left; vertical-align: top; }`

/** Port slice 22c: the Tier II report for one facility and year, laid out for printing. */
const Tier2PrintPage = async ({ searchParams }: { searchParams: Promise<{ location?: string; year?: string; all?: string }> }) => {
  const query = await searchParams
  const context = await requireTenantPermission('chemicals.view')
  const organizationId = context.activeOrganization.id
  const rights = await chemicalRights(organizationId, context.user.id, context.access)
  const report = await tier2Report(organizationId, rights, query)

  return (
    <div className='flex flex-col gap-4'>
      <style>{PRINT_CSS}</style>
      <div className='flex flex-wrap items-center gap-3' data-print-hide>
        <Link href={`/chemicals/reports/tier2?location=${report.location?.id || ''}&year=${report.year}`} className='text-primary text-sm hover:underline'>
          ← Tier II report
        </Link>
        <PrintButton />
      </div>
      <div data-tier2-printout>
        <h1 className='text-2xl font-bold'>Tier II chemical inventory, {report.year}</h1>
        <p className='text-sm'>
          {context.activeOrganization.name} · {report.location?.name || 'No facility'} · EPCRA section 312 (40 CFR 370). Amounts in pounds; range codes per the Tier II
          instructions.
        </p>
        {report.shown.length ? <Tier2Table rows={report.shown} printable /> : <p className='mt-4 text-sm'>No chemical reached its reporting threshold.</p>}
      </div>
    </div>
  )
}

export default Tier2PrintPage
