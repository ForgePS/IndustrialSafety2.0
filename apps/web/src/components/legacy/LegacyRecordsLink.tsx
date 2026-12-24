import Link from 'next/link'

import type { LegacyGrant, LegacyModule } from '@/lib/forgeLegacyRecords'
import { countLegacyRecords, legacyRecordsPath } from '@/lib/forgeLegacyRecords'

/** Port slice 44: the way to a module's 1.0 records, on its overview. Nothing for a company that has none. */
const LegacyRecordsLink = async ({ module, organizationId, grant }: { module: LegacyModule; organizationId: string; grant: LegacyGrant }) => {
  const count = await countLegacyRecords(organizationId, module, grant)

  if (!count) return null

  return (
    <p className='text-textSecondary text-sm' data-legacy-records-link>
      {count.toLocaleString('en-US')} {count === 1 ? 'record was' : 'records were'} copied from Forge 1.0.{' '}
      <Link href={legacyRecordsPath(module)} className='text-primary hover:underline'>
        Records from 1.0
      </Link>
    </p>
  )
}

export default LegacyRecordsLink
