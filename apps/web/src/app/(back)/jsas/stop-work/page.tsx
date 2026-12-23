import type { Metadata } from 'next'
import { Card, CardContent, CardHeader, CardTitle } from '@repo/ui/components/ui/card'

import { StopWorkForm, StopWorkResolve } from '@/components/jsa/StopWorkControls'
import { jsaScopeFilter, can, db } from '@/lib/forgeJsaAccess'
import { listStopWorkReports } from '@/lib/forgeJsaBriefings'
import { loadJsaOptions, requireJsaPageActor } from '@/lib/forgeJsaPageData'

export const metadata: Metadata = { title: 'Stop-work reports' }

const StopWorkPage = async ({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) => {
  const actor = await requireJsaPageActor('jsa_jha.stopwork_report')
  const sp = await searchParams
  const [result, options] = await Promise.all([listStopWorkReports(actor, { status: sp.status || null }), loadJsaOptions(actor.organizationId)])
  let activeQuery = db().from('forge_jsas').select('id, jsa_number, title').eq('organization_id', actor.organizationId).eq('status', 'active').order('jsa_number').limit(1000)

  activeQuery = (await jsaScopeFilter(actor, 'jsa_jha.view'))(activeQuery)
  const { data: active } = can(actor, 'jsa_jha.view') ? await activeQuery : { data: [] }

  return (
    <div className='flex flex-col gap-4'>
      <h1 className='text-2xl font-semibold'>Stop-work reports</h1>
      <Card className='border-red-300'>
        <CardHeader>
          <CardTitle>Report a stop-work</CardTitle>
        </CardHeader>
        <CardContent>
          <StopWorkForm jsas={(active || []).map((j: any) => ({ id: j.id, label: j.jsa_number + ' ' + j.title }))} locations={options.locations} />
        </CardContent>
      </Card>
      {!result.ok ? (
        <p className='text-red-700'>{result.error}</p>
      ) : (
        <div className='flex flex-col gap-2'>
          {result.rows.length === 0 ? <p className='text-sm text-slate-600'>No stop-work reports.</p> : null}
          {result.rows.map((r: any) => (
            <Card key={r.id}>
              <CardContent className='flex flex-col gap-2 pt-4 text-sm'>
                <div className='flex flex-wrap items-center justify-between gap-2'>
                  <span className='font-semibold'>
                    {r.report_number} {r.forge_jsas ? '· ' + r.forge_jsas.jsa_number + ' Rev ' + r.forge_jsas.revision_label : ''}
                  </span>
                  <span className={r.status === 'open' ? 'font-semibold text-red-700' : 'text-slate-600'}>{r.status.replace(/_/g, ' ')}</span>
                </div>
                <p>{r.description}</p>
                {r.immediate_action ? <p className='text-slate-600'>Immediate action: {r.immediate_action}</p> : null}
                {r.requires_jsa_revision ? <p className='text-amber-700'>JSA revision required before restart.</p> : null}
                {r.resolution ? <p className='text-slate-600'>Resolution: {r.resolution}</p> : null}
                <p className='text-xs text-slate-500'>Reported {new Date(r.reported_at).toLocaleString()}</p>
                <StopWorkResolve report={r} canResolve={can(actor, 'jsa_jha.stopwork_resolve')} canCreateCapa={can(actor, 'corrective_actions.create')} />
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  )
}

export default StopWorkPage
