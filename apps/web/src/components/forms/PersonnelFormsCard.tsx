import Link from 'next/link'
import { createServiceRoleClient } from '@repo/supabase/server'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@repo/ui/components/ui/card'

import { formSubmissionScopeFilter } from '@/lib/forgeFormAccess'
import { KIOSK_SOURCE_SYSTEM, SCAN_SOURCE_SYSTEM } from '@/lib/forgeFormKiosk'
import { FORM_SUBMISSION_STATUS_LABELS, type FormSubmissionStatus } from '@/lib/forgeFormRules'

const usDate = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString('en-US') : '—')

const STATUS_CLASS: Record<string, string> = {
  submitted: 'text-success',
  pending_signature: 'text-warning font-semibold',
  draft: 'text-textSecondary'
}

/**
 * The person's file of forms: every non-archived submission whose subject is this person (policy
 * acknowledgments signed at the employee kiosk, and forms filled about them in the app), within the viewer's
 * Forms View scope.
 */
const PersonnelFormsCard = async ({
  organizationId,
  userId,
  scope,
  personnelId
}: {
  organizationId: string
  userId: string
  scope: string | null
  personnelId: string
}) => {
  const supabase = createServiceRoleClient() as any

  let query = supabase
    .from('forge_form_submissions')
    .select('id, submission_number, title, status, submitted_at, created_at, source_system, forge_form_templates(title), forge_form_template_versions(version)')
    .eq('organization_id', organizationId)
    .eq('subject_personnel_id', personnelId)
    .neq('status', 'archived')

  const scopeFilter = await formSubmissionScopeFilter({ organizationId, userId, scope })

  if (scopeFilter) query = query.or(scopeFilter)

  const { data } = await query.order('created_at', { ascending: false }).limit(200)
  const rows = (data || []) as any[]

  return (
    <Card data-testid='personnel-forms'>
      <CardHeader>
        <CardTitle>Forms &amp; Acknowledgments</CardTitle>
        <CardDescription>
          {rows.length} form{rows.length === 1 ? '' : 's'} on file, including policies signed at the employee kiosk.
        </CardDescription>
      </CardHeader>
      <CardContent className='text-sm'>
        {rows.length ? (
          <ul className='flex flex-col divide-y'>
            {rows.map(row => (
              <li key={row.id} className='flex flex-wrap items-center justify-between gap-2 py-2'>
                <div className='min-w-0'>
                  <Link href={`/forms/submissions/${row.id}`} className='text-primary font-medium hover:underline'>
                    {row.forge_form_templates?.title || row.title}
                  </Link>
                  <div className='text-textSecondary text-xs'>
                    {row.submission_number}
                    {row.forge_form_template_versions?.version ? ` · version ${row.forge_form_template_versions.version}` : ''}
                    {row.source_system === KIOSK_SOURCE_SYSTEM ? ' · signed at the employee kiosk' : ''}
                    {row.source_system === SCAN_SOURCE_SYSTEM ? ' · signed from its QR code' : ''}
                  </div>
                </div>
                <div className='text-right'>
                  <div className={STATUS_CLASS[row.status] || ''}>{FORM_SUBMISSION_STATUS_LABELS[row.status as FormSubmissionStatus] || row.status}</div>
                  <div className='text-textSecondary text-xs'>{usDate(row.submitted_at || row.created_at)}</div>
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <p className='text-textSecondary'>No forms on file for this person yet.</p>
        )}
      </CardContent>
    </Card>
  )
}

export default PersonnelFormsCard
