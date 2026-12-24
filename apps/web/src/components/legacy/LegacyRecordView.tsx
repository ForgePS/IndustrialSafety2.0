import type { ReactNode } from 'react'

import Link from 'next/link'
import { notFound } from 'next/navigation'
import { Card, CardContent, CardHeader, CardTitle } from '@repo/ui/components/ui/card'

import { formatDate } from '@/components/permits/format'
import { appPath } from '@/lib/appPath'
import { listLegacyFiles } from '@/lib/forgeLegacyFiles'
import type { LegacyGrant, LegacyModule } from '@/lib/forgeLegacyRecords'
import { getLegacyRecord, legacyPerson, legacyPlace, legacyRecordsPath } from '@/lib/forgeLegacyRecords'

const fileSize = (bytes: number) => (bytes < 1048576 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1048576).toFixed(1)} MB`)

/** Port slice 44: one 1.0 record with every field that was copied, and its files (port slice 47). */
const LegacyRecordView = async ({ module, organizationId, grant, id, tabs }: { module: LegacyModule; organizationId: string; grant: LegacyGrant; id: string; tabs: ReactNode }) => {
  const record = await getLegacyRecord(organizationId, module, grant, id)

  if (!record) notFound()

  const files = await listLegacyFiles(organizationId, record)

  const fields = [
    { label: 'Category', value: record.category },
    { label: 'Status in 1.0', value: record.status },
    { label: 'Date', value: formatDate(record.record_date) },
    { label: 'Location', value: legacyPlace(record) },
    { label: 'Person', value: legacyPerson(record) },
    { label: 'Added in 1.0', value: formatDate(record.created_at) },
    { label: 'Last changed in 1.0', value: formatDate(record.updated_at) }
  ]

  return (
    <div className='flex flex-col gap-6'>
      <div>
        <Link href={legacyRecordsPath(module)} className='text-primary text-sm hover:underline'>
          Records from 1.0
        </Link>
        <h1 className='text-textPrimary mt-1 text-3xl font-bold break-words'>{record.title}</h1>
        <p className='text-textSecondary mt-2'>Copied from Forge 1.0. It can&apos;t be changed.</p>
      </div>
      {tabs}
      {[
        { title: 'Record', rows: fields.filter(field => field.value) },
        { title: 'Details', rows: record.details }
      ].map(section =>
        section.rows.length ? (
          <Card key={section.title} data-legacy-section={section.title}>
            <CardHeader>
              <CardTitle className='text-lg'>{section.title}</CardTitle>
            </CardHeader>
            <CardContent>
              <dl className='grid gap-4 text-sm sm:grid-cols-2'>
                {section.rows.map((row, index) => (
                  <div key={index} className='min-w-0'>
                    <dt className='text-textSecondary break-words'>{row.label}</dt>
                    <dd className='font-medium break-words whitespace-pre-wrap'>{row.value}</dd>
                  </div>
                ))}
              </dl>
            </CardContent>
          </Card>
        ) : null
      )}
      {files.length ? (
        <Card data-legacy-section='Files'>
          <CardHeader>
            <CardTitle className='text-lg'>Files</CardTitle>
          </CardHeader>
          <CardContent>
            <ul className='flex flex-col divide-y text-sm'>
              {files.map(file => (
                <li key={file.id} className='flex min-w-0 flex-col gap-1 py-3' data-legacy-file={file.file_name}>
                  <a href={appPath('/api/legacy-records/files/' + file.id)} className='text-primary font-medium break-words hover:underline'>
                    {file.file_name}
                  </a>
                  <span className='text-textSecondary break-words'>{[file.description, fileSize(file.size_bytes)].filter(Boolean).join(' · ')}</span>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      ) : null}
    </div>
  )
}

export default LegacyRecordView
