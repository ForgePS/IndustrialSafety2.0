import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { TbAlertTriangle, TbChevronLeft } from 'react-icons/tb'

import FieldSignBlock from '@/components/field/FieldSignBlock'
import FieldStopWork from '@/components/field/FieldStopWork'
import { FieldEntryLog, FieldGasTestForm, FieldPermitSteps } from '@/components/field/FieldPermitControls'
import { detailRows } from '@/components/permits/PermitDetails'
import { formatWhen, timeLeftLabel } from '@/components/permits/format'
import { fieldPage } from '@/lib/forgeField'
import { loadFieldPermit, requireFieldModule } from '@/lib/forgeFieldSafety'
import { fieldPermitActions } from '@/lib/forgeFieldSafetyRules'
import { closeBlockers, gasTestProblem, minutesLeft, needsGasTest, PERMIT_ROLE_LABELS, PERMIT_STATUS_LABELS, PERMIT_TYPE_INFO, permitPath, personLabel, type PermitStatus, type PermitType } from '@/lib/forgePermitRules'

export const metadata: Metadata = { title: 'Permit' }

const num = (value: unknown) => (value === null || value === undefined ? '—' : String(Number(value)))

/**
 * Field slice F4: one work permit at the job. Status and time left, the work, the people and who has signed, gas
 * tests, the confined space entry log, and what the person may do here: sign, stop work, record a gas test, sign
 * entrants in and out, and (for approvers) approve, issue, resume, mark work complete and close. Everything else
 * (people, checklist, links) stays on the full site, linked at the bottom.
 */
