import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'

import FieldFormFiller from '@/components/field/FieldFormFiller'
import FormRenderer from '@/components/forms/FormRenderer'
import { fieldPage } from '@/lib/forgeField'
import { FIELD_FORMS_PATH, isUuid } from '@/lib/forgeFieldFormsRules'
import { formSubmissionWithinScope, loadFormSubmission } from '@/lib/forgeFormAccess'
import { FORM_SUBMISSION_STATUS_LABELS, missingDeferredSignatures, type FormSubmissionStatus } from '@/lib/forgeFormRules'
import { allowedPermission, canEditFormSubmission, formPlacementOptions } from '@/lib/forgeFormSubmissions'
import { getUserNames } from '@/lib/forgeLoto'

export const metadata: Metadata = { title: 'Form' }

const STATUS_TONES: Record<string, string> = {
  draft: 'bg-slate-100 text-slate-800',
  pending_signature: 'bg-amber-100 text-amber-900',
  submitted: 'bg-green-100 text-green-800',
  archived: 'bg-slate-100 text-slate-600'
}

/**
 * Field slice F5: one submission. The person's own draft opens in the filler to finish and submit; anything else
 * (sent, waiting for a signature, or someone else's within their forms.view scope) is shown read-only, with the full
 * site for signing, printing and editing. Outside scope it is 404, as on the full site.
 */
const FieldSubmission = async ({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ sent?: string; saved?: string }> }) => {
  const session = await fieldPage()
  const { id } = await params
  const { sent, saved } = await searchParams
  const { organizationId, userId, access } = session

  if (!isUuid(id) || !session.view.moduleRoutes.has('/forms')) notFound()

  const loaded = await loadFormSubmission({ organizationId, submissionId: id })

  if (!loaded) notFound()

  const { submission, version } = loaded
  const viewGrant = allowedPermission(access, 'forms.view')

  const [canEdit, canView] = await Promise.all([
    canEditFormSubmission({ organizationId, userId, access, submission }),
    viewGrant ? formSubmissionWithinScope({ organizationId, userId, scope: viewGrant.scope ?? null, submission }) : Promise.resolve(false)
  ])

  if (!canEdit && !canView) notFound()

  const status = submission.status as FormSubmissionStatus
  const names = await getUserNames({ organizationId, userIds: [userId] })

  const back = (
    <Link href={FIELD_FORMS_PATH} className='text-primary inline-block min-h-11 py-2 text-sm font-semibold'>
      ← Forms
    </Link>
  )

  const heading = (
    <div>
      {back}
      <h1 className='text-textPrimary text-2xl font-extrabold'>{version.title}</h1>
      <p className='text-textSecondary flex flex-wrap items-center gap-2 text-sm'>
        <span data-testid='field-submission-number'>{submission.submission_number}</span>
        <span className={'rounded-full px-2 py-0.5 text-xs font-semibold ' + (STATUS_TONES[status] || '')} data-testid='field-submission-status'>
          {FORM_SUBMISSION_STATUS_LABELS[status] || status}
        </span>
      </p>
    </div>
  )

  // The person's own draft: finish it here.
  if (status === 'draft' && canEdit) {
    const placementGrant = allowedPermission(access, 'forms.edit') || allowedPermission(access, 'forms.submit')
    const placement = await formPlacementOptions({ organizationId, userId, scope: placementGrant?.scope ?? null })

    const withCurrent = (options: { id: string; label: string }[], currentId: string | null, label: string) =>
      currentId && !options.some(option => option.id === currentId) ? [{ id: currentId, label }, ...options] : options

    return (
      <div className='flex flex-col gap-4'>
        {heading}
        {saved ? (
          <p role='status' className='rounded-lg bg-green-50 p-3 text-sm font-semibold text-green-800' data-testid='field-form-saved'>
            Draft saved. Finish it here or on any device.
          </p>
        ) : null}
        <FieldFormFiller
          organizationId={organizationId}
          userId={userId}
          templateId={null}
          title={version.title}
          submissionId={submission.id}
          isNew={false}
          schema={version.schema}
          initialAnswers={(submission.answers || {}) as Record<string, unknown>}
          rowVersion={Number(submission.row_version)}
          serverUpdatedAt={submission.updated_at}
          locations={withCurrent(placement.locations, submission.location_id, 'Current location')}
          divisions={withCurrent(placement.divisions, submission.division_id, 'Current division')}
          initialLocationId={submission.location_id}
          initialDivisionId={submission.division_id}
          defaultSignerName={names[userId] || session.user.email || ''}
          assignmentId={null}
        />
      </div>
    )
  }

  const waiting = status === 'pending_signature' ? missingDeferredSignatures(version.schema.fields, (submission.answers || {}) as Record<string, unknown>) : []

  return (
    <div className='flex flex-col gap-4'>
      {heading}
      {sent ? (
        <p role='status' className='rounded-lg bg-green-50 p-4 font-semibold text-green-800' data-testid='field-form-sent'>
          {status === 'pending_signature' ? `Sent as ${submission.submission_number}. It now needs a signature.` : `Sent as ${submission.submission_number}. Thank you.`}
        </p>
      ) : null}
      {waiting.length ? (
        <p className='rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900' data-testid='field-submission-waiting'>
          Waiting for: {waiting.map(field => field.label).join(', ')}. The signer signs on the full site or by the link they&apos;re sent.
        </p>
      ) : null}
      <div className='bg-backgroundPaper border-divider rounded-lg border p-4'>
        <FormRenderer schema={version.schema} answers={(submission.answers || {}) as Record<string, unknown>} readOnly />
      </div>
      <div className='flex flex-col gap-2 sm:flex-row'>
        <Link href={FIELD_FORMS_PATH} className='bg-primary flex min-h-12 flex-1 items-center justify-center rounded-lg px-4 font-bold text-white'>
          Back to forms
        </Link>
        {canView ? (
          <Link
            href={`/forms/submissions/${submission.id}`}
            className='border-divider bg-backgroundPaper text-textPrimary flex min-h-12 flex-1 items-center justify-center rounded-lg border px-4 font-semibold'
            data-testid='field-submission-full-site'
          >
            Open on the full site
          </Link>
        ) : null}
      </div>
    </div>
  )
}

export default FieldSubmission
