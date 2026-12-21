import type { Metadata } from 'next'
import Link from 'next/link'
import { Button } from '@repo/ui/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@repo/ui/components/ui/card'

import { db } from '@/lib/forgeJsaAccess'
import { getJsaDashboard } from '@/lib/forgeJsaManagement'
import { loadJsaOptions, requireJsaPageActor } from '@/lib/forgeJsaPageData'
import { statusLabel } from '@/lib/forgeJsaWorkflowRules'

export const metadata: Metadata = { title: 'JSA dashboard' }

const FILTERS = ['locationId', 'departmentId', 'workAreaId', 'equipmentId', 'category', 'riskLevel', 'status', 'personnelId', 'from', 'to'] as const
const select = 'h-9 w-full rounded-md border border-input bg-background px-2 text-sm'

const Stat = ({ label, value, href, tone }: { label: string; value: number; href?: string; tone?: string }) => {
  const body = (
    <Card className={tone}>
      <CardContent className='pt-5'>
        <p className='text-sm text-slate-600'>{label}</p>
        <p className='text-3xl font-semibold tabular-nums'>{value}</p>
      </CardContent>
    </Card>
  )

  
return href ? <Link href={href}>{body}</Link> : body
}

const JsaDashboardPage = async ({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) => {
  const actor = await requireJsaPageActor('jsa_jha.analytics_view')
  const sp = await searchParams
  const filters = Object.fromEntries(FILTERS.map(k => [k, sp[k] || null]))

  const [result, options, categories] = await Promise.all([
    getJsaDashboard(actor, filters),
    loadJsaOptions(actor.organizationId),
    db().from('forge_jsa_template_categories').select('category_key, name').order('sort_order')
  ])

  const sel = (name: string, label: string, list: { id: string; label: string }[]) => (
    <label className='flex flex-col gap-1 text-sm'>
      {label}
      <select name={name} defaultValue={sp[name] || ''} className={select}>
        <option value=''>All</option>
        {list.map(o => (
          <option key={o.id} value={o.id}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  )

  return (
    <div className='flex flex-col gap-4'>
      <div className='flex flex-wrap items-center justify-between gap-2'>
        <h1 className='text-2xl font-semibold'>JSA dashboard</h1>
        {result.ok ? <span className='text-xs text-slate-500'>Live data as of {new Date(result.generatedAt).toLocaleString()}</span> : null}
      </div>
      <form className='grid gap-2 rounded-md border p-3 md:grid-cols-5' method='get'>
        {sel('locationId', 'Facility', options.locations)}
        {sel('departmentId', 'Department', options.departments)}
        {sel('workAreaId', 'Work area', options.areas)}
        {sel('equipmentId', 'Equipment', options.assets)}
        {sel('category', 'Template category', (categories.data || []).map((c: any) => ({ id: c.category_key, label: c.name })))}
        {sel('riskLevel', 'Highest residual risk', ['low', 'moderate', 'high', 'critical'].map(b => ({ id: b, label: b[0].toUpperCase() + b.slice(1) })))}
        {sel(
          'status',
          'Approval status',
          ['draft', 'changes_requested', 'site_validation', 'supervisor_review', 'safety_manager_review', 'approved', 'active', 'suspended', 'rejected'].map(s => ({ id: s, label: statusLabel(s) }))
        )}
        {sel('personnelId', 'Assigned employee', options.personnel)}
        <label className='flex flex-col gap-1 text-sm'>
          Updated from
          <input type='date' name='from' defaultValue={sp.from || ''} className={select} />
        </label>
        <label className='flex flex-col gap-1 text-sm'>
          Updated to
          <input type='date' name='to' defaultValue={sp.to || ''} className={select} />
        </label>
        <div className='flex gap-2 md:col-span-5'>
          <Button type='submit'>Apply filters</Button>
          <Button variant='outline' asChild>
            <Link href='/jsas/dashboard'>Clear</Link>
          </Button>
        </div>
      </form>

      {!result.ok ? (
        <p className='text-red-700'>{result.error}</p>
      ) : (
        <>
          <div className='grid gap-3 sm:grid-cols-2 lg:grid-cols-4'>
            <Stat label='Total JSAs' value={result.counts.total} href='/jsas' />
            <Stat label='Approved / active' value={result.counts.approved} />
            <Stat label='Draft' value={result.counts.draft} />
            <Stat label='Pending approval' value={result.counts.pendingApproval} href='/jsas/approvals' />
            <Stat label='Expired reviews' value={result.counts.expiredReviews} tone={result.counts.expiredReviews ? 'border-red-400' : undefined} />
            <Stat label='Reviews due soon' value={result.counts.upcomingReviews} />
            <Stat label='High residual risk' value={result.counts.highRisk} tone={result.counts.highRisk ? 'border-orange-400' : undefined} />
            <Stat label='Critical residual risk' value={result.counts.criticalRisk} tone={result.counts.criticalRisk ? 'border-red-500' : undefined} />
            <Stat label='Outstanding acknowledgments' value={result.counts.outstandingAcknowledgments} href='/jsas/acknowledgments' />
            <Stat label='Active pre-job briefings' value={result.counts.activeBriefings} href='/jsas/briefings' />
            <Stat label='Outstanding corrective actions' value={result.counts.outstandingCorrectiveActions} href='/jsas/corrective-actions' />
            <Stat label={'Stop-work reports (' + result.counts.openStopWorkReports + ' open)'} value={result.counts.stopWorkReports} href='/jsas/stop-work' />
          </div>
          <div className='grid gap-3 md:grid-cols-2'>
            <Card>
              <CardHeader>
                <CardTitle>By approval status</CardTitle>
              </CardHeader>
              <CardContent>
                <Bars rows={result.byStatus.map(r => ({ label: statusLabel(r.status), count: r.count }))} total={result.counts.total} />
              </CardContent>
            </Card>
            <Card>
              <CardHeader>
                <CardTitle>By highest residual risk</CardTitle>
              </CardHeader>
              <CardContent>
                <Bars rows={result.byRisk.map(r => ({ label: r.band === 'not_assessed' ? 'Not assessed' : r.band[0].toUpperCase() + r.band.slice(1), count: r.count }))} total={result.counts.total} />
                <p className='mt-2 text-xs text-slate-500'>Site-validated residual risk is used where recorded; otherwise the assessed residual risk. Unassessed hazards are never counted as low.</p>
              </CardContent>
            </Card>
          </div>
        </>
      )}
    </div>
  )
}

const Bars = ({ rows, total }: { rows: { label: string; count: number }[]; total: number }) =>
  rows.length ? (
    <ul className='flex flex-col gap-2 text-sm'>
      {rows.map(r => (
        <li key={r.label} className='grid grid-cols-[140px_1fr_40px] items-center gap-2'>
          <span>{r.label}</span>
          <span className='h-2 rounded bg-slate-100'>
            <span className='block h-2 rounded bg-primary' style={{ width: (total ? Math.round((r.count / total) * 100) : 0) + '%' }} />
          </span>
          <span className='text-right tabular-nums'>{r.count}</span>
        </li>
      ))}
    </ul>
  ) : (
    <p className='text-sm text-slate-600'>No JSAs match these filters.</p>
  )

export default JsaDashboardPage
