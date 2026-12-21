import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { TbPhoneCall } from 'react-icons/tb'

import { FieldEmpty, FieldScreenHeader, FieldSection } from '@/components/field/ops/FieldBits'
import { fieldPage } from '@/lib/forgeField'
import { loadPlan, teamMembers } from '@/lib/forgeEmergency'
import { planKindLabel } from '@/lib/forgeEmergencyRules'
import { isFieldId, PROCEDURE_GROUPS, procedureGroup, telHref } from '@/lib/forgeFieldOpsRules'

export const metadata: Metadata = { title: 'Emergency procedure' }

/** Field slice F6: one emergency plan, scenario procedure, drill or response team, read on a phone. */
const FieldProcedure = async ({ params }: { params: Promise<{ id: string }> }) => {
  const session = await fieldPage()
  const { id } = await params

  if (!isFieldId(id) || !session.view.permissions.has('emergency_management.view') || !session.view.moduleRoutes.has('/emergency')) notFound()

  const plan = await loadPlan({ organizationId: session.organizationId, userId: session.userId, access: session.access, id })

  if (!plan || plan.archived_at) notFound()

  const members = plan.kind === 'team' ? await teamMembers(plan.id) : []
  const group = PROCEDURE_GROUPS.find(item => item.key === procedureGroup(plan))

  return (
    <div className='flex flex-col gap-6' data-testid='field-procedure'>
      <FieldScreenHeader
        title={plan.title}
        back={{ href: '/field/emergency', label: 'Emergency' }}
        description={[group?.label || planKindLabel(plan.kind), plan.locations?.name || 'Company-wide', plan.kind === 'drill' ? plan.event_date : null].filter(Boolean).join(' · ')}
      />
      {plan.summary ? <p className='text-textPrimary text-base font-semibold'>{plan.summary}</p> : null}
      {plan.body ? (
        <FieldSection title={plan.kind === 'drill' ? 'Drill plan' : plan.kind === 'team' ? 'Duties' : 'What to do'}>
          <div className='bg-backgroundPaper border-divider text-textPrimary whitespace-pre-line rounded-lg border p-4 text-base leading-relaxed' data-field-procedure-body>
            {plan.body}
          </div>
        </FieldSection>
      ) : null}
      {plan.kind === 'team' ? (
        <FieldSection title='Team members'>
          {members.length ? (
            <ul className='flex flex-col gap-2' data-field-team>
              {members.map((member: { personnelId: string; name: string; role: string | null; jobTitle: string | null; phone: string | null }) => (
                <li key={member.personnelId} className='bg-backgroundPaper border-divider flex min-h-14 items-center gap-3 rounded-lg border px-4 py-2'>
                  <span className='min-w-0 flex-1'>
                    <span className='text-textPrimary block font-semibold'>{member.name}</span>
                    <span className='text-textSecondary block text-sm'>{[member.role, member.jobTitle].filter(Boolean).join(' · ')}</span>
                  </span>
                  {member.phone ? (
                    <a href={telHref(member.phone)} className='text-primary inline-flex min-h-11 items-center gap-1 font-bold' aria-label={`Call ${member.name}`}>
                      <TbPhoneCall aria-hidden className='text-xl' />
                      {member.phone}
                    </a>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : (
            <FieldEmpty>Nobody is on this team yet.</FieldEmpty>
          )}
        </FieldSection>
      ) : null}
      {!plan.body && plan.kind !== 'team' ? <FieldEmpty>This procedure has no written steps yet.</FieldEmpty> : null}
    </div>
  )
}

export default FieldProcedure
