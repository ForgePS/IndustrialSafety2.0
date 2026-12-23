import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@repo/ui/components/ui/card'

import { FieldUseBanner } from '@/components/jsa/JsaBadges'
import { CopyTemplateButton } from '@/components/jsa/TemplateActions'
import { can } from '@/lib/forgeJsaAccess'
import { JSA_PERMIT_TYPES } from '@/lib/forgeJsaManagement'
import { loadJsaOptions, requireJsaPageActor } from '@/lib/forgeJsaPageData'
import { calculateRiskScore, classifyRiskScore } from '@/lib/forgeJsaRiskRules'
import { getJsaTemplate } from '@/lib/forgeJsaTemplates'
import { DRAFT_BANNER, regulatoryReferenceLabel } from '@/lib/forgeJsaWorkflowRules'

export const metadata: Metadata = { title: 'JSA template' }

const rating = (r: any) => {
  const score = calculateRiskScore(r?.likelihood, r?.severity)

  
return score ? score + ' ' + classifyRiskScore(score)?.label : 'not rated'
}

const list = (value: unknown) => (Array.isArray(value) ? value : value ? String(value).split('\n') : []).filter(Boolean)

const TemplatePage = async ({ params }: { params: Promise<{ templateId: string }> }) => {
  const { templateId } = await params
  const actor = await requireJsaPageActor('jsa_jha.view')
  const result = await getJsaTemplate(actor, templateId)

  if (!result.ok) notFound()
  const t = result.template
  const c = t.content || {}
  const options = can(actor, 'jsa_jha.create') ? await loadJsaOptions(actor.organizationId) : null

  return (
    <div className='flex flex-col gap-4'>
      <div>
        <Link href='/jsas/templates' className='text-sm text-primary underline'>
          Templates
        </Link>
        <h1 className='text-2xl font-semibold'>
          {t.template_code} {t.title}
        </h1>
        <p className='text-sm text-slate-600'>
          Revision {t.revision_number} · {t.organization_id ? 'My organization' : 'Global (read-only)'} · {t.step_count} steps, {t.hazard_count} hazards, {t.control_count} controls
        </p>
      </div>
      <FieldUseBanner banner={DRAFT_BANNER} />
      {options ? <CopyTemplateButton templateId={t.id} locations={options.locations} /> : null}
      {result.copies.length ? (
        <p className='text-sm text-amber-700'>
          Already copied as {result.copies.map((j: any) => j.jsa_number + ' (' + j.status.replace(/_/g, ' ') + ')').join(', ')}.
        </p>
      ) : null}
      <Card>
        <CardHeader>
          <CardTitle>Job steps</CardTitle>
          <CardDescription>Preview of the authored template content.</CardDescription>
        </CardHeader>
        <CardContent className='flex flex-col gap-3 text-sm'>
          {(c.steps || []).map((s: any, i: number) => (
            <div key={i}>
              <p className='font-medium'>
                {i + 1}. {s.title}
              </p>
              <ul className='list-disc pl-5'>
                {(s.hazards || []).map((h: any, j: number) => (
                  <li key={j}>
                    {h.description} - initial {rating(h.initial)}, residual {rating(h.residual)}
                    <ul className='list-[circle] pl-5 text-slate-600'>
                      {(h.controls || []).map((k: any, n: number) => (
                        <li key={n}>
                          [{k.type}] {k.description}
                        </li>
                      ))}
                    </ul>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </CardContent>
      </Card>
      <div className='grid gap-3 md:grid-cols-2'>
        {[
          ['PPE', (c.ppe || []).map((p: any) => p.requirement || p.type)],
          ['Permits', (c.permits || []).map((p: any) => (JSA_PERMIT_TYPES.find(x => x.key === p.type)?.label || p.type) + (p.required ? ' (required)' : ''))],
          ['Emergency procedures', list(c.emergency_procedures)],
          ['Stop-work criteria', list(c.stop_work_criteria)],
          ['Site validation requirements', list(c.site_validation_requirements)],
          ['Regulatory references (verify applicability)', (c.regulatory_references || []).map((r: any) => regulatoryReferenceLabel(r.authority, r.standard_number))]
        ].map(([title, items]) => (
          <Card key={title as string}>
            <CardHeader>
              <CardTitle className='text-base'>{title as string}</CardTitle>
            </CardHeader>
            <CardContent>
              <ul className='list-disc pl-5 text-sm'>
                {(items as string[]).map((item, i) => (
                  <li key={i}>{item}</li>
                ))}
              </ul>
            </CardContent>
          </Card>
        ))}
      </div>
    </div>
  )
}

export default TemplatePage
