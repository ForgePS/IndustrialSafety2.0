'use client'

import { useState, useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { TbLogout } from 'react-icons/tb'

import { deleteImpersonationCookies, deletePaymentCookies } from '@repo/auth/action'

import { setActiveOrganization } from '@/app/(back)/actions/tenantContext'
import { useSignOut } from '@/lib/platform/useSignOut'

/** Field slice F1: switching company (people in more than one) and signing out, on the Me tab. */
export const FieldCompanySwitch = ({ organizations, activeId }: { organizations: Array<{ id: string; name: string }>; activeId: string }) => {
  const router = useRouter()
  const [pending, start] = useTransition()
  const [error, setError] = useState('')

  if (organizations.length < 2) return null

  return (
    <label className='flex flex-col gap-1'>
      <span className='text-textSecondary text-sm font-semibold'>Company</span>
      <select
        className='border-divider bg-backgroundPaper text-textPrimary min-h-12 rounded-lg border px-3'
        value={activeId}
        disabled={pending}
        onChange={event => {
          const organizationId = event.target.value

          start(async () => {
            setError('')
            const result = await setActiveOrganization(organizationId)

            if (result && 'error' in result && result.error) setError(result.error)
            else router.refresh()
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

export const FieldSignOut = () => {
  const signOut = useSignOut()

  return (
    <button
      type='button'
      className='border-divider text-textPrimary hover:bg-actionHover flex min-h-12 w-full items-center justify-center gap-2 rounded-lg border font-semibold'
      disabled={signOut.isPending}
      onClick={() =>
        signOut.mutateAsync().then(() => {
          deleteImpersonationCookies()
          deletePaymentCookies()
        })
      }
    >
      <TbLogout className='text-xl' aria-hidden />
      Sign out
    </button>
  )
}
