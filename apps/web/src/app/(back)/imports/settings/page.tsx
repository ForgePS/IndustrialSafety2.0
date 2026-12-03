import type { Metadata } from 'next'
import { redirect } from 'next/navigation'
import { Card, CardContent, CardHeader, CardTitle } from '@repo/ui/components/ui/card'

import { ImportTabs } from '@/components/imports/ImportBits'
import ImportSettingsForm from '@/components/imports/ImportSettingsForm'
import { importRights, runnableTypes } from '@/lib/forgeImportAccess'
import { IMPORT_TYPE_LABELS } from '@/lib/forgeImportRules'
import { listImportProfiles, loadImportSettings } from '@/lib/forgeImportServer'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

import RemoveMappingButton from './RemoveMappingButton'

export const metadata: Metadata = { title: 'Import Center settings' }

/** Port slice 23: approval threshold, rollback window, largest file, and saved mappings (imports.manage). */
const ImportSettingsPage = async () => {
  const context = await requireTenantPermission('imports.view')
  const rights = importRights(context.access)

  if (!rights.manage) redirect('/imports')
  const [settings, profiles] = await Promise.all([loadImportSettings(context.activeOrganization.id), listImportProfiles(context.activeOrganization.id)])

  return (
    <div className='flex flex-col gap-6'>
      <div>
        <h1 className='text-textPrimary text-3xl font-bold'>Import Center settings</h1>
        <p className='text-textSecondary mt-2'>For the whole company.</p>
      </div>
      <ImportTabs active='settings' canRun={runnableTypes(rights).length > 0} canManage />
      <Card>
        <CardHeader>
          <CardTitle>Approval and rollback</CardTitle>
        </CardHeader>
        <CardContent>
          <ImportSettingsForm initial={settings} />
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Saved mappings</CardTitle>
        </CardHeader>
        <CardContent>
          {profiles.length ? (
            <ul className='flex flex-col gap-2 text-sm' data-import-profiles>
              {profiles.map(profile => (
                <li key={profile.id} className='flex items-center justify-between gap-3 border-b pb-2 last:border-0' data-import-profile={profile.name}>
                  <span>
                    <span className='font-medium'>{profile.name}</span> <span className='text-textSecondary'>· {IMPORT_TYPE_LABELS[profile.import_type]}</span>
                  </span>
                  <RemoveMappingButton profileId={profile.id} />
                </li>
              ))}
            </ul>
          ) : (
            <p className='text-textSecondary text-sm'>None yet. Save one from an import&apos;s column mapping.</p>
          )}
        </CardContent>
      </Card>
    </div>
  )
}

export default ImportSettingsPage
