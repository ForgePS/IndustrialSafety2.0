import type { Metadata } from 'next'
import { redirect } from 'next/navigation'

import { loadScanSupplyContext } from '../context'
import ScanPageShell from '@/components/scan/ScanPageShell'
import { RequestLineStatusBadge, RequestStatusBadge } from '@/components/supplies/SupplyBadges'
import { scanPath } from '@/lib/forgeScanRules'
import { companyTimeZone, nameMaps } from '@/lib/forgeSupplyAccess'
import { lineLabel, linesForRequests, listPersonRequests } from '@/lib/forgeSupplyRequests'
import { formatDate, formatQuantity } from '@/lib/forgeSupplyRules'

export const dynamic = 'force-dynamic'
export const metadata: Metadata = { title: 'My supply requests', robots: { index: false, follow: false } }

/** Port slice 28b: an identified employee's own supply requests, from a request station's QR code. */
const ScanMySupplyRequestsPage = async ({ params }: { params: Promise<{ token: string }> }) => {
  const { token } = await params
  const loaded = await loadScanSupplyContext(token)

  if (loaded.kind === 'unavailable') redirect('/q/unavailable')
  const { qr, target, viewer } = loaded

  if (viewer.kind === 'anonymous') {
    if (qr.accessMode === 'signed_in')
      redirect(`/auth/login?next=${encodeURIComponent(`${scanPath(qr.token)}/supplies/mine`)}`)
    redirect(`${scanPath(qr.token)}?next=supply-mine`)
  }

  const shell = (children: React.ReactNode) => (
    <ScanPageShell qr={qr} target={target} viewer={viewer} title='My supply requests' back>
      {children}
    </ScanPageShell>
  )

  if (!viewer.personnelId) return shell(<p className='text-sm'>Your login isn&apos;t linked to a personnel record.</p>)

  const [timeZone, requests, names] = await Promise.all([
    companyTimeZone(qr.organizationId),
    listPersonRequests(qr.organizationId, viewer.personnelId, 20),
    nameMaps(qr.organizationId)
  ])

  const lines = await linesForRequests(requests.map(request => request.id))

  return shell(
    <div className='flex flex-col gap-3' data-scan-my-requests>
      {requests.length ? (
        requests.map(request => (
          <div key={request.id} className='rounded-lg border p-3 text-sm' data-my-request={request.request_number}>
            <div className='flex flex-wrap items-center justify-between gap-2'>
              <span>
                <span className='font-medium'>{request.request_number}</span>
                <span className='text-textSecondary'>
                  {' · '}
                  {new Date(request.submitted_at).toLocaleString('en-US', {
                    timeZone,
                    dateStyle: 'medium',
                    timeStyle: 'short'
                  })}
                </span>
              </span>
              <RequestStatusBadge status={request.status} />
            </div>
            <ul className='mt-2 flex flex-col gap-1'>
              {(lines.get(request.id) || []).map(line => (
                <li key={line.id} className='flex flex-wrap items-center justify-between gap-2'>
                  <span>
                    {formatQuantity(line.quantity_requested)} × {lineLabel(line, names)}
                    {line.expected_on ? (
                      <span className='text-textSecondary'> · expected {formatDate(line.expected_on)}</span>
                    ) : null}
                  </span>
                  <RequestLineStatusBadge status={line.status} />
                </li>
              ))}
            </ul>
            {request.employee_message ? <p className='bg-muted mt-2 rounded p-2'>{request.employee_message}</p> : null}
            {request.denial_reason ? <p className='mt-2'>Denied: {request.denial_reason}</p> : null}
          </div>
        ))
      ) : (
        <p className='text-textSecondary text-sm'>You haven&apos;t requested anything yet.</p>
      )}
    </div>
  )
}

export default ScanMySupplyRequestsPage
