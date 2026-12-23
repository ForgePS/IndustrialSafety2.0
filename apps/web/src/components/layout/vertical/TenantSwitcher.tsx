'use client'

import { useEffect, useState, useTransition } from 'react'

import { useRouter } from 'next/navigation'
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
      <div className='border-input text-textSecondary flex items-center gap-2 text-sm max-md:order-last max-md:min-w-0 max-md:grow max-md:basis-[calc(100%-9rem)] md:rounded-md md:border md:px-3 md:py-2'>
        <TbBuilding className='max-md:shrink-0' />
        <span className='truncate md:max-w-52'>{organizations[0].name}</span>
      </div>
    )
  }

  return (
    <div className='flex items-center gap-2 max-md:order-last max-md:min-w-0 max-md:grow max-md:basis-[calc(100%-9rem)]'>
      <TbBuilding className='text-textSecondary max-md:hidden' />
      <select
        value={activeOrganizationId || organizations[0].id}
        disabled={!ready || pending}
        onChange={event => {
          const organizationId = event.target.value

          startTransition(async () => {
            const result = await setActiveOrganization(organizationId)

            if ('error' in result) {
              toast('error', result.error || 'Unable to change company.')

              return
            }

            router.refresh()
          })
        }}
        className={cn('border-input bg-card text-textSecondary h-[38px] rounded-md border px-3 max-md:h-10 max-md:w-full max-md:min-w-0 max-md:truncate max-md:px-2 max-md:text-base md:max-w-64', { 'opacity-100': !ready })}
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
