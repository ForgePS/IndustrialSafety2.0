// Next Imports
import Link from 'next/link'
import type { Metadata } from 'next'

// Third-party Imports
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@repo/ui/components/ui/card'

export const metadata: Metadata = { title: 'Billing & Usage' }

const Page = () => {
  return (
    <div className='flex flex-col gap-6'>
      <div>
        <p className='text-primary text-sm font-semibold uppercase tracking-wide'>Forge Creator 2.0</p>
        <h1 className='text-textPrimary mt-1 text-3xl font-bold'>Billing & Usage</h1>
        <p className='text-textSecondary mt-2 max-w-3xl'>Manage usage allowances, overages, billing controls and SaaS metering.</p>
      </div>
      <Card>
        <CardHeader>
          <CardTitle>Not built yet</CardTitle>
          <CardDescription>This Creator area has no screens yet. Nothing here is saved or applied.</CardDescription>
        </CardHeader>
        <CardContent>
          <p className='text-textSecondary text-sm'>A company&apos;s plan is set under <Link className='text-primary' href='/admin/creator/subscriptions'>Plans & Subscriptions</Link>.</p>
        </CardContent>
      </Card>
    </div>
  )
}

export default Page
