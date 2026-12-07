import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { Card, CardContent } from '@repo/ui/components/ui/card'

import PrintButton from '@/components/supplies/PrintButton'
import { SupplyHeader } from '@/components/supplies/SupplyBadges'
import {
  companyTimeZone,
  covers,
  listMovements,
  loadIssue,
  nameMaps,
  unitAndLotLabels,
  userNames
} from '@/lib/forgeSupplyAccess'
import { formatQuantity, isUuid } from '@/lib/forgeSupplyRules'
import { supplyPage } from '@/lib/forgeSupplyServer'

export const metadata: Metadata = { title: 'Supply issue' }

/**
 * Port slice 28: one issue, laid out to print as the receipt and acknowledgment the person signed (1.0 printed the
 * same form from the issue screen).
 */
const IssuePage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params
  const page = await supplyPage()
  const issue = isUuid(id) ? await loadIssue(page.organizationId, id) : null

  if (!issue || !covers(page.grant, issue.location_id)) notFound()

  const [timeZone, lines, names] = await Promise.all([
    companyTimeZone(page.organizationId),
    listMovements(page.organizationId, { locations: [issue.location_id] }, { issueId: issue.id }),
    nameMaps(page.organizationId)
  ])

  const [users, labels] = await Promise.all([
    userNames([issue.issued_by || '']),
    unitAndLotLabels(
      page.organizationId,
      lines.map(line => line.serial_id || ''),
      lines.map(line => line.lot_id || '')
    )
  ])

  const when = (iso: string) =>
    new Date(iso).toLocaleString('en-US', { timeZone, dateStyle: 'long', timeStyle: 'short' })

  return (
    <div className='flex flex-col gap-6' data-issue={issue.issue_number}>
      <SupplyHeader
        title={`Issue ${issue.issue_number}`}
        description={`${page.organizationName} · ${when(issue.issued_at)}`}
      >
        <PrintButton />
        {issue.personnel_id ? (
          <Link
            href={'/supplies/assignments?person=' + issue.personnel_id}
            className='text-primary self-center text-sm hover:underline'
          >
            Their PPE
          </Link>
        ) : null}
      </SupplyHeader>
      <Card>
        <CardContent className='flex flex-col gap-4 p-6'>
          <dl className='grid gap-3 text-sm sm:grid-cols-2'>
            <div>
              <dt className='text-textSecondary text-xs'>Received by</dt>
              <dd className='font-medium'>
                {issue.personnel_id
                  ? names.people.get(issue.personnel_id) || issue.recipient_name
                  : issue.recipient_name}
              </dd>
            </div>
            <div>
              <dt className='text-textSecondary text-xs'>Department</dt>
              <dd>{issue.department_id ? names.departments.get(issue.department_id) : ''}</dd>
            </div>
            <div>
              <dt className='text-textSecondary text-xs'>Issued from</dt>
              <dd>
                {names.rooms.get(issue.supply_location_id)} · {names.locations.get(issue.location_id)}
              </dd>
            </div>
            <div>
              <dt className='text-textSecondary text-xs'>Issued by</dt>
              <dd>{issue.issued_by ? users.get(issue.issued_by) : ''}</dd>
            </div>
          </dl>
          <table className='w-full text-sm'>
            <thead className='text-textSecondary border-b text-left text-xs uppercase'>
              <tr>
                <th className='py-2'>Item</th>
                <th className='py-2'>Lot / unit</th>
                <th className='py-2 text-right'>Quantity</th>
                <th className='py-2'>Assigned</th>
              </tr>
            </thead>
            <tbody>
              {lines.map(line => (
                <tr
                  key={line.id}
                  className='border-b last:border-0'
                  data-issue-line={names.items.get(line.item_id)?.item_number}
                >
                  <td className='py-2'>
                    {names.items.get(line.item_id)?.name}
                    {line.variant_id ? ` (${names.variants.get(line.variant_id)})` : ''}
                    <span className='text-textSecondary block text-xs'>
                      {names.items.get(line.item_id)?.item_number}
                    </span>
                  </td>
                  <td className='py-2'>
                    {line.serial_id
                      ? labels.units.get(line.serial_id)
                      : line.lot_id
                        ? labels.lots.get(line.lot_id)
                        : ''}
                  </td>
                  <td className='py-2 text-right'>
                    {formatQuantity(Math.abs(line.quantity))} {names.items.get(line.item_id)?.unit_of_measure}
                  </td>
                  <td className='py-2'>{line.assignment_id ? 'Yes' : ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {issue.training_override_reason ? (
            <p className='text-destructive text-sm' data-override>
              Issued without the required training: {issue.training_override_reason}
            </p>
          ) : null}
          {issue.note ? <p className='text-sm'>Note: {issue.note}</p> : null}
          <div className='flex flex-col gap-2 border-t pt-4'>
            <p className='text-sm'>
              I received the items above and will use and care for them as trained. I will report damage and return
              items assigned to me when asked.
            </p>
            {issue.signature_data_url ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={issue.signature_data_url}
                alt={`Signature of ${issue.recipient_name}`}
                className='h-24 w-auto self-start border-b'
                data-signature-image
              />
            ) : (
              <p className='text-textSecondary text-sm'>Not signed.</p>
            )}
            <span className='text-textSecondary text-xs'>
              {issue.recipient_name}
              {issue.signed_at ? ` · signed ${when(issue.signed_at)}` : ''}
            </span>
          </div>
        </CardContent>
      </Card>
    </div>
  )
}

export default IssuePage
