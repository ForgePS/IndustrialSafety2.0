import type { Metadata } from 'next'

import CreatorTenantPicker from '@/components/creator/CreatorTenantPicker'

export const metadata: Metadata = { title: 'Roles & Access | Forge Creator 2.0' }

const Page = () => (
  <CreatorTenantPicker
    title='Roles & Access'
    description="Roles, permissions and individual user overrides are set per company. Choose a company to open its Roles & Permissions."
    tenantPath='access'
    action='Open Roles & Permissions'
  />
)

export default Page
