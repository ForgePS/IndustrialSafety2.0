'use client'

import { useState, useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'

import { requestSupportAccess } from '@/app/(back)/admin/creator/support-access/actions'
import { approveSupportAccess, declineSupportAccess, revokeSupportAccess } from '@/app/(back)/company/support-access/actions'
import { appPath } from '@/lib/appPath'
import type { TicketSupportAccess } from '@/lib/forgeSupportAccess'
import { GRANT_HOUR_CHOICES } from '@/lib/forgeSupportAccessRules'

const field = 'bg-background rounded-md border px-3 py-2 text-sm'
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : '')

/**
 * Forge Support access on a help desk ticket (supabase/migrations/20270524100000_forge_support_access_tickets.sql).
 *  - side "forge": staff ask for read-only access from the ticket, then open a session (whole company or as the
 *    requester).
 *  - side "customer": the company's administrators (tenant.users.manage) approve, decline or revoke it here.
 * Closing the ticket ends the access.
 */
const TicketSupportAccessCard = ({
  side,
  access,
  ticket,
  canAct
}: {
  side: 'forge' | 'customer'
  access: TicketSupportAccess | null
  ticket: { id: string; organizationId: string; number: string; subject: string; closed: boolean; requesterUserId?: string | null; requesterName?: string | null }
  canAct: boolean
}) => {
  const router = useRouter()
  const [pending, start] = useTransition()
  const [hours, setHours] = useState(access?.requestedHours || 24)
  const [message, setMessage] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null)
  const live = access?.status === 'pending' || access?.status === 'active'

  const run = (action: () => Promise<{ error?: string; message?: string }>) =>
    start(async () => {
      setMessage(null)
      const result: { error?: string; message?: string } = await action().catch(() => ({ error: 'That did not work. Please try again.' }))

      setMessage(result.error ? { tone: 'error', text: result.error } : { tone: 'ok', text: result.message || 'Done.' })
      if (!result.error) router.refresh()
    })

  if (side === 'customer' && !live) return null
  if (side === 'forge' && !live && (!canAct || ticket.closed)) return null

  const hourOptions = [...new Set([hours, ...GRANT_HOUR_CHOICES.map(([value]) => value)])].sort((a, b) => a - b)

  return (
    <section
      data-testid='ticket-support-access'
      className={`flex flex-col gap-3 rounded-lg border p-4 text-sm ${access?.status === 'active' ? 'border-amber-500' : access?.status === 'pending' ? 'border-sky-500' : ''}`}
    >
      <div>
        <p className='text-textPrimary font-semibold'>
          {access?.status === 'active'
            ? 'Forge Support can look inside this company'
            : access?.status === 'pending'
              ? 'Forge Support asked to look inside this company'
              : 'Forge Support access'}
        </p>
        <p className='text-textSecondary'>
          {access?.status === 'active'
            ? `Read-only until ${when(access.expiresAt)}${access.sessionOpen ? ' · a session is open now' : ''}. Ends when this ticket is closed.`
            : access?.status === 'pending'
              ? `${access.requestedByName} asked for up to ${access.requestedHours} hours of read-only access. ${side === 'customer' && !canAct ? 'A company administrator has to approve it.' : 'Every page they open is logged for the company.'}`
              : 'Ask the company for read-only access to work on this ticket. It ends on its own, when they revoke it, or when the ticket is closed.'}
        </p>
      </div>

      {canAct ? (
        <div className='flex flex-wrap items-center gap-2'>
          {(side === 'forge' && !live) || (side === 'customer' && access?.status === 'pending') ? (
            <select className={field} aria-label='How long' value={hours} onChange={event => setHours(Number(event.target.value))}>
              {hourOptions.map(value => (
                <option key={value} value={value}>
                  {GRANT_HOUR_CHOICES.find(([choice]) => choice === value)?.[1] || `${value} hours`}
                </option>
              ))}
            </select>
          ) : null}

          {side === 'forge' && !live ? (
            <Button
              type='button'
              disabled={pending}
              onClick={() =>
                run(() =>
                  requestSupportAccess({ organizationId: ticket.organizationId, ticketId: ticket.id, hours, reason: `${ticket.number}: ${ticket.subject}`.slice(0, 500), ticketReference: ticket.number })
                )
              }
            >
              Ask for access
            </Button>
          ) : null}

          {side === 'forge' && access?.status === 'active' ? (
            <>
              <form method='post' action={appPath('/api/forge-support/session/start')}>
                <input type='hidden' name='organizationId' value={ticket.organizationId} />
                <Button type='submit'>Open session</Button>
              </form>
              {ticket.requesterUserId ? (
                <form method='post' action={appPath('/api/forge-support/session/start')}>
                  <input type='hidden' name='organizationId' value={ticket.organizationId} />
                  <input type='hidden' name='viewAsUserId' value={ticket.requesterUserId} />
                  <Button type='submit' variant='outline'>
                    View as {ticket.requesterName || 'requester'}
                  </Button>
                </form>
              ) : null}
            </>
          ) : null}

          {side === 'customer' && access?.status === 'pending' ? (
            <>
              <Button type='button' disabled={pending} onClick={() => run(() => approveSupportAccess({ grantId: access.grantId, hours }))}>
                Approve
              </Button>
              <Button type='button' variant='outline' disabled={pending} onClick={() => run(() => declineSupportAccess({ grantId: access.grantId }))}>
                Decline
              </Button>
            </>
          ) : null}

          {side === 'customer' && access?.status === 'active' ? (
            <Button type='button' variant='outline' disabled={pending} onClick={() => run(() => revokeSupportAccess({ grantId: access.grantId }))}>
              Revoke now
            </Button>
          ) : null}
        </div>
      ) : null}

      {message ? <p className={message.tone === 'error' ? 'text-red-700' : 'text-emerald-700'}>{message.text}</p> : null}
    </section>
  )
}

/** The line for a support access step in a ticket's history. */
export const supportAccessEventText = (event: { to_value?: string | null; metadata?: { hours?: number } | null }) => {
  const hours = event.metadata?.hours || 24

  switch (event.to_value) {
    case 'requested':
      return `Forge Support asked for ${hours} hours of read-only access`
    case 'approved':
      return 'Read-only Forge Support access approved'
    case 'declined':
      return 'Forge Support access request declined'
    case 'revoked':
      return 'Forge Support access revoked'
    case 'ended':
      return 'Forge Support access ended because the ticket was closed'
    case 'expired':
      return 'Forge Support access ran out of time'
    case 'session_started':
      return 'Forge Support opened a read-only session'
    case 'session_ended':
      return 'Forge Support ended the session'
    default:
      return 'Forge Support access updated'
  }
}

export default TicketSupportAccessCard
