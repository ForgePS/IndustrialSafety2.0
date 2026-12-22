'use client'

import { useState, useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { toast } from '@repo/ui/utils/toast'

import { appPath } from '@/lib/appPath'
import { GRANT_HOUR_CHOICES, timeLeft } from '@/lib/forgeSupportAccessRules'
import { requestSupportAccess, revokeSupportAccessAsForge } from './actions'

const field = 'bg-background rounded-md border px-3 py-2 text-sm'

type Overview = {
  open: {
    id: string
    organizationId: string
    organizationName: string
    reason: string
    approvedByName: string | null
    expiresAt: string | null
    session: { id: string; expiresAt: string } | null
    members: { userId: string; name: string }[]
  }[]
  pending: { id: string; organizationName: string; reason: string; requestedHours: number }[]
  organizations: { id: string; name: string }[]
}

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : '')

const SupportStaffConsole = ({
  overview,
  error,
  cookieSet,
  canRevoke
}: {
  overview: Overview
  error: string | null
  cookieSet: boolean
  canRevoke: boolean
}) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [form, setForm] = useState({ organizationId: '', reason: '', hours: 24, ticketReference: '' })

  const run = (action: () => Promise<{ error?: string; message?: string }>, after?: () => void) =>
    startTransition(async () => {
      const result: { error?: string; message?: string } = await action().catch(() => ({ error: 'That did not work. Please try again.' }))

      if (result.error) return void toast('error', result.error)
      toast('success', result.message || 'Done.')
      after?.()
      router.refresh()
    })

  return (
    <div className='flex flex-col gap-6'>
      {error ? (
        <p role='alert' className='rounded-lg border border-red-400 bg-red-50 px-4 py-3 text-sm text-red-800 dark:bg-red-950 dark:text-red-100'>
          {error}
        </p>
      ) : null}

      {cookieSet ? (
        <form method='post' action={appPath('/api/forge-support/session/end')} className='flex flex-wrap items-center gap-3 rounded-lg border p-4 text-sm'>
          <span className='text-textSecondary'>This browser is still marked as being in a support session, which keeps saving turned off.</span>
          <Button type='submit' variant='outline' size='sm'>
            End it
          </Button>
        </form>
      ) : null}

      <section className='bg-card flex flex-col gap-3 rounded-lg border p-5'>
        <h2 className='text-textPrimary text-lg font-semibold'>Companies you can open</h2>
        {overview.open.length ? (
          <ul className='flex flex-col gap-3'>
            {overview.open.map(grant => (
              <li key={grant.id} className='flex flex-wrap items-center justify-between gap-3 rounded-md border p-4'>
                <div className='text-sm'>
                  <p className='text-textPrimary font-semibold'>{grant.organizationName}</p>
                  <p className='text-textSecondary'>
                    Read-only · approved by {grant.approvedByName || 'an administrator'} · until {when(grant.expiresAt)}
                    {grant.session ? ` · your session ends in ${timeLeft(grant.session.expiresAt)}` : ''}
                  </p>
                  <p className='text-textSecondary'>{grant.reason}</p>
                </div>
                <div className='flex flex-wrap items-center gap-2'>
                  <form method='post' action={appPath('/api/forge-support/session/start')} className='flex flex-wrap items-center gap-2'>
                    <input type='hidden' name='organizationId' value={grant.organizationId} />
                    <select name='viewAsUserId' defaultValue='' className={field} aria-label={`View ${grant.organizationName} as`}>
                      <option value=''>Whole company</option>
                      {grant.members.map(member => (
                        <option key={member.userId} value={member.userId}>
                          View as {member.name}
                        </option>
                      ))}
                    </select>
                    <Button type='submit'>{grant.session ? 'Re-enter' : 'Open session'}</Button>
                  </form>
                  {canRevoke ? (
                    <Button
                      type='button'
                      variant='outline'
                      disabled={pending}
                      onClick={() => run(() => revokeSupportAccessAsForge({ organizationId: grant.organizationId, grantId: grant.id }))}
                    >
                      Revoke
                    </Button>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <p className='text-textSecondary text-sm'>No company has approved access right now.</p>
        )}
      </section>

      {overview.pending.length ? (
        <section className='bg-card flex flex-col gap-3 rounded-lg border p-5'>
          <h2 className='text-textPrimary text-lg font-semibold'>Waiting for approval</h2>
          <ul className='flex flex-col gap-2 text-sm'>
            {overview.pending.map(grant => (
              <li key={grant.id} className='rounded-md border p-3'>
                <span className='text-textPrimary font-semibold'>{grant.organizationName}</span>
                <span className='text-textSecondary'>
                  {' '}
                  · {grant.requestedHours} hours · {grant.reason}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section className='bg-card flex flex-col gap-3 rounded-lg border p-5'>
        <h2 className='text-textPrimary text-lg font-semibold'>Ask a company for access</h2>
        <div className='grid gap-3 md:grid-cols-3'>
          <label className='flex flex-col gap-1 text-sm'>
            Company
            <select className={field} value={form.organizationId} onChange={event => setForm({ ...form, organizationId: event.target.value })}>
              <option value=''>Choose…</option>
              {overview.organizations.map(org => (
                <option key={org.id} value={org.id}>
                  {org.name}
                </option>
              ))}
            </select>
          </label>
          <label className='flex flex-col gap-1 text-sm'>
            Hours needed
            <select className={field} value={form.hours} onChange={event => setForm({ ...form, hours: Number(event.target.value) })}>
              {GRANT_HOUR_CHOICES.map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label className='flex flex-col gap-1 text-sm'>
            Help request number (optional)
            <input className={field} value={form.ticketReference} maxLength={64} onChange={event => setForm({ ...form, ticketReference: event.target.value })} placeholder='SUP-2026-000123' />
          </label>
          <label className='flex flex-col gap-1 text-sm md:col-span-3'>
            Why you need access
            <input className={field} value={form.reason} maxLength={500} onChange={event => setForm({ ...form, reason: event.target.value })} placeholder='Checking why inspections will not save (SUP-2026-000123)' />
          </label>
        </div>
        <div>
          <Button
            type='button'
            disabled={pending || !form.organizationId || !form.reason.trim()}
            onClick={() => run(() => requestSupportAccess(form), () => setForm({ organizationId: '', reason: '', hours: 24, ticketReference: '' }))}
          >
            Send request
          </Button>
        </div>
      </section>
    </div>
  )
}

export default SupportStaffConsole