const FieldPermit = async ({ params }: { params: Promise<{ id: string }> }) => {
  const session = await fieldPage()

  requireFieldModule(session, '/permits', ['permits.view', 'permits.request', 'permits.approve', 'permits.manage'])

  const { id } = await params
  const data = await loadFieldPermit(session, id)

  if (!data) notFound()

  const { permit, bundle } = data
  const type = permit.permit_type as PermitType
  const timeZone = bundle.timeZone
  const now = new Date()
  const actions = fieldPermitActions(permit, data.rightsHere, session.userId, bundle.settings, { onPermit: data.me.rows.length > 0, signed: Boolean(data.signedAt) }, bundle.inside.length, now)
  const left = minutesLeft(permit, now)
  const current = bundle.people.filter(person => !person.removed_at)
  const nameOf = (person: (typeof bundle.people)[number]) => personLabel(person, bundle.names.personnel, bundle.names.workers)
  const insideByPerson = new Map(bundle.inside.map((entry: any) => [entry.person_id, entry.entered_at as string]))
  const gasProblem = needsGasTest(permit) ? gasTestProblem(permit, bundle.gasTests, bundle.settings, permit.suspended_at && permit.status === 'suspended' ? permit.suspended_at : null, now) : null
  const blockers = ['active', 'suspended'].includes(permit.status) ? closeBlockers(permit, bundle.settings, bundle.inside.length, now) : []
  const lelMax = type === 'hot_work' ? bundle.settings.hot_work_lel_max : bundle.settings.lel_max
  const limits = `O₂ ${bundle.settings.o2_min}–${bundle.settings.o2_max}%, LEL under ${lelMax}%, H₂S under ${bundle.settings.h2s_max} ppm, CO under ${bundle.settings.co_max} ppm`

  const entrants = type === 'confined_space'
    ? current.filter(person => person.role === 'entrant').map(person => ({ id: person.id, name: nameOf(person), inside: insideByPerson.has(person.id), since: insideByPerson.has(person.id) ? formatWhen(insideByPerson.get(person.id)!, timeZone) : null }))
    : []

  return (
    <div className='flex flex-col gap-6' data-field-permit-page={permit.permit_number}>
      <div>
        <Link href='/field/permits' className='text-primary inline-flex min-h-11 items-center gap-1 text-sm font-semibold'>
          <TbChevronLeft aria-hidden /> Permits
        </Link>
        <p className='text-textSecondary text-xs font-semibold uppercase tracking-wide'>{PERMIT_TYPE_INFO[type].label} permit</p>
        <h1 className='text-textPrimary text-2xl font-extrabold'>
          {permit.permit_number}: {permit.title}
        </h1>
        <p className='text-textSecondary text-sm'>{[permit.work_area, data.locationName, data.space ? `${data.space.space_code ? data.space.space_code + ' ' : ''}${data.space.name}` : null].filter(Boolean).join(' · ')}</p>
        <p className='mt-2 flex flex-wrap items-center gap-2 text-sm'>
          <span className={'rounded px-2 py-0.5 font-bold ' + (permit.status === 'active' ? 'bg-green-600 text-white' : permit.status === 'suspended' ? 'bg-red-600 text-white' : 'bg-slate-200 text-slate-900')} data-testid='field-permit-status'>
            {PERMIT_STATUS_LABELS[permit.status as PermitStatus] || permit.status}
          </span>
          <span className='text-textSecondary'>
            {formatWhen(permit.valid_from, timeZone)} – {formatWhen(permit.valid_until, timeZone)}
          </span>
          {left !== null ? <span className={left < 60 ? 'font-semibold text-red-700' : 'text-textSecondary'}>{timeLeftLabel(left)}</span> : null}
        </p>
      </div>

      {permit.status === 'suspended' ? (
        <p role='alert' className='flex items-start gap-3 rounded-lg bg-red-600 p-4 font-semibold text-white' data-testid='field-permit-suspended'>
          <TbAlertTriangle className='mt-0.5 shrink-0 text-2xl' aria-hidden />
          <span>Work is stopped{permit.suspend_reason ? `: ${permit.suspend_reason}` : '.'} {type === 'confined_space' ? 'Everyone out of the space.' : ''}</span>
        </p>
      ) : null}

      {actions.stopWork ? <FieldStopWork kind='permit' id={permit.id} /> : null}

      <section className='bg-backgroundPaper border-divider rounded-lg border p-3 text-sm'>
        <p className='text-textPrimary whitespace-pre-wrap'>{permit.work_description}</p>
        <dl className='mt-2 grid grid-cols-1 gap-x-4 gap-y-1 sm:grid-cols-2'>
          {detailRows(type, permit.details || {}).map(row => (
            <div key={row.label}>
              <dt className='text-textSecondary text-xs'>{row.label}</dt>
              <dd className='text-textPrimary whitespace-pre-wrap'>{row.value}</dd>
            </div>
          ))}
        </dl>
      </section>

      <section aria-labelledby='field-permit-people'>
        <h2 id='field-permit-people' className='text-textPrimary mb-2 text-lg font-bold'>
          People
        </h2>
        <ul className='flex flex-col gap-1 text-sm'>
          {current.map(person => {
            const signedAt = person.personnel_id ? data.signedPersonnel.get(person.personnel_id) : null

            return (
              <li key={person.id} className='border-divider flex min-h-11 items-center justify-between gap-3 border-b' data-field-permit-person={nameOf(person)}>
                <span className='text-textPrimary font-semibold'>
                  {nameOf(person)}
                  {data.me.rows.some(row => row.id === person.id) ? ' (you)' : ''}
                  <span className='text-textSecondary font-normal'> · {PERMIT_ROLE_LABELS[person.role] || person.role}</span>
                </span>
                <span className={signedAt ? 'text-green-800' : 'text-textSecondary'}>{signedAt ? 'Signed' : person.personnel_id ? 'Not signed' : ''}</span>
              </li>
            )
          })}
        </ul>
      </section>

      {actions.sign ? (
        <section aria-labelledby='field-permit-sign' className='bg-backgroundPaper border-divider flex flex-col gap-3 rounded-lg border p-4'>
          <h2 id='field-permit-sign' className='text-textPrimary text-lg font-bold'>
            Sign the permit
          </h2>
          <FieldSignBlock
            kind='permit'
            id={permit.id}
            statement={`I am on this permit as ${data.me.roles.map(role => PERMIT_ROLE_LABELS[role] || role).join(' and ')}. I have read its conditions and hazards and will stop work if they change.`}
          />
        </section>
      ) : data.signedAt ? (
        <div className='rounded-lg border border-green-600/40 bg-green-50 p-4 text-sm' data-testid='field-permit-signed'>
          <p className='font-semibold text-green-800'>You signed this permit on {formatWhen(data.signedAt, timeZone)}.</p>
          {data.signatureImage ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={data.signatureImage} alt='Your signature' className='mt-2 h-16 rounded border bg-white' />
          ) : null}
        </div>
      ) : null}

      {needsGasTest(permit) || bundle.gasTests.length ? (
        <section aria-labelledby='field-permit-gas' className='flex flex-col gap-3'>
          <h2 id='field-permit-gas' className='text-textPrimary text-lg font-bold'>
            Gas tests
          </h2>
          {gasProblem && ['approved', 'active', 'suspended'].includes(permit.status) ? <p className='rounded-md bg-amber-50 p-3 text-sm font-semibold text-amber-900'>{gasProblem}</p> : null}
          {bundle.gasTests.length ? (
            <ul className='flex flex-col gap-2 text-sm'>
              {bundle.gasTests.slice(0, 5).map((row: any) => (
                <li key={row.id} className={'rounded-md border p-2 ' + (row.passed ? 'border-green-600/40' : 'border-red-600/60 bg-red-50')} data-field-gas-test={row.passed ? 'pass' : 'fail'}>
                  <p className='font-semibold'>
                    {row.passed ? 'Pass' : 'Fail'} · {formatWhen(row.tested_at, timeZone)} · {bundle.users.get(row.tested_by) || ''}
                  </p>
                  <p>
                    O₂ {num(row.o2_pct)}% · LEL {num(row.lel_pct)}% · H₂S {num(row.h2s_ppm)} ppm · CO {num(row.co_ppm)} ppm
                  </p>
                  {!row.passed && Array.isArray(row.problems) && row.problems.length ? <p className='text-red-800'>{row.problems.join('; ')}</p> : null}
                </li>
              ))}
            </ul>
          ) : (
            <p className='text-textSecondary text-sm'>No gas tests yet.</p>
          )}
          {actions.recordGasTest ? <FieldGasTestForm permitId={permit.id} limits={limits} /> : null}
        </section>
      ) : null}

      {type === 'confined_space' && entrants.length ? (
        <section aria-labelledby='field-permit-entry'>
          <h2 id='field-permit-entry' className='text-textPrimary mb-2 text-lg font-bold'>
            Entry log ({bundle.inside.length} inside)
          </h2>
          <FieldEntryLog permitId={permit.id} entrants={entrants} canSignIn={actions.signIn} canSignOut={actions.signOut} />
        </section>
      ) : null}

      <FieldPermitSteps permitId={permit.id} steps={{ approve: actions.approve, issue: actions.issue, resume: actions.resume, completeWork: actions.completeWork, close: actions.close }} />
      {blockers.length && (data.rightsHere.approve || actions.close) ? (
        <ul className='text-textSecondary list-disc pl-5 text-xs'>
          {blockers.map(item => (
            <li key={item}>{item}</li>
          ))}
        </ul>
      ) : null}

      <Link href={permitPath(type, permit.id)} className='text-primary min-h-11 text-sm font-semibold leading-[2.75rem]'>
        Open on the full site (people, checklist, history)
      </Link>
    </div>
  )
}

export default FieldPermit
