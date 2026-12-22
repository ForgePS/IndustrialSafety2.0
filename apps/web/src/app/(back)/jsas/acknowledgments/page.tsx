import type { Metadata } from 'next'
import Link from 'next/link'
import { Button } from '@repo/ui/components/ui/button'
import { Card, CardContent } from '@repo/ui/components/ui/card'

import { listAcknowledgmentStatus } from '@/lib/forgeJsaManagement'
import { requireJsaPageActor } from '@/lib/forgeJsaPageData'

export const metadata: Metadata = { title: 'Employee acknowledgments' }

const AcknowledgmentsPage = async ({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) => {
  const actor = await requireJsaPageActor('jsa_jha.assign')
  const sp = await searchParams
  const result = await listAcknowledgmentStatus(actor, { status: sp.status || null })

  if (!result.ok) return <p className='text-red-700'>{result.error}</p>
  
return (
    <div className='flex flex-col gap-3'>
      <h1 className='text-2xl font-semibold'>Employee acknowledgments</h1>
      <p className='text-sm text-slate-600'>
        Status against the revision currently in effect. An acknowledgment of an earlier revision does not count. A JSA acknowledgment is not a substitute for required
        training, qualification or permits.
      </p>
      <form method='get' className='flex gap-2'>
        <select name='status' defaultValue={sp.status || ''} className='h-9 rounded-md border px-2 text-sm'>
          <option value=''>All</option>
          <option value='outstanding'>Outstanding</option>
          <option value='overdue'>Overdue</option>
          <option value='previous_revision'>Previous revision only</option>
          <option value='acknowledged'>Acknowledged</option>
        </select>
        <Button variant='outline' type='submit'>
          Filter
        </Button>
      </form>
      <Card>
        <CardContent className='overflow-x-auto pt-4'>
          {result.rows.length === 0 ? (
            <p className='text-sm text-slate-600'>No assignments match. Assign employees from a JSA&apos;s Approvals section.</p>
          ) : (
            <table className='w-full text-sm'>
              <thead>
                <tr className='text-left text-slate-500'>
                  <th>Employee</th>
                  <th>JSA</th>
                  <th>Due</th>
                  <th>Status</th>
                  <th>Last acknowledged</th>
                </tr>
              </thead>
              <tbody>
                {result.rows.map((r: any) => (
                  <tr key={r.assignmentId} className='border-t'>
                    <td>{r.employee}</td>
                    <td>
                      <Link className='text-primary underline' href={'/jsas/' + r.rootJsaId + '/manage'}>
                        {r.jsaNumber} {r.jsaTitle}
                      </Link>
                    </td>
                    <td>{r.dueDate || '-'}</td>
                    <td className={r.status === 'acknowledged' ? 'text-emerald-700' : r.status === 'overdue' ? 'text-red-700' : 'text-amber-700'}>{r.status.replace(/_/g, ' ')}</td>
                    <td>{r.lastAcknowledgedAt ? new Date(r.lastAcknowledgedAt).toLocaleDateString() : '-'}</td>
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

export default AcknowledgmentsPage
