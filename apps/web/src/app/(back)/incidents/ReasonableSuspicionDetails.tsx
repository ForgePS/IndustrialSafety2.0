import Link from 'next/link'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@repo/ui/components/ui/card'

import { REASONABLE_SUSPICION_TITLE, reasonableSuspicionDetailRows } from '@/lib/forgeReasonableSuspicionRules'
import type { ReasonableSuspicion } from '@/lib/forgeReasonableSuspicionRules'

/** Read-only observation on the incident page (1.0 incident-report-panel's reasonable suspicion block). */
const ReasonableSuspicionDetails = ({ incidentId, observation }: { incidentId: string; observation: ReasonableSuspicion }) => (
  <Card data-testid='reasonable-suspicion-details'>
    <CardHeader>
      <div className='flex flex-wrap items-start justify-between gap-3'>
        <div>
          <CardTitle>{REASONABLE_SUSPICION_TITLE}</CardTitle>
          <CardDescription>The supervisor&apos;s record of the signs that led to testing.</CardDescription>
        </div>
        <Link className='text-primary text-sm font-semibold hover:underline' href={`/incidents/${incidentId}/reasonable-suspicion/print`}>
          Print observation
        </Link>
      </div>
    </CardHeader>
    <CardContent className='flex flex-col gap-4 text-sm'>
      <dl className='grid gap-2 md:grid-cols-[200px_minmax(0,1fr)]'>
        {reasonableSuspicionDetailRows(observation).map(row => (
          <div key={row.label} className='contents'>
            <dt className='text-textSecondary text-xs md:text-sm'>{row.label}</dt>
            <dd className='whitespace-pre-wrap'>{row.value}</dd>
          </div>
        ))}
      </dl>
      {observation.observerSignature || observation.secondObserverSignature ? (
        <div className='grid gap-4 md:grid-cols-2'>
          {observation.observerSignature ? (
            <div>
              <div className='text-textSecondary mb-1 text-xs'>Supervisor signature</div>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={observation.observerSignature} alt='Supervisor signature' className='h-24 w-full rounded-md border bg-white object-contain' />
            </div>
          ) : null}
          {observation.secondObserverSignature ? (
            <div>
              <div className='text-textSecondary mb-1 text-xs'>Second observer signature</div>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={observation.secondObserverSignature} alt='Second observer signature' className='h-24 w-full rounded-md border bg-white object-contain' />
            </div>
          ) : null}
        </div>
      ) : null}
    </CardContent>
  </Card>
)

export default ReasonableSuspicionDetails
