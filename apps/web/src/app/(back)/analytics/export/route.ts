import { NextResponse } from 'next/server'

import { loadOverview } from '@/lib/forgeAnalytics'
import { overviewSheets, sheetsToCsv } from '@/lib/forgeAnalyticsExport'
import { ANALYTICS_PERIODS, exportFileName } from '@/lib/forgeAnalyticsRules'
import { getEffectiveTenantAccess } from '@/lib/forgeEffectiveAccess'
import { getTenantContext } from '@/lib/forgeTenantContext'
import { writeXlsx, XLSX_MIME } from '@/lib/forgeXlsxWrite'

export const dynamic = 'force-dynamic'

const notFound = () => NextResponse.json({ error: 'Not found.' }, { status: 404, headers: { 'Cache-Control': 'private, no-store' } })

/** Port slice 27: the Safety Intelligence Center as Excel or CSV, with the same numbers as the page. */
export async function GET(request: Request) {
  try {
    const context = await getTenantContext()

    if (!context.user || !context.activeOrganization) return notFound()
    const organizationId = context.activeOrganization.id
    const access = await getEffectiveTenantAccess({ organizationId, userId: context.user.id })

    if (!access.effective.some(item => item.permissionKey === 'analytics.view' && item.allowed)) return notFound()

    const url = new URL(request.url)
    const raw = Object.fromEntries(url.searchParams.entries())
    const { period, location, overview } = await loadOverview({ organizationId, userId: context.user.id, access, raw })

    const sheets = overviewSheets(overview, { company: context.activeOrganization.name || 'Company', periodLabel: ANALYTICS_PERIODS[period].label, locationName: location?.name || null })
    const xlsx = url.searchParams.get('format') === 'xlsx'
    const name = exportFileName('safety-analytics', overview.from, overview.to, xlsx ? 'xlsx' : 'csv')

    const body = xlsx ? writeXlsx(sheets) : sheetsToCsv(sheets)

    return new NextResponse(body as BodyInit, {
      headers: {
        'Content-Type': xlsx ? XLSX_MIME : 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="${name}"`,
        'Cache-Control': 'private, no-store'
      }
    })
  } catch (failure) {
    console.error('[analytics] export', (failure as Error).message)

    return NextResponse.json({ error: 'Unable to export Analytics.' }, { status: 500 })
  }
}
