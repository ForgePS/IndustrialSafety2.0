import type { Metadata } from 'next'

import CreatorTenantPicker from '@/components/creator/CreatorTenantPicker'

export const metadata: Metadata = { title: 'Plans & Subscriptions | Forge Creator 2.0' }

const Page = () => (
  <CreatorTenantPicker
    title='Plans & Subscriptions'
    description="A company's plan is set on the company itself. Choose a company to change its plan; its current subscription shows on the company page."
    tenantPath='edit'
    action='Edit plan and company'
  />
)

export default Page
