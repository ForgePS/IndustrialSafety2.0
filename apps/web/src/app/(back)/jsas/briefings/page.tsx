import type { Metadata } from 'next'
import Link from 'next/link'
import { Card, CardContent, CardHeader, CardTitle } from '@repo/ui/components/ui/card'

import ListCapNote from '@/components/common/ListCapNote'
import { CreateBriefingForm } from '@/components/jsa/BriefingControls'
import { jsaScopeFilter, db } from '@/lib/forgeJsaAccess'
import { BRIEFING_LIST_LIMIT, listBriefings } from '@/lib/forgeJsaBriefings'
import { loadJsaOptions, requireJsaPageActor } from '@/lib/forgeJsaPageData'

export const metadata: Metadata = { title: 'Pre-job briefings' }

const BriefingsPage = async ({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) => {
  const actor = await requireJsaPageActor('jsa_jha.execute')
  const sp = await searchParams
  let fieldQuery = db().from('forge_jsas').select('id, jsa_number, title, revision_label').eq('organization_id', actor.organizationId).eq('authorized_for_field_use', true).order('jsa_number').limit(1000)

  fieldQuery = (await jsaScopeFilter(actor, 'jsa_jha.execute'))(fieldQuery)
  const [result, options, { data: fieldJsas }] = await Promise.all([listBriefings(actor, { status: sp.status || 'open' }), loadJsaOptions(actor.organizationId), fieldQuery])

  return (
    <div className='flex flex-col gap-4'>
      <h1 className='text-2xl font-semibold'>Pre-job briefings</h1>
      <Card>
        <CardHeader>
          <CardTitle>Plan a briefing</CardTitle>
        </CardHeader>
        <CardContent>
          {(fieldJsas || []).length ? (
            <CreateBriefingForm jsas={(fieldJsas || []).map((j: any) => ({ id: j.id, label: j.jsa_number + ' ' + j.title + ' (Rev ' + j.revision_label + ')' }))} personnel={options.personnel} assets={options.assets} />
          ) : (
            <p className='text-sm text-slate-600'>No JSA is active and site-validated in your scope. Briefings can only use field-authorized revisions.</p>
          )}
        </CardContent>
      </Card>
      <div className='flex gap-3 text-sm'>
        <Link className={!sp.status || sp.status === 'open' ? 'font-semibold' : 'text-primary underline'} href='/jsas/briefings'>
          Open
        </Link>
        <Link className={sp.status === 'completed' ? 'font-semibold' : 'text-primary underline'} href='/jsas/briefings?status=completed'>
          Completed
        </Link>
      </div>
      {!result.ok ? (
        <p className='text-red-700'>{result.error}</p>
      ) : (
        <Card>
          <CardContent className='overflow-x-auto pt-4'>
            {result.rows.length === 0 ? (
              <p className='text-sm text-slate-600'>No briefings.</p>
            ) : (
              <table className='w-full text-sm'>
                <thead>
                  <tr className='text-left text-slate-500'>
                    <th>Briefing</th>
                    <th>JSA</th>
                    <th>Location</th>
                    <th>Status</th>
                    <th>Authorization</th>
                  </tr>
                </thead>
                <tbody>
                  {result.rows.map((r: any) => (
                    <tr key={r.id} className='border-t'>
                      <td>
                        <Link className='text-primary underline' href={'/jsas/briefings/' + r.id}>
                          {r.execution_number}
                        </Link>
                      </td>
                      <td>
                        {r.forge_jsas?.jsa_number} Rev {r.forge_jsas?.revision_label}
                      </td>
                      <td>{r.work_location || '-'}</td>
                      <td>{r.status}</td>
                      <td className={r.reassessment_required ? 'text-red-700' : ''}>{r.reassessment_required ? 'Reassessment required' : r.authorization_status}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            <ListCapNote count={result.rows.length} limit={BRIEFING_LIST_LIMIT} what='briefings' hint='Older ones are on their JSA.' />
          </CardContent>
        </Card>
      )}
    </div>
  )
}

export default BriefingsPage
