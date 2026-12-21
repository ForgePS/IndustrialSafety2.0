import type { Metadata } from 'next'
import Link from 'next/link'
import { Card, CardContent } from '@repo/ui/components/ui/card'

import { listMyAssignedJsas } from '@/lib/forgeJsaManagement'
import { requireJsaPageActor } from '@/lib/forgeJsaPageData'

export const metadata: Metadata = { title: 'My assigned JSAs' }

const LABEL: Record<string, string> = {
  acknowledged: 'Acknowledged',
  outstanding: 'To acknowledge',
  overdue: 'Overdue',
  previous_revision: 'New revision - acknowledge again'
}

const AssignedPage = async () => {
  const actor = await requireJsaPageActor('jsa_jha.acknowledge')
  const result = await listMyAssignedJsas(actor)

  
return (
    <div className='mx-auto flex max-w-2xl flex-col gap-3'>
      <h1 className='text-2xl font-semibold'>My assigned JSAs</h1>
      {!result.linked ? <p className='text-amber-700'>Your user is not linked to an employee record, so no JSAs can be assigned to you. Ask an administrator to link it.</p> : null}
      {result.linked && result.rows.length === 0 ? <p className='text-slate-600'>Nothing is assigned to you.</p> : null}
      {result.rows.map((r: any) => (
        <Card key={r.assignmentId}>
          <CardContent className='flex flex-col gap-1 pt-4'>
            <div className='flex items-start justify-between gap-2'>
              <span className='font-medium'>
                {r.jsaNumber} {r.title}
              </span>
              <span className={'text-sm font-semibold ' + (r.status === 'acknowledged' ? 'text-emerald-700' : r.status === 'overdue' ? 'text-red-700' : 'text-amber-700')}>{LABEL[r.status]}</span>
            </div>
            <span className='text-sm text-slate-600'>
              {r.currentRevisionId ? 'Current revision ' + r.revisionLabel : 'No revision is in effect yet'}
              {r.dueDate ? ' · due ' + r.dueDate : ''}
            </span>
            {r.currentRevisionId ? (
              <Link className='text-primary underline' href={'/jsas/' + r.currentRevisionId + '/field'}>
                {r.status === 'acknowledged' ? 'Open' : 'Review and acknowledge'}
              </Link>
            ) : null}
          </CardContent>
        </Card>
      ))}
    </div>
  )
}

export default AssignedPage
