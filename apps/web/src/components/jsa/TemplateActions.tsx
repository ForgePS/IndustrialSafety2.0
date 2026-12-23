'use client'

import { useState, useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@repo/ui/components/ui/card'
import { toast } from '@repo/ui/utils/toast'

import { callJsaApi } from './jsaApi'

/** Copies a template into an independent draft JSA; asks before creating a duplicate copy. */
export const CopyTemplateButton = ({ templateId, locations }: { templateId: string; locations: { id: string; label: string }[] }) => {
  const router = useRouter()
  const [pending, start] = useTransition()
  const [locationId, setLocationId] = useState('')

  const copy = (allowDuplicate: boolean): void =>
    start(async () => {
      const result = await callJsaApi('/api/jsa/templates/' + templateId + '/copy', 'POST', { locationId: locationId || null, allowDuplicate })

      if (!result.ok) {
        if ((result.data as any)?.duplicates && window.confirm(result.error)) {
          copy(true)
          
return
        }

        if (!(result.data as any)?.duplicates) toast('error', result.error)
        
return
      }

      toast('success', 'Draft ' + result.data.jsaNumber + ' created. Complete site validation before use.')
      router.push('/jsas/' + result.data.jsaId + '/manage')
    })

  
return (
    <div className='flex flex-col gap-2 sm:flex-row'>
      <select className='h-9 rounded-md border px-2 text-sm' value={locationId} onChange={e => setLocationId(e.target.value)}>
        <option value=''>Facility (optional)</option>
        {locations.map(l => (
          <option key={l.id} value={l.id}>
            {l.label}
          </option>
        ))}
      </select>
      <Button disabled={pending} onClick={() => copy(false)}>
        {pending ? 'Copying...' : 'Copy to my organization'}
      </Button>
    </div>
  )
}

/** Bulk copy of selected templates (checkboxes named templateIds within the form). */
export const BulkCopyBar = ({ formId }: { formId: string }) => {
  const router = useRouter()
  const [pending, start] = useTransition()

  
return (
    <Button
      variant='outline'
      disabled={pending}
      onClick={() =>
        start(async () => {
          const form = document.getElementById(formId) as HTMLFormElement | null
          const ids = form ? Array.from(form.querySelectorAll<HTMLInputElement>('input[name=templateIds]:checked')).map(i => i.value) : []

          if (!ids.length) return void toast('error', 'Select templates to copy.')
          const result = await callJsaApi('/api/jsa/templates', 'POST', { templateIds: ids })

          if (!result.ok) return void toast('error', result.error)
          toast(result.data.failed ? 'error' : 'success', result.data.created + ' copied, ' + result.data.failed + ' not copied.')
          router.refresh()
        })
      }
    >
      Copy selected
    </Button>
  )
}

/** JSON import of tenant (or, for platform administrators, global) templates with validation preview. */
export const TemplateImportCard = ({ industries, allowPlatform }: { industries: { industry_key: string; name: string }[]; allowPlatform: boolean }) => {
  const router = useRouter()
  const [pending, start] = useTransition()
  const [templates, setTemplates] = useState<unknown[] | null>(null)
  const [industryKey, setIndustryKey] = useState(industries[0]?.industry_key || '')
  const [scope, setScope] = useState<'tenant' | 'platform'>('tenant')
  const [report, setReport] = useState<any>(null)

  const readFile = async (file: File | undefined) => {
    setReport(null)
    if (!file) return setTemplates(null)

    try {
      const parsed = JSON.parse(await file.text())

      setTemplates(Array.isArray(parsed) ? parsed : Array.isArray(parsed?.templates) ? parsed.templates : [parsed])
    } catch {
      toast('error', 'The file is not valid JSON.')
      setTemplates(null)
    }
  }

  const send = (mode: 'validate' | 'apply') =>
    start(async () => {
      const result = await callJsaApi('/api/jsa/templates/import', 'POST', { scope, industryKey, templates, mode })

      if (!result.ok) return void toast('error', result.error)
      setReport(result.data.report)

      if (mode === 'apply' && result.data.report.ok) {
        toast('success', 'Templates imported.')
        router.refresh()
      }
    })

  return (
    <Card>
      <CardHeader>
        <CardTitle>Import templates</CardTitle>
        <CardDescription>
          JSON in the forge-jsa-template-package/v1 template format. Every template needs authored steps, hazards, initial and residual ratings, controls, PPE, permits,
          emergency procedures and stop-work criteria; title-only templates are refused. Validate first to preview.
        </CardDescription>
      </CardHeader>
      <CardContent className='flex flex-col gap-3'>
        <div className='flex flex-col gap-2 sm:flex-row sm:flex-wrap'>
          <select className='h-9 rounded-md border px-2 text-sm' value={industryKey} onChange={e => setIndustryKey(e.target.value)}>
            {industries.map(i => (
              <option key={i.industry_key} value={i.industry_key}>
                {i.name}
              </option>
            ))}
          </select>
          {allowPlatform ? (
            <select className='h-9 rounded-md border px-2 text-sm' value={scope} onChange={e => setScope(e.target.value as 'tenant' | 'platform')}>
              <option value='tenant'>My organization&apos;s templates</option>
              <option value='platform'>Global templates (all tenants)</option>
            </select>
          ) : null}
          <input type='file' className='max-w-full' accept='application/json,.json' onChange={e => readFile(e.target.files?.[0])} />
        </div>
        <div className='flex gap-2'>
          <Button variant='outline' disabled={pending || !templates} onClick={() => send('validate')}>
            Validate ({templates?.length ?? 0})
          </Button>
          <Button disabled={pending || !templates || !report?.ok} onClick={() => send('apply')}>
            Import
          </Button>
        </div>
        {report ? (
          <div className='rounded-md border p-3 text-sm'>
            <p className={report.ok ? 'text-emerald-700' : 'text-red-700'}>
              {report.ok ? 'Valid.' : 'Not valid.'} New: {report.summary.created}, new revisions: {report.summary.revised}, unchanged (duplicates): {report.summary.unchanged}, invalid:{' '}
              {report.summary.invalid}. Steps: {report.stepCount}.
            </p>
            {report.blocked ? <p className='text-red-700'>{report.blocked}</p> : null}
            <ul className='mt-2 max-h-64 list-disc overflow-auto pl-5'>
              {report.issues.map((i: any, n: number) => (
                <li key={n}>
                  {i.template ? <strong>{i.template}: </strong> : null}
                  {i.message}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </CardContent>
    </Card>
  )
}
