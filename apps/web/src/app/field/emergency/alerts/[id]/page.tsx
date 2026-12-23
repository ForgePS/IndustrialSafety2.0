import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'

import RespondPanel from '@/components/emergency/RespondPanel'
import OnlineOnly from '@/components/field/offline/OnlineOnly'
import { FieldScreenHeader, FieldSection } from '@/components/field/ops/FieldBits'
import { fieldPage } from '@/lib/forgeField'
import { alertUpdates, loadAlert, myResponse } from '@/lib/forgeEmergency'
import { alertTypeLabel, severityLabel } from '@/lib/forgeEmergencyRules'
import { isFieldId } from '@/lib/forgeFieldOpsRules'

export const metadata: Metadata = { title: 'Emergency alert' }

const KIND: Record<string, string> = { issued: 'Sent', update: 'Update', all_clear: 'All clear' }

/**
 * Field slice F6: one emergency alert on a phone. The people it was sent to answer "I'm safe" / "I need help" with
 * slice 14's own action; the roll call, updates and all-clear stay on the full site.
 */
const FieldAlert = async ({ params }: { params: Promise<{ id: string }> }) => {
  const session = await fieldPage()
  const { id } = await params

  if (!isFieldId(id)) notFound()
  const found = await loadAlert({ organizationId: session.organizationId, userId: session.userId, access: session.access, id })

  if (!found) notFound()

  const { alert, isRecipient, canSeeAll, canManage } = found
  const [updates, mine] = await Promise.all([alertUpdates(alert.id), isRecipient ? myResponse(alert.id, session.userId) : Promise.resolve(null)])
  const active = alert.status === 'active'

  return (
    <div className='flex flex-col gap-6'>
      <FieldScreenHeader title='Emergency alert' back={{ href: '/field/emergency', label: 'Emergency' }} />
      <div
        className={'rounded-lg border-2 p-4 ' + (active ? (alert.is_drill ? 'border-amber-500 bg-amber-50 dark:bg-amber-950/30' : 'border-red-600 bg-red-50 dark:bg-red-950/30') : 'border-divider')}
        data-field-alert-status={alert.status}
      >
        <p className='text-xs font-semibold uppercase tracking-wide'>
          {alert.is_drill ? 'Drill · ' : ''}
          {alertTypeLabel(alert.alert_type)} · {severityLabel(alert.severity)} · {active ? 'Active' : 'All clear'}
        </p>
        <p className='text-textPrimary mt-1 text-2xl font-extrabold'>{alert.headline}</p>
        <p className='mt-2 whitespace-pre-line text-base'>{alert.message}</p>
        {alert.instructions ? <p className='mt-2 whitespace-pre-line text-base font-semibold'>{alert.instructions}</p> : null}
        <p className='text-textSecondary mt-3 text-xs'>
          {alert.alert_number} · sent {new Date(alert.sent_at).toLocaleString()}
        </p>
      </div>

      {isRecipient && active && alert.requires_response ? (
        <div className='bg-backgroundPaper border-divider rounded-lg border p-4'>
          <OnlineOnly reason='alert'>
            <RespondPanel alertId={alert.id} current={mine} />
          </OnlineOnly>
        </div>
      ) : null}

      {updates.length > 1 ? (
        <FieldSection title='Updates'>
          <ol className='flex flex-col gap-3 text-sm' data-field-alert-timeline>
            {[...updates].reverse().map((update: any) => (
              <li key={update.id} className='border-divider border-s-2 ps-3'>
                <p className='text-xs font-semibold'>
                  {KIND[update.kind] || update.kind} · {new Date(update.created_at).toLocaleString()}
                </p>
                <p className='font-semibold'>{update.headline}</p>
                <p className='whitespace-pre-line'>{update.message}</p>
              </li>
            ))}
          </ol>
        </FieldSection>
      ) : null}

      {canSeeAll || canManage ? (
        <Link href={`/emergency/alerts/${alert.id}`} className='text-primary min-h-11 py-2 text-sm font-semibold'>
          {canManage ? 'Roll call, updates and all clear on the full site' : 'Roll call on the full site'}
        </Link>
      ) : null}
    </div>
  )
}

export default FieldAlert
