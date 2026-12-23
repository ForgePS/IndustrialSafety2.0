'use client'

import { useEffect, useState, useTransition } from 'react'

import Link from 'next/link'
import { unstable_rethrow, useRouter } from 'next/navigation'
import { TbLogout } from 'react-icons/tb'

import { deleteImpersonationCookies, deletePaymentCookies } from '@repo/auth/action'
import { cn } from '@repo/ui/lib/utils'

import { setActiveOrganization } from '@/app/(back)/actions/tenantContext'
import { useUnsent } from '@/components/field/offline/hooks'
import { flush } from '@/lib/fieldOffline/client'
import { FIELD_UNSENT_PATH } from '@/lib/fieldOffline/rules'
import { useSignOut } from '@/lib/platform/useSignOut'

/** Field slice F1: switching company (people in more than one) and signing out, on the Me tab. */
export const FieldCompanySwitch = ({ organizations, activeId }: { organizations: Array<{ id: string; name: string }>; activeId: string }) => {
  const router = useRouter()
  const [pending, start] = useTransition()
  const [error, setError] = useState('')
  const [ready, setReady] = useState(false)

  // Until the page is interactive a pick would be lost, and the box would name a company that isn't the open one.
  useEffect(() => setReady(true), [])

  if (organizations.length < 2) return null

  return (
    <label className='flex flex-col gap-1'>
      <span className='text-textSecondary text-sm font-semibold'>Company</span>
      <select
        className={cn('border-divider bg-backgroundPaper text-textPrimary min-h-12 rounded-lg border px-3', { 'opacity-100': !ready })}
        value={activeId}
        disabled={!ready || pending}
        onChange={event => {
          const organizationId = event.target.value

          start(async () => {
            setError('')

            try {
              const result = await setActiveOrganization(organizationId)

              if (result && 'error' in result && result.error) setError(result.error)
              else router.refresh()
            } catch (failure) {
              // A redirect is thrown too, and has to go on.
              unstable_rethrow(failure)
              setError('The company didn’t change. Check your connection and try again.')
            }
          })
        }}
      >
        {organizations.map(organization => (
          <option key={organization.id} value={organization.id}>
            {organization.name}
          </option>
        ))}
      </select>
      {error ? (
        <span role='alert' className='text-sm text-red-600'>
          {error}
        </span>
      ) : null}
    </label>
  )
}

/** With unsent work on the phone (F7a), signing out says so first: it stays here, but isn't sent until they're back. */
export const FieldSignOut = ({ userId }: { userId: string }) => {
  const signOut = useSignOut()
  const unsent = useUnsent(userId) || []
  const [warn, setWarn] = useState(false)
  const [sending, setSending] = useState(false)

  const leave = () =>
    signOut.mutateAsync().then(() => {
      deleteImpersonationCookies()
      deletePaymentCookies()
    })

  const sendFirst = async () => {
    setSending(true)

    try {
      for (const scope of new Set(unsent.map(item => item.scope))) await flush(scope)
    } finally {
      setSending(false)
    }
  }

  if (warn && unsent.length) {
    return (
      <div role='alertdialog' aria-labelledby='field-sign-out-title' className='flex flex-col gap-3 rounded-lg border-2 border-amber-500 bg-amber-50 p-4 text-amber-950' data-testid='field-sign-out-warning'>
        <p id='field-sign-out-title' className='font-bold'>
          {unsent.length} {unsent.length === 1 ? 'item has' : 'items have'} not been sent
        </p>
        <p className='text-sm'>
          If you sign out now, {unsent.length === 1 ? 'it stays' : 'they stay'} on this phone and nobody else can see {unsent.length === 1 ? 'it' : 'them'}. {unsent.length === 1 ? 'It is' : 'They are'} sent only when you sign in again on this phone.
        </p>
        <button type='button' className='bg-primary min-h-12 rounded-lg px-4 font-bold text-white disabled:opacity-60' disabled={sending || signOut.isPending} onClick={() => void sendFirst()}>
          {sending ? 'Sending…' : 'Send now'}
        </button>
        <Link href={FIELD_UNSENT_PATH} className='flex min-h-11 items-center justify-center font-semibold underline'>
          See what is waiting
        </Link>
        <button type='button' className='min-h-12 rounded-lg border border-amber-700 px-4 font-semibold disabled:opacity-60' disabled={sending || signOut.isPending} onClick={() => void leave()} data-testid='field-sign-out-anyway'>
          Sign out and keep {unsent.length === 1 ? 'it' : 'them'} here
        </button>
      </div>
    )
  }

  return (
    <button
      type='button'
      className='border-divider text-textPrimary hover:bg-actionHover flex min-h-12 w-full items-center justify-center gap-2 rounded-lg border font-semibold'
      disabled={signOut.isPending}
      onClick={() => (unsent.length ? setWarn(true) : void leave())}
      data-testid='field-sign-out'
    >
      <TbLogout className='text-xl' aria-hidden />
      Sign out
    </button>
  )
}
