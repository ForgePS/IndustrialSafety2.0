import { NextResponse } from 'next/server'

import { analyticsToday, listLocations, loadPerformance, parsePerformanceParams } from '@/lib/forgeAnalytics'
import { performanceSheets, sheetsToCsv } from '@/lib/forgeAnalyticsExport'
import { PERF_PRESETS, exportFileName } from '@/lib/forgeAnalyticsRules'
import { getEffectiveTenantAccess } from '@/lib/forgeEffectiveAccess'
import { getTenantContext } from '@/lib/forgeTenantContext'
import { writeXlsx, XLSX_MIME } from '@/lib/forgeXlsxWrite'

export const dynamic = 'force-dynamic'

const notFound = () => NextResponse.json({ error: 'Not found.' }, { status: 404, headers: { 'Cache-Control': 'private, no-store' } })

/** Port slice 27: the Performance Report as Excel or CSV, with the same settings and numbers as the page. */
export async function GET(request: Request) {
  try {
    const context = await getTenantContext()

    if (!context.user || !context.activeOrganization) return notFound()
    const organizationId = context.activeOrganization.id
    const access = await getEffectiveTenantAccess({ organizationId, userId: context.user.id })

    if (!access.effective.some(item => item.permissionKey === 'analytics.view' && item.allowed)) return notFound()

    const url = new URL(request.url)
    const raw: Record<string, string | string[]> = {}

    for (const key of new Set(url.searchParams.keys())) {
      const values = url.searchParams.getAll(key)

      raw[key] = values.length > 1 ? values : values[0]
    }

    const locations = await listLocations(organizationId)
    const parsed = parsePerformanceParams(raw, analyticsToday(), locations.map(item => item.id))

    if ('error' in parsed) return NextResponse.json({ error: parsed.error }, { status: 400 })
    const report = await loadPerformance({ organizationId, userId: context.user.id, access, params: parsed.params })

    const sheets = performanceSheets(report, {
      company: context.activeOrganization.name || 'Company',
      presetLabel: PERF_PRESETS[parsed.params.preset],
      locationNames: locations.filter(item => parsed.params.locationIds.includes(item.id)).map(item => item.name)
    })

    const xlsx = url.searchParams.get('format') === 'xlsx'
    const name = exportFileName('performance-report', report.from, report.to, xlsx ? 'xlsx' : 'csv')

    return new NextResponse((xlsx ? writeXlsx(sheets) : sheetsToCsv(sheets)) as BodyInit, {
      headers: {
        'Content-Type': xlsx ? XLSX_MIME : 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="${name}"`,
        'Cache-Control': 'private, no-store'
      }
    })
  } catch (failure) {
    console.error('[analytics] performance export', (failure as Error).message)

    return NextResponse.json({ error: 'Unable to export the report.' }, { status: 500 })
  }
}
