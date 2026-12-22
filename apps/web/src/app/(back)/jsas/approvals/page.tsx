import type { Metadata } from 'next'
import Link from 'next/link'
import { Card, CardContent } from '@repo/ui/components/ui/card'

import { JsaStatusBadge } from '@/components/jsa/JsaBadges'
import { listApprovalQueue } from '@/lib/forgeJsaManagement'
import { requireJsaPageActor } from '@/lib/forgeJsaPageData'

export const metadata: Metadata = { title: 'JSA approval queue' }

const ApprovalsPage = async () => {
  const actor = await requireJsaPageActor('jsa_jha.view')
  const result = await listApprovalQueue(actor)

  if (!result.ok) return <p className='text-red-700'>{result.error}</p>
  
return (
    <div className='flex flex-col gap-3'>
      <h1 className='text-2xl font-semibold'>Approval queue</h1>
      <Card>
        <CardContent className='overflow-x-auto pt-4'>
          {result.rows.length === 0 ? (
            <p className='text-sm text-slate-600'>Nothing is awaiting validation or review.</p>
          ) : (
            <table className='w-full text-sm'>
              <thead>
                <tr className='text-left text-slate-500'>
                  <th>JSA</th>
                  <th>Rev</th>
                  <th>Stage</th>
                  <th>Submitted</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {result.rows.map((r: any) => (
                  <tr key={r.id} className='border-t'>
                    <td>
                      {r.jsa_number} {r.title}
                    </td>
                    <td>{r.revision_label}</td>
                    <td>
                      <JsaStatusBadge status={r.status} />
                    </td>
                    <td>{r.submitted_at ? new Date(r.submitted_at).toLocaleDateString() : '-'}</td>
                    <td>
                      <Link className='text-primary underline' href={'/jsas/' + r.id + '/manage'}>
                        {r.canDecide ? 'Review' : 'View'}
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </CardContent>
      </Card>
    </div>
  )
}

export default ApprovalsPage
