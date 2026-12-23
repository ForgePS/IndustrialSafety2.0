import type { Metadata } from 'next'
import Link from 'next/link'
import { Button } from '@repo/ui/components/ui/button'
import { Card, CardContent } from '@repo/ui/components/ui/card'

import ListCapNote from '@/components/common/ListCapNote'
import { JSA_CORRECTIVE_ACTION_LIST_LIMIT, listJsaCorrectiveActions } from '@/lib/forgeJsaBriefings'
import { requireJsaPageActor } from '@/lib/forgeJsaPageData'

export const metadata: Metadata = { title: 'JSA corrective actions' }

const CorrectiveActionsPage = async ({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) => {
  const actor = await requireJsaPageActor('jsa_jha.view')
  const sp = await searchParams
  const result = await listJsaCorrectiveActions(actor, { open: sp.open !== 'false' })

  if (!result.ok) return <p className='text-red-700'>{result.error}</p>
  
return (
    <div className='flex flex-col gap-3'>
      <h1 className='text-2xl font-semibold'>Corrective actions from JSAs</h1>
      <div className='flex gap-2'>
        <Button variant={sp.open !== 'false' ? 'default' : 'outline'} asChild>
          <Link href='/jsas/corrective-actions'>Open</Link>
        </Button>
        <Button variant={sp.open === 'false' ? 'default' : 'outline'} asChild>
          <Link href='/jsas/corrective-actions?open=false'>All</Link>
        </Button>
      </div>
      <Card>
        <CardContent className='overflow-x-auto pt-4'>
          {result.rows.length === 0 ? (
            <p className='text-sm text-slate-600'>No corrective actions. Raise them from a stop-work report or a JSA hazard.</p>
          ) : (
            <table className='w-full text-sm'>
              <thead>
                <tr className='text-left text-slate-500'>
                  <th>Action</th>
                  <th>JSA</th>
                  <th>Source</th>
                  <th>Status</th>
                  <th>Due</th>
                </tr>
              </thead>
              <tbody>
                {result.rows.map((r: any) => (
                  <tr key={r.id} className='border-t'>
                    <td>
                      <Link className='text-primary underline' href={'/corrective-actions/' + r.forge_corrective_actions?.id}>
                        {r.forge_corrective_actions?.action_number} {r.forge_corrective_actions?.title}
                      </Link>
                    </td>
                    <td>{r.forge_jsas?.jsa_number}</td>
                    <td>{r.stop_work_report_id ? 'Stop-work' : r.hazard_id ? 'Hazard' : 'JSA'}</td>
                    <td>{String(r.forge_corrective_actions?.status || '').replace(/_/g, ' ')}</td>
                    <td>{r.forge_corrective_actions?.due_at ? String(r.forge_corrective_actions.due_at).slice(0, 10) : '-'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <ListCapNote count={result.rows.length} limit={JSA_CORRECTIVE_ACTION_LIST_LIMIT} what='corrective actions' hint='Older ones are in the Corrective Actions register.' />
        </CardContent>
      </Card>
    </div>
  )
}

export default CorrectiveActionsPage
