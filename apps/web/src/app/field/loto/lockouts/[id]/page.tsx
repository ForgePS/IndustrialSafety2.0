import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { TbChevronLeft } from 'react-icons/tb'

import LockoutRunner from '@/app/(back)/loto/lockouts/LockoutRunner'
import OnlineOnly from '@/components/field/offline/OnlineOnly'
import { fieldPage } from '@/lib/forgeField'
import { fieldGrant, requireFieldModule } from '@/lib/forgeFieldSafety'
import { getLockHolderOptions, getLockoutDetail, getUserNames, lotoProcedureWithinScope } from '@/lib/forgeLoto'
import { LOCKOUT_STATUS_LABELS, LOTO_DEFAULT_RESTORATION_CHECK, isOpenLockout, type LockoutStatus } from '@/lib/forgeLotoRules'

export const metadata: Metadata = { title: 'Lockout' }

/**
 * Field slice F4: run a lockout on a phone. The S4 lockout runner (locks, steps, verify, return to service, cancel)
 * with the same checks as the desktop page: loto.view to see it, loto.execute in scope to act on it. The S4
 * database functions enforce the rules (authorized holders, removal note, every lock off before return to service).
 */
const FieldLockout = async ({ params }: { params: Promise<{ id: string }> }) => {
  const session = await fieldPage()
  const grant = requireFieldModule(session, '/loto', ['loto.view'])
  const { id } = await params
  const { organizationId, userId } = session
  const lockout = await getLockoutDetail({ organizationId, lockoutId: id })

  if (!lockout) notFound()

  const procedureRef = { organization_id: organizationId, asset_id: lockout.asset_id }

  if (!(await lotoProcedureWithinScope({ organizationId, userId, scope: grant.scope, procedure: procedureRef }))) notFound()

  const executeGrant = fieldGrant(session, 'loto.execute')
  const canExecute = executeGrant ? await lotoProcedureWithinScope({ organizationId, userId, scope: executeGrant.scope, procedure: procedureRef }) : false
  const open = isOpenLockout(lockout.status)

  const [holders, names] = await Promise.all([
    canExecute && open && executeGrant ? getLockHolderOptions({ organizationId, userId, permission: executeGrant }) : Promise.resolve({ options: [], trainingRequired: null }),
    getUserNames({
      organizationId,
      userIds: [
        lockout.started_by,
        lockout.verified_by,
        lockout.completed_by,
        lockout.canceled_by,
        ...(lockout.forge_loto_application_locks || []).flatMap((lock: any) => [lock.applied_by, lock.removed_by])
      ]
    })
  ])

  const snapshot = lockout.procedure_snapshot || null
  const restorationChecks = snapshot?.restoration_checks?.length ? snapshot.restoration_checks : [LOTO_DEFAULT_RESTORATION_CHECK]

  return (
    <div className='flex flex-col gap-4' data-field-lockout-page>
      <div>
        <Link href={`/field/loto/${lockout.procedure_id}`} className='text-primary inline-flex min-h-11 items-center gap-1 text-sm font-semibold'>
          <TbChevronLeft aria-hidden /> Procedure
        </Link>
        <h1 className='text-textPrimary text-2xl font-extrabold'>{lockout.forge_assets?.name || 'Lockout'}</h1>
        <p className='text-textSecondary text-sm'>
          {[lockout.lockout_number, LOCKOUT_STATUS_LABELS[lockout.status as LockoutStatus] || lockout.status, lockout.forge_assets?.asset_number, lockout.forge_assets?.locations?.name].filter(Boolean).join(' · ')}
        </p>
        {!canExecute && open ? <p className='text-textSecondary mt-2 text-sm'>You can follow this lockout. Applying and removing locks needs LOTO execute permission.</p> : null}
      </div>
      <OnlineOnly reason='loto'>
        <LockoutRunner
          lockout={{
            id: lockout.id,
            status: lockout.status,
            workDescription: lockout.work_description,
            affectedEmployees: lockout.affected_employees,
            tryStartRequired: lockout.try_start_required,
            tryStartCompleted: lockout.try_start_completed,
            zeroEnergyConfirmed: lockout.zero_energy_confirmed,
            stepChecks: lockout.step_checks || {},
            restorationChecksDone: lockout.restoration_checks_done || [],
            verificationNotes: lockout.verification_notes,
            notes: lockout.notes,
            cancelReason: lockout.cancel_reason,
            startedAt: lockout.started_at,
            startedBy: names[lockout.started_by] || null,
            verifiedAt: lockout.verified_at,
            verifiedBy: names[lockout.verified_by] || null,
            closedAt: lockout.completed_at || lockout.canceled_at,
            closedBy: names[lockout.completed_by || lockout.canceled_by] || null
          }}
          snapshot={{ procedure: snapshot?.procedure || null, energySources: snapshot?.energy_sources || [], steps: snapshot?.steps || [], restorationChecks }}
          locks={(lockout.forge_loto_application_locks || []).map((lock: any) => ({
            id: lock.id,
            holderName: lock.holder_name,
            lockTagId: lock.lock_tag_id,
            appliedAt: lock.applied_at,
            appliedBy: names[lock.applied_by] || null,
            removedAt: lock.removed_at,
            removedBy: names[lock.removed_by] || null,
            removalNote: lock.removal_note
          }))}
          canExecute={Boolean(canExecute)}
          canCreateCapa={Boolean(fieldGrant(session, 'corrective_actions.create'))}
          personnel={holders.options}
          trainingRequired={holders.trainingRequired}
        />
      </OnlineOnly>
    </div>
  )
}

export default FieldLockout
