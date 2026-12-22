import type { Metadata } from 'next'
import Link from 'next/link'
import { TbChevronRight } from 'react-icons/tb'

import { FieldCompanySwitch, FieldSignOut } from '@/components/field/FieldMeControls'
import FieldPushSwitch from '@/components/field/FieldPushSwitch'
import { FIELD_UNSENT_PATH } from '@/lib/fieldOffline/rules'
import { fieldPage, loadMyWork } from '@/lib/forgeField'
import { currentCertifications, type CertificationState } from '@/lib/forgeFieldRules'
import { getMyTraining } from '@/lib/forgeTraining'
import { pushKeys } from '@/lib/forgeWebPush'

export const metadata: Metadata = { title: 'Me' }

const STATE_LABELS: Record<CertificationState, { text: string; tone: string }> = {
  expired: { text: 'Expired', tone: 'text-red-600' },
  expiring: { text: 'Expiring soon', tone: 'text-amber-600' },
  valid: { text: 'Current', tone: 'text-green-700' },
  no_expiry: { text: 'No expiry', tone: 'text-textSecondary' }
}

const formatDay = (iso: string | null) => (iso ? new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }) : '')

/** Field slice F1: Me. Who you are, your training and certifications, company, and the way back to the full site. */
const FieldMe = async () => {
  const session = await fieldPage()
  const user = session.user as any
  const name = user.user_metadata?.full_name || user.user_metadata?.name || user.email || 'You'
  const showTraining = session.view.moduleRoutes.has('/my-training')
  const [training, work] = await Promise.all([showTraining ? getMyTraining({ organizationId: session.organizationId, userId: session.userId }) : Promise.resolve(null), loadMyWork(session)])
  const certifications = training ? currentCertifications(training.completions as any[], session.todayIso) : []
  const trainingDue = work.items.filter(item => item.kind === 'training').length
  const row = 'bg-backgroundPaper border-divider hover:bg-actionHover flex min-h-14 items-center gap-3 border-b px-4 py-3 last:border-b-0'

  return (
    <div className='flex flex-col gap-6'>
      <section>
        <h1 className='text-textPrimary text-2xl font-extrabold' data-testid='field-me-name'>
          {name}
        </h1>
        <p className='text-textSecondary text-sm'>
          {training?.personnel?.employee_number ? `Employee # ${training.personnel.employee_number} · ` : ''}
          {session.organizationName}
        </p>
      </section>

      {showTraining ? (
        <section aria-labelledby='me-training'>
          <h2 id='me-training' className='text-textPrimary mb-2 text-lg font-bold'>
            Training
          </h2>
          <div className='border-divider overflow-hidden rounded-lg border'>
            <Link href='/field/training' className={row}>
              <span className='text-textPrimary flex-1 font-semibold'>Assigned to me</span>
              <span className='text-textSecondary text-sm'>{trainingDue} open</span>
              <TbChevronRight className='text-textSecondary text-xl' aria-hidden />
            </Link>
            {certifications.length ? (
              certifications.map(cert => (
                <div key={cert.id} className={row} data-certification={cert.state}>
                  <div className='min-w-0 flex-1'>
                    <p className='text-textPrimary truncate font-semibold'>{cert.title}</p>
                    <p className='text-textSecondary text-sm'>
                      <span className={'font-semibold ' + STATE_LABELS[cert.state].tone}>{STATE_LABELS[cert.state].text}</span>
                      {cert.expires ? ` · ${cert.state === 'expired' ? 'expired' : 'until'} ${formatDay(cert.expires)}` : cert.completed ? ` · completed ${formatDay(cert.completed)}` : ''}
                    </p>
                  </div>
                </div>
              ))
            ) : (
              <p className='bg-backgroundPaper text-textSecondary px-4 py-3 text-sm'>No completed training on file yet.</p>
            )}
          </div>
        </section>
      ) : null}

      <section aria-labelledby='me-settings' className='flex flex-col gap-3'>
        <h2 id='me-settings' className='text-textPrimary text-lg font-bold'>
          Settings
        </h2>
        <FieldCompanySwitch organizations={session.organizations.map(org => ({ id: org.id, name: org.name }))} activeId={session.organizationId} />
        <p className='text-textSecondary text-sm'>Choose which location&apos;s work you see with the location at the top of the screen.</p>
        <FieldPushSwitch
          organizationId={session.organizationId}
          userId={session.userId}
          companyName={session.organizations.length > 1 ? session.organizationName : null}
          publicKey={pushKeys()?.publicKey || null}
        />
        <div className='border-divider overflow-hidden rounded-lg border'>
          <Link href='/field/me/records' className={row} data-testid='field-my-records'>
            <span className='text-textPrimary flex-1 font-semibold'>My records</span>
            <TbChevronRight className='text-textSecondary text-xl' aria-hidden />
          </Link>
          <Link href={FIELD_UNSENT_PATH} className={row} data-testid='field-offline-link'>
            <span className='text-textPrimary flex-1 font-semibold'>Offline and unsent work</span>
            <TbChevronRight className='text-textSecondary text-xl' aria-hidden />
          </Link>
          <Link href='/my-profile' className={row}>
            <span className='text-textPrimary flex-1 font-semibold'>My profile and password</span>
            <TbChevronRight className='text-textSecondary text-xl' aria-hidden />
          </Link>
          <Link href='/dashboard' className={row} data-testid='field-full-site'>
            <span className='text-textPrimary flex-1 font-semibold'>Open the full site</span>
            <TbChevronRight className='text-textSecondary text-xl' aria-hidden />
          </Link>
        </div>
        <p className='text-textSecondary text-sm'>
          To keep the Field app on your phone&apos;s home screen: in Safari, tap Share then Add to Home Screen; in Chrome, open the menu and tap Install app or Add to Home screen.
        </p>
        <FieldSignOut userId={session.userId} />
      </section>
    </div>
  )
}

export default FieldMe
