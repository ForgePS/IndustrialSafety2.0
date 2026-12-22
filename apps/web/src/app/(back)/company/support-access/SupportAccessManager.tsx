'use client'

import { useState, useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@repo/ui/components/ui/table'
import { toast } from '@repo/ui/utils/toast'

import { GRANT_HOUR_CHOICES, timeLeft } from '@/lib/forgeSupportAccessRules'
import { approveSupportAccess, declineSupportAccess, openSupportAccess, revokeSupportAccess } from './actions'

const field = 'bg-background rounded-md border px-3 py-2 text-sm'
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : '')

type Grant = {
  id: string
  status: string
  reason: string
  ticketReference: string | null
  requestedByName: string
  requestedHours: number
  approvedByName: string | null
  expiresAt: string | null
  createdAt: string
}

type Overview = {
  grants: Grant[]
  sessions: { id: string; staffName: string; viewAsName: string | null; startedAt: string; expiresAt: string }[]
  audit: { id: string; createdAt: string; actorName: string; summary: string; viewAsName: string | null }[]
}

const SupportAccessManager = ({ overview, canManage }: { overview: Overview; canManage: boolean }) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [hours, setHours] = useState<Record<string, number>>({})
  const [open, setOpen] = useState({ hours: 24, reason: '' })

  const run = (action: () => Promise<{ error?: string; message?: string }>) =>
    startTransition(async () => {
      const result: { error?: string; message?: string } = await action().catch(() => ({ error: 'That did not work. Please try again.' }))

      if (result.error) return void toast('error', result.error)
      toast('success', result.message || 'Done.')
      router.refresh()
    })

  const active = overview.grants.filter(grant => grant.status === 'active')
  const waiting = overview.grants.filter(grant => grant.status === 'pending')

  return (
    <div className='flex flex-col gap-6'>
      <section className='bg-card flex flex-col gap-3 rounded-lg border p-5' data-testid='support-access-current'>
        <h2 className='text-textPrimary text-lg font-semibold'>Current access</h2>
        {active.length ? (
          active.map(grant => (
            <div key={grant.id} className='flex flex-wrap items-center justify-between gap-3 rounded-md border p-4 text-sm'>
              <div>
                <p className='text-textPrimary font-semibold'>
                  Read-only until {when(grant.expiresAt)} ({timeLeft(grant.expiresAt)} left)
                </p>
                <p className='text-textSecondary'>
                  Approved by {grant.approvedByName || 'an administrator'} · {grant.reason}
                </p>
              </div>
              {canManage ? (
                <Button type='button' variant='outline' disabled={pending} onClick={() => run(() => revokeSupportAccess({ grantId: grant.id }))}>
                  Revoke now
                </Button>
              ) : null}
            </div>
          ))
        ) : (
          <p className='text-textSecondary text-sm'>Forge Support has no access to your company.</p>
        )}
        {overview.sessions.map(session => (
          <p key={session.id} className='rounded-md border border-amber-500 p-3 text-sm'>
            <span className='font-semibold'>{session.staffName}</span> is in a session now · started {when(session.startedAt)} · ends{' '}
            {when(session.expiresAt)}
            {session.viewAsName ? ` · viewing as ${session.viewAsName}` : ''}
          </p>
        ))}
      </section>

      {waiting.length ? (
        <section className='bg-card flex flex-col gap-3 rounded-lg border p-5'>
          <h2 className='text-textPrimary text-lg font-semibold'>Requests waiting for you</h2>
          {waiting.map(grant => (
            <div key={grant.id} className='flex flex-wrap items-center justify-between gap-3 rounded-md border p-4 text-sm'>
              <div>
                <p className='text-textPrimary font-semibold'>{grant.requestedByName} (Forge Support) asks for read-only access</p>
                <p className='text-textSecondary'>
                  {grant.reason}
                  {grant.ticketReference ? ` · ${grant.ticketReference}` : ''} · asked {when(grant.createdAt)}
                </p>
              </div>
              {canManage ? (
                <div className='flex flex-wrap items-center gap-2'>
                  <select
                    className={field}
                    aria-label='How long'
                    value={hours[grant.id] || grant.requestedHours}
                    onChange={event => setHours({ ...hours, [grant.id]: Number(event.target.value) })}
                  >
                    {[...new Set([grant.requestedHours, ...GRANT_HOUR_CHOICES.map(([value]) => value)])]
                      .sort((a, b) => a - b)
                      .map(value => (
                        <option key={value} value={value}>
                          {GRANT_HOUR_CHOICES.find(([choice]) => choice === value)?.[1] || `${value} hours`}
                        </option>
                      ))}
                  </select>
                  <Button
                    type='button'
                    disabled={pending}
                    onClick={() => run(() => approveSupportAccess({ grantId: grant.id, hours: hours[grant.id] || grant.requestedHours }))}
                  >
                    Approve
                  </Button>
                  <Button type='button' variant='outline' disabled={pending} onClick={() => run(() => declineSupportAccess({ grantId: grant.id }))}>
                    Decline
                  </Button>
                </div>
              ) : (
                <span className='text-textSecondary'>Waiting for an administrator</span>
              )}
            </div>
          ))}
        </section>
      ) : null}

      {canManage && !active.length ? (
        <section className='bg-card flex flex-col gap-3 rounded-lg border p-5'>
          <h2 className='text-textPrimary text-lg font-semibold'>Let Forge Support in now</h2>
          <div className='flex flex-wrap items-end gap-3'>
            <label className='flex flex-col gap-1 text-sm'>
              For how long
              <select className={field} value={open.hours} onChange={event => setOpen({ ...open, hours: Number(event.target.value) })}>
                {GRANT_HOUR_CHOICES.map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <label className='flex min-w-64 flex-1 flex-col gap-1 text-sm'>
              Reason (optional)
              <input className={field} maxLength={500} value={open.reason} onChange={event => setOpen({ ...open, reason: event.target.value })} placeholder='Help request SUP-2026-000123' />
            </label>
            <Button type='button' disabled={pending} onClick={() => run(() => openSupportAccess(open))}>
              Allow read-only access
            </Button>
          </div>
        </section>
      ) : null}

      <section className='bg-card flex flex-col gap-3 rounded-lg border p-5' data-testid='support-access-log'>
        <h2 className='text-textPrimary text-lg font-semibold'>What Forge Support did</h2>
        {overview.audit.length ? (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>When</TableHead>
                <TableHead>Who</TableHead>
                <TableHead>What</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {overview.audit.map(event => (
                <TableRow key={event.id}>
                  <TableCell className='whitespace-nowrap'>{when(event.createdAt)}</TableCell>
                  <TableCell>{event.actorName}</TableCell>
                  <TableCell>
                    {event.summary}
                    {event.viewAsName ? ` (as ${event.viewAsName})` : ''}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        ) : (
          <p className='text-textSecondary text-sm'>Nothing yet.</p>
        )}
      </section>
    </div>
  )
}

export default SupportAccessManager
