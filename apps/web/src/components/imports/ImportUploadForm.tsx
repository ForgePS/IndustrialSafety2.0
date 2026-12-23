'use client'

import { useState } from 'react'

import { useRouter } from 'next/navigation'
import { TbDownload } from 'react-icons/tb'
import { Button } from '@repo/ui/components/ui/button'
import { toast } from '@repo/ui/utils/toast'

import type { ImportType } from '@/lib/forgeImportRules'
import { IMPORT_TYPE_LABELS } from '@/lib/forgeImportRules'
import { appPath } from '@/lib/appPath'

const field = 'bg-background w-full rounded-md border px-3 py-2 text-sm'

type Profile = { id: string; import_type: string; name: string }

/** Port slice 23: choose what to import, a saved mapping (optional) and the file (slice 23c: CSV or Excel .xlsx; slice 23e: a workbook's sheets are listed to pick from). */
const ImportUploadForm = ({ types, profiles, initialType }: { types: ImportType[]; profiles: Profile[]; initialType?: ImportType }) => {
  const router = useRouter()
  const [type, setType] = useState<ImportType>(initialType && types.includes(initialType) ? initialType : types[0])
  const [profileId, setProfileId] = useState('')
  const [file, setFile] = useState<File | null>(null)
  const [sheet, setSheet] = useState('')
  const [sheets, setSheets] = useState<{ name: string; hidden: boolean }[] | null>(null)
  const [sheetsNote, setSheetsNote] = useState('')
  const workbook = Boolean(file && /\.xlsx$/i.test(file.name))
  const [pending, setPending] = useState(false)
  const choices = profiles.filter(profile => profile.import_type === type)

  return (
    <form
      className='flex flex-col gap-4'
      data-import-upload
      onSubmit={async event => {
        event.preventDefault()
        if (!file) return void toast('error', 'Choose the CSV or Excel file.')
        setPending(true)
        const body = new FormData()

        body.set('type', type)
        body.set('file', file)
        if (profileId) body.set('profileId', profileId)
        if (workbook && sheet.trim()) body.set('sheet', sheet.trim())

        try {
          const response = await fetch(appPath('/imports/upload'), { method: 'POST', body })
          const result = await response.json().catch(() => ({}))

          if (!response.ok || !result.id) {
            toast('error', result.error || 'The file could not be uploaded.')
            setPending(false)

            return
          }

          if (result.quarantined) toast('error', 'The file failed its malware scan and was quarantined.')
          router.push('/imports/' + result.id)
        } catch {
          toast('error', 'The file could not be uploaded.')
          setPending(false)
        }
      }}
    >
      <fieldset disabled={pending} className='grid gap-4 md:grid-cols-2'>
        <label className='flex flex-col gap-1 text-sm font-medium'>
          What to import
          <select
            name='type'
            className={field}
            value={type}
            onChange={event => {
              setType(event.target.value as ImportType)
              setProfileId('')
            }}
          >
            {types.map(item => (
              <option key={item} value={item}>
                {IMPORT_TYPE_LABELS[item]}
              </option>
            ))}
          </select>
        </label>
        <label className='flex flex-col gap-1 text-sm font-medium'>
          Saved mapping (optional)
          <select name='profileId' className={field} value={profileId} onChange={event => setProfileId(event.target.value)} disabled={!choices.length}>
            <option value=''>{choices.length ? 'Match columns automatically' : 'None saved for this type'}</option>
            {choices.map(profile => (
              <option key={profile.id} value={profile.id}>
                {profile.name}
              </option>
            ))}
          </select>
        </label>
        <label className='flex flex-col gap-1 text-sm font-medium md:col-span-2'>
          CSV or Excel .xlsx file
          <input
            type='file'
            name='file'
            accept='.csv,text/csv,.xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
            required
            className={field}
            onChange={async event => {
              const chosen = event.target.files?.[0] || null

              setFile(chosen)
              setSheet('')
              setSheets(null)
              setSheetsNote('')
              if (!chosen || !/\.xlsx$/i.test(chosen.name)) return
              setSheetsNote("Reading the workbook's sheets...")
              const body = new FormData()

              body.set('file', chosen)

              try {
                const response = await fetch(appPath('/imports/sheets'), { method: 'POST', body })
                const result = await response.json().catch(() => ({}))

                if (!response.ok || !Array.isArray(result.sheets)) {
                  setSheetsNote(result.error || 'The sheets could not be listed; type the sheet name instead.')

                  return
                }

                setSheets(result.sheets)
                setSheet(result.first || '')
                setSheetsNote('')
              } catch {
                setSheetsNote('The sheets could not be listed; type the sheet name instead.')
              }
            }}
          />
          <span className='text-textSecondary text-xs font-normal'>
            The first row must be the column headings. Up to 10 MB. Every file is scanned for malware before it is kept; workbooks with macros, embedded objects or links to other files are refused.
          </span>
        </label>
        {workbook ? (
          <label className='flex flex-col gap-1 text-sm font-medium md:col-span-2'>
            Sheet
            {sheets && sheets.length ? (
              <select name='sheet' className={field} value={sheet} onChange={event => setSheet(event.target.value)} data-import-sheet-select>
                {sheets.map(item => (
                  <option key={item.name} value={item.name}>
                    {item.name}
                    {item.hidden ? ' (hidden)' : ''}
                  </option>
                ))}
              </select>
            ) : (
              <input name='sheet' className={field} value={sheet} maxLength={120} onChange={event => setSheet(event.target.value)} placeholder='The first visible sheet' />
            )}
            <span className='text-textSecondary text-xs font-normal' data-import-sheet-note>
              {sheetsNote ||
                (sheets && sheets.length > 1
                  ? `The workbook has ${sheets.length} sheets; the first visible one is chosen.`
                  : sheets
                    ? 'The workbook has one sheet.'
                    : "The sheet's name as shown on its tab, when the workbook has several. Leave blank for the first one.")}
            </span>
          </label>
        ) : null}
      </fieldset>
      <div className='flex flex-wrap gap-2'>
        <Button type='submit' disabled={pending} data-import-upload-submit>
          {pending ? 'Uploading...' : 'Upload and map columns'}
        </Button>
        <Button variant='outline' asChild>
          {/* A file download, not a page. */}
          {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
          <a href={appPath(`/imports/template/${type}`)} download data-import-template>
            <TbDownload />
            Download template
          </a>
        </Button>
      </div>
    </form>
  )
}

export default ImportUploadForm
