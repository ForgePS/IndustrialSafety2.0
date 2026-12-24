import Link from 'next/link'
import { Card, CardContent, CardHeader, CardTitle } from '@repo/ui/components/ui/card'

import type { EffectivePermission } from '@/lib/forgeEffectiveAccess'
import { legacyGrant } from '@/lib/forgeLegacyAccess'
import { LEGACY_MODULES, legacyRecordsForPerson, legacyRecordsPath } from '@/lib/forgeLegacyRecords'

/** Port slices 44 and 45: 1.0's safety records about this person, from the modules the viewer may see. */
const PersonnelLegacyRecordsCard = async ({ organizationId, userId, access, personnelId }: { organizationId: string; userId: string; access: { effective: EffectivePermission[] }; personnelId: string }) => {
  const records = await legacyRecordsForPerson(organizationId, personnelId, module => legacyGrant(module, organizationId, userId, access))

  if (!records.length) return null

  return (
    <Card data-testid='personnel-legacy-records'>
      <CardHeader>
        <CardTitle>Safety records from 1.0</CardTitle>
      </CardHeader>
      <CardContent>
        <ul className='flex max-h-96 flex-col gap-2 overflow-y-auto text-sm'>
          {records.map(record => (
            <li key={record.id} className='break-words'>
              <Link href={legacyRecordsPath(record.module, record.id)} className='text-primary font-medium hover:underline'>
                {record.title}
              </Link>
              <span className='text-textSecondary'> · {[LEGACY_MODULES[record.module].name, record.status].filter(Boolean).join(' · ')}</span>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  )
}

export default PersonnelLegacyRecordsCard
