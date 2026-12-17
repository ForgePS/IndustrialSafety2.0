// Next Imports
import type { Metadata } from 'next'

// Third-party Imports
import { Card, CardDescription, CardHeader, CardTitle } from '@repo/ui/components/ui/card'

export const metadata: Metadata = { title: 'Navigation Builder' }

const Page = () => {
  return (
    <div className='flex flex-col gap-6'>
      <div>
        <p className='text-primary text-sm font-semibold uppercase tracking-wide'>Forge Creator 2.0</p>
        <h1 className='text-textPrimary mt-1 text-3xl font-bold'>Navigation Builder</h1>
        <p className='text-textSecondary mt-2 max-w-3xl'>Manage sidebar items, dropdown menus, labels, ordering, feature visibility and tenant overrides.</p>
      </div>
      <Card>
        <CardHeader>
          <CardTitle>Not built yet</CardTitle>
          <CardDescription>This Creator area has no screens yet. Nothing here is saved or applied.</CardDescription>
        </CardHeader>
      </Card>
    </div>
  )
}

export default Page
