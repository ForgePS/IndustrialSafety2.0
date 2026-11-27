'use client'

import { useState } from 'react'

import { useRouter } from 'next/navigation'
import { TbDownload } from 'react-icons/tb'
import { Button } from '@repo/ui/components/ui/button'
import { toast } from '@repo/ui/utils/toast'

import type { ImportType } from '@/lib/forgeImportRules'
import { IMPORT_TYPE_LABELS } from '@/lib/forgeImportRules'

const field = 'bg-background w-full rounded-md border px-3 py-2 text-sm'

type Profile = { id: string; import_type: string; name: string }

/** Port slice 23: choose what to import, a saved mapping (optional) and the CSV file. */
const ImportUploadForm = ({ types, profiles, initialType }: { types: ImportType[]; profiles: Profile[]; initialType?: ImportType }) => {
  const router = useRouter()
  const [type, setType] = useState<ImportType>(initialType && types.includes(initialType) ? initialType : types[0])
  const [profileId, setProfileId] = useState('')
  const [file, setFile] = useState<File | null>(null)
  const [pending, setPending] = useState(false)
  const choices = profiles.filter(profile => profile.import_type === type)

  return (
    <form
      className='flex flex-col gap-4'
      data-import-upload
      onSubmit={async event => {
        event.preventDefault()
        if (!file) return void toast('error', 'Choose the CSV file.')
        setPending(true)
        const body = new FormData()

        body.set('type', type)
        body.set('file', file)
        if (profileId) body.set('profileId', profileId)

        try {
          const response = await fetch('/imports/upload', { method: 'POST', body })
          const result = await response.json().catch(() => ({}))

          if (!response.ok || !result.id) {
            toast('error', result.error || 'The file could not be uploaded.')
            setPending(false)

            return
          }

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
          CSV file
          <input type='file' name='file' accept='.csv,text/csv' required className={field} onChange={event => setFile(event.target.files?.[0] || null)} />
          <span className='text-textSecondary text-xs font-normal'>The first row must be the column headings. Up to 10 MB.</span>
        </label>
      </fieldset>
      <div className='flex flex-wrap gap-2'>
        <Button type='submit' disabled={pending} data-import-upload-submit>
          {pending ? 'Uploading...' : 'Upload and map columns'}
        </Button>
        <Button variant='outline' asChild>
          {/* A file download, not a page. */}
          {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
          <a href={`/imports/template/${type}`} download data-import-template>
            <TbDownload />
            Download template
          </a>
        </Button>
      </div>
    </form>
  )
}

export default ImportUploadForm
