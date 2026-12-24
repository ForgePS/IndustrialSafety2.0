import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { Card, CardContent, CardHeader, CardTitle } from '@repo/ui/components/ui/card'

import { FieldUseBanner, JsaStatusBadge, RiskBadge } from '@/components/jsa/JsaBadges'
import { AcknowledgeCard, FieldReportCard } from '@/components/jsa/FieldActions'
import { actorPersonnel, can, db } from '@/lib/forgeJsaAccess'
import { JSA_PERMIT_TYPES, loadJsaWorkspace } from '@/lib/forgeJsaManagement'
import { requireJsaPageActor } from '@/lib/forgeJsaPageData'
import { documentBanner } from '@/lib/forgeJsaWorkflowRules'

export const metadata: Metadata = { title: 'JSA field view' }

const lines = (text: string | null) => (text || '').split('\n').map(l => l.replace(/^\s*-\s+/, '').trim()).filter(Boolean)

/** Mobile field view of one JSA revision. Revisions not authorized for field use are shown under their banner only. */
const JsaFieldPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params
  const actor = await requireJsaPageActor('jsa_jha.view')
  const w = await loadJsaWorkspace(actor, id)

  if (!w.ok) notFound()
  const jsa = w.jsa
  const banner = documentBanner(jsa)

  const [person, { data: facility }] = await Promise.all([
    actorPersonnel(actor),
    jsa.location_id ? db().from('locations').select('name').eq('organization_id', actor.organizationId).eq('id', jsa.location_id).maybeSingle() : { data: null }
  ])

  const { data: ack } = person
    ? await db().from('forge_jsa_acknowledgments').select('acknowledged_at').eq('organization_id', actor.organizationId).eq('jsa_id', jsa.id).eq('personnel_id', person.id).maybeSingle()
    : { data: null }

  const activeId = w.revisions.find((r: any) => r.status === 'active')?.id

  
return (
    <div className='mx-auto flex max-w-2xl flex-col gap-4 pb-16 text-base'>
      <div>
        <p className='text-sm font-semibold text-primary'>
          {jsa.jsa_number} · Rev {jsa.revision_label}
        </p>
        <h1 className='text-xl font-semibold'>{jsa.title}</h1>
        {jsa.work_area ? <p className='text-sm text-slate-600'>{jsa.work_area}</p> : null}
        <dl className='mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm'>
          <dt className='text-slate-600'>Facility</dt>
          <dd className='font-medium'>{facility?.name || 'Not set'}</dd>
          <dt className='text-slate-600'>Effective</dt>
          <dd className='font-medium'>{jsa.effective_at ? String(jsa.effective_at).slice(0, 10) : 'Not in effect'}</dd>
          <dt className='text-slate-600'>Status</dt>
          <dd>
            <JsaStatusBadge status={jsa.status} />
          </dd>
        </dl>
      </div>
      <FieldUseBanner banner={banner} />
      {banner && activeId && activeId !== jsa.id ? (
        <Link className='text-primary underline' href={'/jsas/' + activeId + '/field'}>
          Open the revision currently in effect
        </Link>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>Required PPE</CardTitle>
        </CardHeader>
        <CardContent>
          <ul className='flex flex-col gap-2'>
            {w.ppe.map((p: any) => (
              <li key={p.id}>
                <span className='font-medium'>{p.label}</span>
                {!p.required ? <span className='text-sm text-slate-600'> - when {p.conditional_requirement}</span> : null}
                {p.inspection_requirements ? <div className='text-sm text-slate-600'>Inspect: {p.inspection_requirements}</div> : null}
              </li>
            ))}
          </ul>
        </CardContent>
      </Card>

      {w.permits.length ? (
        <Card>
          <CardHeader>
            <CardTitle>Permits</CardTitle>
          </CardHeader>
          <CardContent>
            <ul className='flex flex-col gap-2'>
              {w.permits.map((p: any) => (
                <li key={p.id}>
                  <span className='font-medium'>{JSA_PERMIT_TYPES.find(t => t.key === p.permit_type_key)?.label || p.permit_type_key}</span>
                  {p.required ? ' (required)' : ' - when ' + p.conditional_requirement}
                  {p.verification_requirements ? <div className='text-sm text-slate-600'>{p.verification_requirements}</div> : null}
                </li>
              ))}
            </ul>
            <p className='mt-2 text-xs text-slate-500'>This JSA does not replace the permit. Do not start until each permit is issued.</p>
          </CardContent>
        </Card>
      ) : null}

      {w.steps.map((s: any) => (
        <Card key={s.id}>
          <CardHeader>
            <CardTitle className='text-base'>
              {s.step_number}. {s.title}
            </CardTitle>
          </CardHeader>
          <CardContent className='flex flex-col gap-3'>
            {w.hazards
              .filter((h: any) => h.step_id === s.id)
              .map((h: any) => (
                <div key={h.id}>
                  <div className='flex items-start justify-between gap-2'>
                    <span className='font-medium'>{h.hazard_description}</span>
                    <RiskBadge band={h.validated_band_key || h.residual_band_key} score={h.validated_score || h.residual_score} />
                  </div>
                  <ul className='mt-1 list-disc pl-5 text-sm'>
                    {w.controls
                      .filter((c: any) => c.hazard_id === h.id)
                      .map((c: any) => (
                        <li key={c.id}>
                          {c.title}
                          {c.mandatory ? <strong className='text-red-700'> (mandatory)</strong> : null}
                        </li>
                      ))}
                  </ul>
                </div>
              ))}
          </CardContent>
        </Card>
      ))}

      <Card className='border-red-300'>
        <CardHeader>
          <CardTitle>Stop work if</CardTitle>
        </CardHeader>
        <CardContent>
          <ul className='list-disc pl-5'>
            {lines(jsa.stop_work_criteria).map((l, i) => (
              <li key={i}>{l}</li>
            ))}
          </ul>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Emergency</CardTitle>
        </CardHeader>
        <CardContent className='whitespace-pre-line'>{jsa.emergency_procedures || 'Not specified.'}</CardContent>
      </Card>

      {jsa.authorized_for_field_use ? (
        ack ? (
          <p className='rounded-md bg-emerald-50 px-3 py-2 text-emerald-800'>You acknowledged this revision on {new Date(ack.acknowledged_at).toLocaleString()}.</p>
        ) : can(actor, 'jsa_jha.acknowledge') && person ? (
          <AcknowledgeCard jsaId={jsa.id} statement={w.settings.acknowledgment_statement} />
        ) : null
      ) : null}

      <FieldReportCard jsaId={jsa.id} canStopWork={can(actor, 'jsa_jha.stopwork_report')} canReportHazard={false} />
    </div>
  )
}

export default JsaFieldPage
