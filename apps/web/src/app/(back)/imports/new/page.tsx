import type { Metadata } from 'next'
import { redirect } from 'next/navigation'
import { Card, CardContent, CardHeader, CardTitle } from '@repo/ui/components/ui/card'

import { ImportTabs } from '@/components/imports/ImportBits'
import ImportUploadForm from '@/components/imports/ImportUploadForm'
import { importRights, runnableTypes } from '@/lib/forgeImportAccess'
import type { ImportType } from '@/lib/forgeImportRules'
import { listImportProfiles, loadImportSettings } from '@/lib/forgeImportServer'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

export const metadata: Metadata = { title: 'New import' }

/** Port slice 23: start an import: what to import, an optional saved mapping, the CSV file. */
const NewImportPage = async ({ searchParams }: { searchParams: Promise<{ type?: string }> }) => {
  const context = await requireTenantPermission('imports.run')
  const rights = importRights(context.access)
  const types = runnableTypes(rights)

  if (!types.length) redirect('/imports')
  const [profiles, settings] = await Promise.all([listImportProfiles(context.activeOrganization.id), loadImportSettings(context.activeOrganization.id)])
  const { type } = await searchParams

  return (
    <div className='flex flex-col gap-6'>
      <div>
        <h1 className='text-textPrimary text-3xl font-bold'>New import</h1>
        <p className='text-textSecondary mt-2'>Upload a CSV or an Excel workbook (.xlsx). Next you match its columns, check every row, and then run it.</p>
      </div>
      <ImportTabs active='new' canRun canManage={rights.manage} />
      <Card>
        <CardHeader>
          <CardTitle>File</CardTitle>
        </CardHeader>
        <CardContent>
          <ImportUploadForm types={types} profiles={profiles} initialType={type as ImportType} />
        </CardContent>
      </Card>
      <Card>
        <CardContent className='text-textSecondary flex flex-col gap-1 p-4 text-sm'>
          <p>Columns from Forge 1.0 exports are recognised. Rows that match an existing record are skipped or updated, your choice.</p>
          <p>
            Files up to {settings.max_rows.toLocaleString('en-US')} rows. An import that creates or updates {settings.approval_row_threshold.toLocaleString('en-US')} rows or more needs approval by someone
            else. A finished import can be rolled back for {settings.rollback_days} days.
          </p>
        </CardContent>
      </Card>
    </div>
  )
}

export default NewImportPage
