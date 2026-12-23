import type { Metadata } from 'next'
import Link from 'next/link'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@repo/ui/components/ui/card'

import JsaSettingsForm from '@/components/jsa/JsaSettingsForm'
import { db } from '@/lib/forgeJsaAccess'
import { getJsaSettings } from '@/lib/forgeJsaManagement'
import { requireJsaPageActor } from '@/lib/forgeJsaPageData'
import { regulatoryReferenceLabel } from '@/lib/forgeJsaWorkflowRules'

export const metadata: Metadata = { title: 'JSA administration' }

const AdminPage = async () => {
  const actor = await requireJsaPageActor('jsa_jha.settings_manage')

  const [settings, { data: library }, { data: ppe }] = await Promise.all([
    getJsaSettings(actor.organizationId),
    db()
      .from('forge_jsa_regulatory_library')
      .select('id, regulatory_authority, standard_number, title, facility_scope, applicability, verification_status, verified_date, source_url, organization_id')
      .or('organization_id.is.null,organization_id.eq.' + actor.organizationId)
      .order('standard_number'),
    db().from('forge_jsa_ppe_types').select('ppe_key, label, category, organization_id').or('organization_id.is.null,organization_id.eq.' + actor.organizationId).order('sort_order')
  ])

  
return (
    <div className='flex flex-col gap-4'>
      <h1 className='text-2xl font-semibold'>JSA administration</h1>
      <Card>
        <CardHeader>
          <CardTitle>Approval policy and reviews</CardTitle>
          <CardDescription>Missing mandatory safeguards or permit verification always block approval, whatever these settings say.</CardDescription>
        </CardHeader>
        <CardContent>
          <JsaSettingsForm settings={settings} />
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Regulatory reference library</CardTitle>
          <CardDescription>
            Starting references only. Each must be checked for the current edition and for applicability at each facility; none is applied automatically, and listing one is not a
            compliance determination.
          </CardDescription>
        </CardHeader>
        <CardContent className='overflow-x-auto'>
          <table className='w-full text-sm'>
            <thead>
              <tr className='text-left text-slate-500'>
                <th>Reference</th>
                <th>Title</th>
                <th>Facility scope</th>
                <th>Verification</th>
              </tr>
            </thead>
            <tbody>
              {(library || []).map((r: any) => (
                <tr key={r.id} className='border-t align-top'>
                  <td className='whitespace-nowrap'>
                    {r.source_url ? (
                      <a className='text-primary underline' href={r.source_url} target='_blank' rel='noreferrer'>
                        {regulatoryReferenceLabel(r.regulatory_authority, r.standard_number)}
                      </a>
                    ) : (
                      regulatoryReferenceLabel(r.regulatory_authority, r.standard_number)
                    )}
                  </td>
                  <td>
                    {r.title}
                    {r.applicability ? <div className='text-xs text-slate-600'>{r.applicability}</div> : null}
                  </td>
                  <td>{String(r.facility_scope).replace(/_/g, ' ')}</td>
                  <td className={r.verification_status === 'verified' ? 'text-emerald-700' : 'text-amber-700'}>
                    {r.verification_status === 'verified' ? 'Verified ' + r.verified_date : 'Not verified'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>PPE library</CardTitle>
        </CardHeader>
        <CardContent>
          <ul className='grid gap-1 text-sm md:grid-cols-3'>
            {(ppe || []).map((p: any) => (
              <li key={(p.organization_id || 'global') + p.ppe_key}>
                {p.label} <span className='text-xs text-slate-500'>({p.category})</span>
              </li>
            ))}
          </ul>
        </CardContent>
      </Card>
      <p className='text-sm'>
        Templates are imported from{' '}
        <Link className='text-primary underline' href='/jsas/templates'>
          Industry templates
        </Link>
        .
      </p>
    </div>
  )
}

export default AdminPage
