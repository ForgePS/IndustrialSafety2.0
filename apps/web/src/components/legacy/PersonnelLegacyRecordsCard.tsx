import Link from 'next/link'
import { Card, CardContent, CardHeader, CardTitle } from '@repo/ui/components/ui/card'

import { craneRights } from '@/lib/forgeCraneAccess'
import type { EffectivePermission } from '@/lib/forgeEffectiveAccess'
import { forkliftRights } from '@/lib/forgeForkliftAccess'
import type { LegacyModule } from '@/lib/forgeLegacyRecords'
import { LEGACY_MODULE_NAMES, legacyRecordsForPerson } from '@/lib/forgeLegacyRecords'
import { machineRights } from '@/lib/forgeMachineAccess'

const RIGHTS = { forklifts: forkliftRights, cranes: craneRights, machines: machineRights }

/** Port slice 44: 1.0's forklift, crane and machine records about this person (1.0 listed them as qualifications). */
const PersonnelLegacyRecordsCard = async ({ organizationId, userId, access, personnelId }: { organizationId: string; userId: string; access: { effective: EffectivePermission[] }; personnelId: string }) => {
  const records = (
    await Promise.all(
      (Object.keys(RIGHTS) as LegacyModule[]).map(async module => {
        const { view } = await RIGHTS[module](organizationId, userId, access)

        return legacyRecordsForPerson(organizationId, module, view, personnelId)
      })
    )
  ).flat()

  if (!records.length) return null

  return (
    <Card data-testid='personnel-legacy-records'>
      <CardHeader>
        <CardTitle>Equipment records from 1.0</CardTitle>
      </CardHeader>
      <CardContent>
        <ul className='flex flex-col gap-2 text-sm'>
          {records.map(record => (
            <li key={record.id} className='break-words'>
              <Link href={`/${record.module}/records/${record.id}`} className='text-primary font-medium hover:underline'>
                {record.title}
              </Link>
              <span className='text-textSecondary'> · {[LEGACY_MODULE_NAMES[record.module], record.status].filter(Boolean).join(' · ')}</span>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  )
}

export default PersonnelLegacyRecordsCard
