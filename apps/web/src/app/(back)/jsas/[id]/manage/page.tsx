import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'

import JsaBuilder from '@/components/jsa/JsaBuilder'
import JsaRiskMatrix from '@/components/jsa/JsaRiskMatrix'
import { FieldUseBanner, JsaStatusBadge } from '@/components/jsa/JsaBadges'
import RecordEvidencePanel from '@/components/workflow/RecordEvidencePanel'
import { listRecordEvidence } from '@/lib/forgeEvidence'
import { can } from '@/lib/forgeJsaAccess'
import { CONTROL_TYPE_OPTIONS, JSA_PERMIT_TYPES, loadJsaWorkspace } from '@/lib/forgeJsaManagement'
import { loadJsaOptions, requireJsaPageActor } from '@/lib/forgeJsaPageData'
import { riskMatrixGridFrom } from '@/lib/forgeJsaRiskRules'
import { REVIEW_STAGE_PERMISSION, documentBanner, type ReviewStage } from '@/lib/forgeJsaWorkflowRules'
import { getRiskMatrix } from '@/lib/forgeRiskMatrix'

export const metadata: Metadata = { title: 'JSA builder' }

const JsaManagePage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params
  const actor = await requireJsaPageActor('jsa_jha.view')
  const workspace = await loadJsaWorkspace(actor, id)

  if (!workspace.ok) notFound()
  const jsa = workspace.jsa

  const [options, evidence, matrix] = await Promise.all([
    loadJsaOptions(actor.organizationId),
    listRecordEvidence({ organizationId: actor.organizationId, resourceType: 'jsa', resourceId: jsa.id }),
    jsa.risk_matrix_id ? getRiskMatrix(jsa.risk_matrix_id) : null
  ])

  const stagePermission = REVIEW_STAGE_PERMISSION[jsa.status as ReviewStage]

  return (
    <div className='flex flex-col gap-4'>
      <div className='flex flex-wrap items-start justify-between gap-3'>
        <div>
          <p className='text-sm font-semibold uppercase tracking-wide text-primary'>
            {jsa.jsa_number} · Revision {jsa.revision_label}
            {jsa.template_code ? ' · from template ' + jsa.template_code : ''}
          </p>
          <h1 className='text-2xl font-semibold'>{jsa.title}</h1>
          <div className='mt-1 flex flex-wrap items-center gap-2 text-sm'>
            <JsaStatusBadge status={jsa.status} />
            <span>Site validation: {String(jsa.validation_status).replace(/_/g, ' ')}</span>
            <span>Field use: {jsa.authorized_for_field_use ? 'authorized' : 'not authorized'}</span>
          </div>
        </div>
        <div className='flex flex-wrap gap-2'>
          <Button variant='outline' asChild>
            <Link href={'/jsas/' + jsa.id + '/field'}>Field view</Link>
          </Button>
          <Button variant='outline' asChild>
            <Link href={'/jsas/' + jsa.id}>Record, comments &amp; history</Link>
          </Button>
        </div>
      </div>
      <FieldUseBanner banner={documentBanner(jsa)} />
      <JsaBuilder
        workspace={workspace}
        options={options}
        permitTypes={JSA_PERMIT_TYPES}
        controlTypes={CONTROL_TYPE_OPTIONS}
        rights={{
          edit: can(actor, 'jsa_jha.edit'),
          validate: can(actor, 'jsa_jha.validate'),
          decide: Boolean(stagePermission && can(actor, stagePermission)),
          submit: can(actor, 'jsa_jha.submit'),
          publish: can(actor, 'jsa_jha.publish'),
          assign: can(actor, 'jsa_jha.assign'),
          archive: can(actor, 'jsa_jha.archive'),
          exportPdf: can(actor, 'jsa_jha.export')
        }}
        riskMatrix={<JsaRiskMatrix hazards={workspace.hazards} grid={riskMatrixGridFrom(matrix)} />}
        attachments={
          <RecordEvidencePanel resourceType='jsa' resourceId={jsa.id} evidence={evidence} canUpload={can(actor, 'records.evidence.upload')} />
        }
      />
    </div>
  )
}

export default JsaManagePage
