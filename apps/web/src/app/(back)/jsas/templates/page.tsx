import type { Metadata } from 'next'
import Link from 'next/link'
import { Button } from '@repo/ui/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@repo/ui/components/ui/card'

import { BulkCopyBar, TemplateImportCard } from '@/components/jsa/TemplateActions'
import { getForgePlatformRole } from '@/lib/forgeCreatorAuth'
import { can } from '@/lib/forgeJsaAccess'
import { requireJsaPageActor } from '@/lib/forgeJsaPageData'
import { listJsaTemplates } from '@/lib/forgeJsaTemplates'

export const metadata: Metadata = { title: 'Industry JSA templates' }

const STATUS_TEXT: Record<string, string> = {
  awaiting_source: 'Awaiting source documents - not imported',
  imported: 'Imported',
  partial: 'Partially imported',
  failed: 'Import failed validation'
}

const TemplatesPage = async ({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) => {
  const actor = await requireJsaPageActor('jsa_jha.view')
  const sp = await searchParams
  const source = sp.source === 'platform' || sp.source === 'tenant' ? sp.source : null
  const result = await listJsaTemplates(actor, { industry: sp.industry || null, category: sp.category || null, search: sp.search || null, source })

  if (!result.ok) return <p className='text-red-700'>{result.error}</p>
  const role = await getForgePlatformRole(actor.userId)
  const canCopy = can(actor, 'jsa_jha.create')
  const categoryName = (key: string) => result.categories.find((c: any) => c.category_key === key)?.name || key

  return (
    <div className='flex flex-col gap-4'>
      <div>
        <h1 className='text-2xl font-semibold'>Industry templates</h1>
        <p className='text-sm text-slate-600'>
          Global templates are read-only. Copying one creates an independent draft in your organization that must be site-validated and approved before field use.
        </p>
      </div>

      {result.catalog.map(pkg => (
        <Card key={pkg.packageKey} className={pkg.importStatus === 'imported' ? '' : 'border-amber-400'}>
          <CardHeader>
            <CardTitle>{pkg.name}</CardTitle>
            <CardDescription>
              {STATUS_TEXT[pkg.importStatus] || pkg.importStatus} · {pkg.expectedTemplates} templates, {pkg.expectedSteps} job steps
              {pkg.importStatus !== 'imported' ? ' · Required source documents: ' + pkg.sourceDocuments.map(d => d.file).join(', ') : ''}
            </CardDescription>
          </CardHeader>
          {pkg.importStatus !== 'imported' ? (
            <CardContent>
              <details>
                <summary className='cursor-pointer text-sm'>Planned templates ({pkg.entries.length}) - listed for reference only; no content is available until the source documents are imported</summary>
                <ul className='mt-2 grid gap-1 text-sm md:grid-cols-2'>
                  {pkg.entries.map(e => (
                    <li key={e.code} className='text-slate-600'>
                      {e.code} {e.title} <span className='text-xs'>({categoryName(e.category)})</span>
                    </li>
                  ))}
                </ul>
              </details>
            </CardContent>
          ) : null}
        </Card>
      ))}

      <form className='flex flex-wrap gap-2' method='get'>
        <input name='search' defaultValue={sp.search || ''} placeholder='Search code or title' className='h-9 rounded-md border px-2 text-sm' />
        <select name='category' defaultValue={sp.category || ''} className='h-9 rounded-md border px-2 text-sm'>
          <option value=''>All categories</option>
          {result.categories.map((c: any) => (
            <option key={c.industry_key + c.category_key} value={c.category_key}>
              {c.name}
            </option>
          ))}
        </select>
        <select name='source' defaultValue={sp.source || ''} className='h-9 rounded-md border px-2 text-sm'>
          <option value=''>Global and my organization</option>
          <option value='platform'>Global only</option>
          <option value='tenant'>My organization only</option>
        </select>
        <Button type='submit' variant='outline'>
          Filter
        </Button>
      </form>

      <form id='template-select'>
        <Card>
          <CardContent className='pt-4'>
            {result.templates.length === 0 ? (
              <p className='text-sm text-slate-600'>No templates are available for these filters.</p>
            ) : (
              <div className='overflow-x-auto'>
                <table className='w-full text-sm'>
                  <thead>
                    <tr className='text-left text-slate-500'>
                      {canCopy ? <th className='w-8' /> : null}
                      <th>Code</th>
                      <th>Title</th>
                      <th>Category</th>
                      <th>Rev</th>
                      <th>Steps</th>
                      <th>Source</th>
                    </tr>
                  </thead>
                  <tbody>
                    {result.templates.map((t: any) => (
                      <tr key={t.id} className='border-t'>
                        {canCopy ? (
                          <td>
                            <input type='checkbox' name='templateIds' value={t.id} aria-label={'Select ' + t.template_code} />
                          </td>
                        ) : null}
                        <td className='font-mono'>{t.template_code}</td>
                        <td>
                          <Link className='text-primary underline' href={'/jsas/templates/' + t.id}>
                            {t.title}
                          </Link>
                        </td>
                        <td>{categoryName(t.category_key)}</td>
                        <td>{t.revision_number}</td>
                        <td>{t.step_count}</td>
                        <td>{t.organization_id ? 'My organization' : 'Global'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {canCopy && result.templates.length ? (
              <div className='mt-3'>
                <BulkCopyBar formId='template-select' />
              </div>
            ) : null}
          </CardContent>
        </Card>
      </form>

      {can(actor, 'jsa_jha.templates_import') || role === 'forge_owner' || role === 'forge_creator' ? (
        <TemplateImportCard industries={result.industries} allowPlatform={role === 'forge_owner' || role === 'forge_creator'} />
      ) : null}
    </div>
  )
}

export default TemplatesPage
