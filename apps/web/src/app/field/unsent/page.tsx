import type { Metadata } from 'next'

import UnsentList from '@/components/field/offline/UnsentList'
import { FieldScreenHeader } from '@/components/field/ops/FieldBits'
import { fieldPage } from '@/lib/forgeField'

export const metadata: Metadata = { title: 'Unsent work' }

/** Field slice F7a: work still on this phone, and what is saved to read offline. All of it is read in the browser. */
const FieldUnsent = async () => {
  const { organizationId, userId } = await fieldPage()

  return (
    <div className='flex flex-col gap-4'>
      <FieldScreenHeader title='Unsent work' description='Work you did on this phone that has not reached the server.' back={{ href: '/field/me', label: 'Me' }} />
      <UnsentList person={{ organizationId, userId }} />
    </div>
  )
}

export default FieldUnsent
