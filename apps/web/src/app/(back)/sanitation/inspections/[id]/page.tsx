import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { Card, CardContent, CardHeader, CardTitle } from '@repo/ui/components/ui/card'

import EmailPdfForm from '@/components/sanitation/EmailPdfForm'
import InspectionRunner from '@/components/sanitation/InspectionRunner'
import { PrintButton } from '@/components/sanitation/SanitationButtons'
import {
  ComplianceBadge,
  DustBadge,
  FindingStatusBadge,
  formatDateTime,
  InspectionStatusBadge,
  PhotoStrip,
  SanitationHeader,
  SanitationTabs,
  SeverityBadge
} from '@/components/sanitation/SanitationBits'
import {
  activityFor,
  companyTimeZone,
  listDust,
  listFindings,
  loadArea,
  loadInspection,
  locationNames,
  rightsAt,
  userNameMap
} from '@/lib/forgeSanitation'
import { appPath } from '@/lib/appPath'
import { emailRecipients } from '@/lib/forgeSanitationReports'
import { formatInches, isUuid, SEVERITY_LABELS } from '@/lib/forgeSanitationRules'
import { sanitationPage } from '@/lib/forgeSanitationServer'

export const metadata: Metadata = { title: 'Sanitation inspection' }

const ANSWER_LABELS: Record<string, string> = { pass: 'Pass', fail: 'Fail', na: 'N/A' }

/**
 * Port slice 30a: one inspection. In progress, someone who can inspect at its location fills it in; once completed or
 * discarded it is kept as recorded, with its answers, signature, findings and dust measurements, and prints.
 */
const InspectionPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params
  const page = await sanitationPage()
  const inspection = isUuid(id) ? await loadInspection(page.organizationId, id) : null

  if (!inspection || !rightsAt(page.rights, inspection.location_id).view) notFound()
  const can = rightsAt(page.rights, inspection.location_id)

  const completed = inspection.status === 'completed'

  const [area, locations, findings, dust, activity, timeZone, recipients] = await Promise.all([
    inspection.area_id ? loadArea(page.organizationId, inspection.area_id) : null,
    locationNames(page.organizationId),
    listFindings({ organizationId: page.organizationId, grant: page.grant, inspectionId: inspection.id }),
    listDust({ organizationId: page.organizationId, grant: page.grant, inspectionId: inspection.id }),
    activityFor(inspection.id),
    companyTimeZone(page.organizationId),
    completed ? emailRecipients(page.organizationId) : []
  ])

  const names = await userNameMap([inspection.inspector_user_id, ...activity.map(row => row.actor_user_id), ...dust.map(row => row.measured_by)])
  const running = inspection.status === 'in_progress' && can.inspect

  return (
    <div className='flex flex-col gap-6'>
      <SanitationHeader
        title={`${inspection.inspection_number}: ${inspection.title}`}
        description={[
          locations.get(inspection.location_id),
          area?.name,
          `${inspection.template_name} (version ${inspection.template_version})`,
          inspection.is_preop ? 'Pre-operational' : null
        ]
          .filter(Boolean)
          .join(' · ')}
      >
        {completed ? (
          <a href={appPath(`/sanitation/inspections/${inspection.id}/pdf`)} className='hover:bg-muted rounded-md border px-4 py-2 text-sm font-medium' data-download-pdf>
            Download PDF
          </a>
        ) : null}
        {inspection.status !== 'in_progress' ? <PrintButton /> : null}
      </SanitationHeader>
      {completed ? <EmailPdfForm inspectionId={inspection.id} people={recipients} /> : null}
      <SanitationTabs active='inspections' />

      <div className='flex flex-wrap items-center gap-3 text-sm' data-inspection-summary>
        <InspectionStatusBadge status={inspection.status} />
        <ComplianceBadge status={inspection.compliance_status} />
        {inspection.score_percent !== null ? <span className='font-medium'>Score {inspection.score_percent}%</span> : null}
        <span className='text-textSecondary'>
          Started {formatDateTime(inspection.started_at, timeZone)} by {names.get(inspection.inspector_user_id || '') || 'unknown'}
        </span>
        {inspection.completed_at ? <span className='text-textSecondary'>Completed {formatDateTime(inspection.completed_at, timeZone)}</span> : null}
        {inspection.shift ? <span className='text-textSecondary'>Shift {inspection.shift}</span> : null}
        {inspection.product_line ? <span className='text-textSecondary'>Line {inspection.product_line}</span> : null}
        {inspection.production_order ? <span className='text-textSecondary'>Order {inspection.production_order}</span> : null}
      </div>
      {inspection.status === 'discarded' ? (
        <p className='text-sm'>
          Discarded {formatDateTime(inspection.discarded_at, timeZone)}: {inspection.discard_reason}
        </p>
      ) : null}
      {inspection.compliance_status === 'production_hold' ? (
        <p className='border-destructive text-destructive rounded-md border p-3 text-sm font-medium' data-production-hold>
          Production hold: the line is not released until the failed items are corrected and a new pre-operational inspection passes.
        </p>
      ) : null}

      {running ? (
        <InspectionRunner
          inspection={{
            id: inspection.id,
            inspection_number: inspection.inspection_number,
            sections: inspection.sections,
            responses: inspection.responses || {},
            is_preop: inspection.is_preop,
            area_id: inspection.area_id
          }}
          inspectorName={names.get(page.userId) || ''}
        />
      ) : (
        <>
          {inspection.sections.map(section => (
            <Card key={section.id}>
              <CardHeader>
                <CardTitle className='text-lg'>{section.title}</CardTitle>
              </CardHeader>
              <CardContent className='flex flex-col gap-3 text-sm'>
                {section.questions.map(question => {
                  const response = inspection.responses?.[question.id] || {}

                  return (
                    <div key={question.id} className='flex flex-col gap-1 border-b pb-3 last:border-0' data-answered={question.id}>
                      <div className='flex flex-wrap items-start justify-between gap-2'>
                        <span className='font-medium'>{question.label}</span>
                        <span className={'font-semibold ' + (response.answer === 'fail' ? 'text-destructive' : '')}>
                          {ANSWER_LABELS[response.answer || ''] || 'Not answered'}
                        </span>
                      </div>
                      {response.answer === 'fail' ? (
                        <span className='text-textSecondary'>
                          {SEVERITY_LABELS[question.autoFail ? 'critical' : question.riskLevel]}
                          {question.regulationRef ? ` · ${question.regulationRef}` : ''}
                        </span>
                      ) : null}
                      {response.notes ? <p>{response.notes}</p> : null}
                      <PhotoStrip photos={response.photos || []} />
                    </div>
                  )
                })}
              </CardContent>
            </Card>
          ))}
          {inspection.signature ? (
            <Card>
              <CardHeader>
                <CardTitle className='text-lg'>Signed</CardTitle>
              </CardHeader>
              <CardContent className='flex flex-col gap-2 text-sm' data-signature>
                {inspection.signature.kind === 'drawn' && inspection.signature.value ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={inspection.signature.value} alt={`Signature of ${inspection.signature.name}`} className='h-20 w-auto self-start rounded-md border bg-white' />
                ) : null}
                <span>
                  {inspection.signature.name}
                  {inspection.signature.kind === 'typed' ? ' (typed)' : ''} · {formatDateTime(inspection.signature.signed_at, timeZone)}
                </span>
                {inspection.notes ? <p>{inspection.notes}</p> : null}
              </CardContent>
            </Card>
          ) : null}
        </>
      )}

      {findings.length ? (
        <Card>
          <CardHeader>
            <CardTitle className='text-lg'>Findings</CardTitle>
          </CardHeader>
          <CardContent className='flex flex-col gap-2 text-sm' data-inspection-findings>
            {findings.map(finding => (
              <Link key={finding.id} href={'/sanitation/findings/' + finding.id} className='flex flex-wrap items-center gap-2 hover:underline'>
                <span className='font-medium'>{finding.finding_number}</span>
                <SeverityBadge severity={finding.severity} />
                <FindingStatusBadge status={finding.status} />
                <span>{finding.title}</span>
                {finding.is_recurring ? <span className='text-textSecondary'>{finding.recurrence_count}× in 90 days</span> : null}
              </Link>
            ))}
          </CardContent>
        </Card>
      ) : null}

      {dust.length ? (
        <Card>
          <CardHeader>
            <CardTitle className='text-lg'>Dust measurements</CardTitle>
          </CardHeader>
          <CardContent className='flex flex-col gap-2 text-sm'>
            {dust.map(row => (
              <div key={row.id} className='flex flex-wrap items-center gap-2'>
                <span className='font-medium'>{row.measurement_number}</span>
                <span>
                  {formatInches(row.depth_in)}
                  {row.surface ? ` · ${row.surface}` : ''}
                  {row.measurement_point ? ` · ${row.measurement_point}` : ''}
                </span>
                <DustBadge exceeds={row.exceeds} priority={row.is_priority} />
              </div>
            ))}
          </CardContent>
        </Card>
      ) : null}

      {activity.length ? (
        <Card className='print:hidden'>
          <CardHeader>
            <CardTitle className='text-lg'>Activity</CardTitle>
          </CardHeader>
          <CardContent className='flex flex-col gap-1 text-sm'>
            {activity.map(row => (
              <div key={row.id}>
                <span className='text-textSecondary'>{formatDateTime(row.created_at, timeZone)}</span> · {row.message}
                {row.actor_user_id ? <span className='text-textSecondary'> · {names.get(row.actor_user_id)}</span> : null}
              </div>
            ))}
          </CardContent>
        </Card>
      ) : null}
    </div>
  )
}

export default InspectionPage
