import type { Metadata } from 'next'
import Link from 'next/link'

import { RequestStatusBadge } from '@/components/supplies/SupplyBadges'
import { FieldAction, FieldEmpty, FieldListLink, FieldNotAllowed, FieldScreenHeader, FieldSection } from '@/components/field/ops/FieldBits'
import { fieldPage } from '@/lib/forgeField'
import { isFieldId } from '@/lib/forgeFieldOpsRules'
import { companyTimeZone, nameMaps } from '@/lib/forgeSupplyAccess'
import { lineLabel, linesForRequests, listPersonRequests, requesterSession } from '@/lib/forgeSupplyRequests'
import { formatQuantity } from '@/lib/forgeSupplyRules'
import { supplySession } from '@/lib/forgeSupplyServer'

export const metadata: Metadata = { title: 'Safety supplies' }

const one = (value: unknown) => (typeof value === 'string' ? value : '')

/**
 * Field slice F6: Safety supplies. Ask for PPE or supplies (supplies.request) and follow your requests; people who
 * hand out supplies (supplies.issue) issue them here with the receiver's signature. Slice 28's own forms and rules.
 */
const FieldSupplies = async ({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) => {
  const session = await fieldPage()

  // Like the full site's My supply requests: asking needs supplies.request only, not the Supplies menu (supplies.view).
  const [requester, supplies] = await Promise.all([requesterSession(), session.view.moduleRoutes.has('/supplies') ? supplySession() : null])
  const canIssue = Boolean(supplies?.rights.issue)

  if (!requester && !canIssue) return <FieldNotAllowed title='Safety supplies'>You don&apos;t have permission to request or issue supplies.</FieldNotAllowed>

  const params = await searchParams
  const requested = isFieldId(one(params.requested))
  const issued = one(params.issued)

  const [timeZone, requests, names] = requester?.personnel
    ? await Promise.all([companyTimeZone(requester.organizationId), listPersonRequests(requester.organizationId, requester.personnel.id, 20), nameMaps(requester.organizationId)])
    : [null, [], null]

  const lines = requests.length ? await linesForRequests(requests.map(request => request.id)) : new Map()

  return (
    <div className='flex flex-col gap-6'>
      <FieldScreenHeader title='Safety supplies' />

      {requested ? (
        <p role='status' className='rounded-lg border-2 border-green-600 bg-green-50 p-3 text-sm font-semibold dark:bg-green-950/30' data-testid='field-supplies-requested'>
          Request sent. The safety team will let you know when it&apos;s ready.
        </p>
      ) : null}
      {isFieldId(issued) ? (
        <p role='status' className='rounded-lg border-2 border-green-600 bg-green-50 p-3 text-sm font-semibold dark:bg-green-950/30' data-testid='field-supplies-issued'>
          Supplies issued and signed for.{' '}
          <Link href={`/supplies/issues/${issued}`} className='text-primary underline'>
            See the record
          </Link>
        </p>
      ) : null}

      <div className='grid grid-cols-1 gap-3 sm:grid-cols-2'>
        {requester ? <FieldAction href='/field/supplies/request' label='Request supplies' description='PPE or supplies for yourself' primary data-field-supplies-action='request' /> : null}
        {canIssue ? <FieldAction href='/field/supplies/issue' label='Issue supplies' description='Hand out supplies; the person signs' data-field-supplies-action='issue' /> : null}
      </div>

      {requester ? (
        <FieldSection title='My requests' testId='field-supply-requests'>
          {!requester.personnel ? (
            <FieldEmpty>Your login isn&apos;t linked to a personnel record, so you can&apos;t request supplies yet. Ask your administrator to link it.</FieldEmpty>
          ) : requests.length ? (
            <ul className='flex flex-col gap-2'>
              {requests.map(request => (
                <li key={request.id}>
                  <FieldListLink
                    href={`/supplies/my-requests/${request.id}`}
                    title={request.request_number}
                    detail={[
                      new Date(request.submitted_at).toLocaleString('en-US', { timeZone: timeZone || undefined, dateStyle: 'medium', timeStyle: 'short' }),
                      (lines.get(request.id) || []).map((line: any) => `${formatQuantity(line.quantity_requested)} × ${lineLabel(line, names!)}`).join(', ')
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                    badge={<RequestStatusBadge status={request.status} />}
                    data-field-supply-request={request.request_number}
                  />
                </li>
              ))}
            </ul>
          ) : (
            <FieldEmpty>You haven&apos;t requested anything yet.</FieldEmpty>
          )}
        </FieldSection>
      ) : null}
    </div>
  )
}

export default FieldSupplies
