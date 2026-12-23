'use client'

import { useEffect, useState, useTransition } from 'react'

import { unstable_rethrow, useRouter } from 'next/navigation'
import { TbBuilding } from 'react-icons/tb'
import { cn } from '@repo/ui/lib/utils'
import { toast } from '@repo/ui/utils/toast'

import { setActiveOrganization } from '@/app/(back)/actions/tenantContext'

type Organization = {
  id: string
  name: string
  slug: string
  membershipRole: string
}

const TenantSwitcher = ({
  organizations,
  activeOrganizationId
}: {
  organizations: Organization[]
  activeOrganizationId?: string | null
}) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [ready, setReady] = useState(false)

  // Until the page is interactive a pick would be lost, and the box would name a company that isn't the open one.
  useEffect(() => setReady(true), [])

  if (!organizations.length) return null

  if (organizations.length === 1) {
    return (
      <div className='border-input text-textSecondary flex items-center gap-2 text-sm max-lg:order-last min-w-0 max-lg:grow max-lg:basis-[calc(100%-9rem)] md:max-lg:basis-[calc(100%-19rem)] lg:rounded-md lg:border lg:px-3 lg:py-2'>
        <TbBuilding className='shrink-0' />
        <span className='truncate lg:max-w-52'>{organizations[0].name}</span>
      </div>
    )
  }

  return (
    <div className='flex items-center gap-2 max-lg:order-last min-w-0 max-lg:grow max-lg:basis-[calc(100%-9rem)] md:max-lg:basis-[calc(100%-19rem)]'>
      <TbBuilding className='text-textSecondary shrink-0 max-lg:hidden' />
      <select
        value={activeOrganizationId || organizations[0].id}
        disabled={!ready || pending}
        onChange={event => {
          const organizationId = event.target.value

          startTransition(async () => {
            try {
              const result = await setActiveOrganization(organizationId)

              // No result: the answer was a page, such as sign-in, and refreshing goes there.
              if (result && 'error' in result) toast('error', result.error || 'Unable to change company.')
              else router.refresh()
            } catch (error) {
              // A redirect is thrown too, and has to go on.
              unstable_rethrow(error)
              toast('error', 'The company didn’t change. Check your connection and try again.')
            }
          })
        }}
        className={cn('border-input bg-card text-textSecondary h-[38px] rounded-md border px-3 max-lg:h-10 min-w-0 truncate max-lg:w-full max-lg:px-2 max-lg:text-base lg:max-w-64', { 'opacity-100': !ready })}
        aria-label='Active company'
      >
        {organizations.map(organization => (
          <option key={organization.id} value={organization.id}>
            {organization.name}
          </option>
        ))}
      </select>
    </div>
  )
}

export default TenantSwitcher
