'use client'

import { TbBuilding } from 'react-icons/tb'
import { cn } from '@repo/ui/lib/utils'
import { toast } from '@repo/ui/utils/toast'

import { useCompanySwitch } from '@/components/layout/useCompanySwitch'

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
  const activeId = activeOrganizationId || organizations[0]?.id || ''

  const { ready, pending, change, dialog } = useCompanySwitch({
    organizations,
    activeId,
    say: message => message && toast('error', message),
    holdPage: true
  })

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
        data-company-box
        value={activeId}
        disabled={!ready || pending}
        onChange={event => change(event.target.value)}
        className={cn('border-input bg-card text-textSecondary h-[38px] rounded-md border px-3 max-lg:h-10 min-w-0 truncate max-lg:w-full max-lg:px-2 max-lg:text-base lg:max-w-64', { 'opacity-100': !ready })}
        aria-label='Active company'
      >
        {organizations.map(organization => (
          <option key={organization.id} value={organization.id}>
            {organization.name}
          </option>
        ))}
      </select>
      {dialog}
    </div>
  )
}

export default TenantSwitcher
