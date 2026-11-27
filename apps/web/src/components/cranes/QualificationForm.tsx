'use client'

import { useMemo, useState, useTransition } from 'react'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { toast } from '@repo/ui/utils/toast'

import { qualifyCrew } from '@/app/(back)/cranes/crew/actions'
import type { CraneGroup, CraneSettings, CrewRole } from '@/lib/forgeCraneRules'
import { BASIS_LABELS, CERTIFYING_BODIES, CRANE_GROUP_LABELS, CRANE_TYPES, craneGroup, defaultExpiry, formatDate, needsCertification, qualificationProblems, ROLE_LABELS } from '@/lib/forgeCraneRules'

const field = 'bg-background w-full rounded-md border px-3 py-2 text-sm'

export type QualifyPerson = { id: string; name: string; employeeNumber: string | null; qualifications: Record<string, string> }

export type QualifyValues = {
  personnelId: string
  role: string
  craneTypes: string[]
  basis: string
  certifyingBody: string
  certificateNumber: string
  issuedOn: string
  expiresOn: string
  evaluatedOn: string
  evaluatorPersonnelId: string
  evaluatorName: string
  notes: string
  restrictions: string
}

const GROUPS: CraneGroup[] = ['overhead', 'mobile', 'tower', 'other']

/**
 * Port slice 20: qualify a crane operator, rigger or signal person, or renew a qualification (person and role fixed).
 * Certification needs the body, number, issue and expiry dates; an employer qualification needs the evaluation (date and
 * evaluator) and expires by default after the company's period. Operators always need the employer's evaluation, and
 * mobile and tower crane operators need a certification (OSHA 1926.1427). The same rules run again on the server and in
 * the database.
 */
const QualificationForm = ({
  people,
  evaluators,
  initial,
  settings,
  today,
  fixedPerson
}: {
  people: QualifyPerson[]
  evaluators: { id: string; name: string }[]
  initial: QualifyValues
  settings: CraneSettings
  today: string
  fixedPerson?: boolean
}) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [values, setValues] = useState<QualifyValues>(initial)
  const [tried, setTried] = useState(false)
  const set = (key: keyof QualifyValues) => (event: { target: { value: string } }) => setValues(current => ({ ...current, [key]: event.target.value }))

  const person = people.find(item => item.id === values.personnelId) || null
  const existing = !fixedPerson && person && values.role ? person.qualifications[values.role] || null : null
  const evaluatorName = values.evaluatorPersonnelId ? evaluators.find(item => item.id === values.evaluatorPersonnelId)?.name || '' : values.evaluatorName
  const isOperator = values.role === 'operator'
  const certNeeded = isOperator && needsCertification(values.craneTypes)
  const showCertification = values.basis === 'certification'
  const showEvaluation = isOperator || values.basis === 'employer'

  const input = useMemo(
    () => ({
      personnel_id: values.personnelId,
      role: values.role,
      crane_types: isOperator ? values.craneTypes : [],
      basis: values.basis,
      certifying_body: showCertification ? values.certifyingBody : null,
      certificate_number: showCertification ? values.certificateNumber : null,
      issued_on: showCertification ? values.issuedOn || null : null,
      expires_on: values.expiresOn || null,
      evaluated_on: showEvaluation ? values.evaluatedOn || null : null,
      evaluator_name: showEvaluation ? evaluatorName : null,
      evaluator_personnel_id: showEvaluation ? values.evaluatorPersonnelId || null : null
    }),
    [values, evaluatorName, isOperator, showCertification, showEvaluation]
  )

  const problems = useMemo(() => qualificationProblems(input, settings, today), [input, settings, today])
  const computedExpiry = values.basis === 'employer' ? values.expiresOn || defaultExpiry(input, settings) : values.expiresOn || null

  const toggleType = (value: string, on: boolean) =>
    setValues(current => ({ ...current, craneTypes: on ? [...new Set([...current.craneTypes, value])] : current.craneTypes.filter(item => item !== value) }))

  return (
    <form
      className='flex max-w-3xl flex-col gap-6'
      data-qualify-form
      noValidate
      onSubmit={event => {
        event.preventDefault()
        setTried(true)
        if (existing) return void toast('error', 'This person already has this qualification. Renew it on their page.')
        if (problems.length) return void toast('error', problems[0])
        startTransition(async () => {
          const result = await qualifyCrew({
            ...values,
            craneTypes: isOperator ? values.craneTypes : [],
            evaluatorName,
            evaluatedOn: showEvaluation ? values.evaluatedOn : '',
            evaluatorPersonnelId: showEvaluation ? values.evaluatorPersonnelId : ''
          })

          if (result.error) return void toast('error', result.error)
          toast('success', result.message || 'Saved.')
          router.push(`/cranes/crew/${result.id}`)
        })
      }}
    >
      <fieldset disabled={pending} className='flex flex-col gap-4'>
        <legend className='mb-2 text-lg font-semibold'>Person and role</legend>
        <div className='grid gap-4 md:grid-cols-2'>
          <label className='flex flex-col gap-1 text-sm font-medium'>
            Person
            <select name='personnelId' value={values.personnelId} onChange={set('personnelId')} className={field} disabled={fixedPerson}>
              <option value=''>Choose a person</option>
              {people.map(item => (
                <option key={item.id} value={item.id}>
                  {item.name}
                  {item.employeeNumber ? ` (${item.employeeNumber})` : ''}
                </option>
              ))}
            </select>
          </label>
          <label className='flex flex-col gap-1 text-sm font-medium'>
            Role
            <select name='role' value={values.role} onChange={set('role')} className={field} disabled={fixedPerson}>
              <option value=''>Choose a role</option>
              {(Object.keys(ROLE_LABELS) as CrewRole[]).map(role => (
                <option key={role} value={role}>
                  {ROLE_LABELS[role]}
                </option>
              ))}
            </select>
          </label>
        </div>
        {existing ? (
          <p className='border-warning text-warning rounded-md border p-3 text-sm' data-already-qualified>
            {person?.name} already has a {ROLE_LABELS[values.role as CrewRole].toLowerCase()} qualification.{' '}
            <Link href={`/cranes/crew/${existing}`} className='text-primary font-medium hover:underline'>
              Open it
            </Link>{' '}
            to renew it.
          </p>
        ) : null}
      </fieldset>

      {isOperator ? (
        <fieldset disabled={pending} className='flex flex-col gap-3' data-crane-types>
          <legend className='mb-2 text-lg font-semibold'>Crane types</legend>
          <p className='text-textSecondary text-sm'>Qualify only the types the person was certified or evaluated on.</p>
          {GROUPS.map(group => {
            const types = Object.keys(CRANE_TYPES).filter(type => craneGroup(type) === group)

            return (
              <div key={group} className='flex flex-col gap-1' data-crane-group={group}>
                <p className='text-sm font-semibold'>{CRANE_GROUP_LABELS[group]}</p>
                <div className='grid gap-1 sm:grid-cols-2'>
                  {types.map(type => (
                    <label key={type} className='flex items-center gap-2 text-sm'>
                      <input type='checkbox' name='craneTypes' value={type} checked={values.craneTypes.includes(type)} onChange={event => toggleType(type, event.target.checked)} />
                      {CRANE_TYPES[type]}
                    </label>
                  ))}
                </div>
              </div>
            )
          })}
          {certNeeded ? (
            <p className='text-sm font-medium' data-cert-needed>
              Mobile and tower crane operators need a certification from an accredited body (OSHA 1926.1427), plus the employer&apos;s evaluation.
            </p>
          ) : null}
        </fieldset>
      ) : null}

      <fieldset disabled={pending} className='flex flex-col gap-4'>
        <legend className='mb-2 text-lg font-semibold'>Basis</legend>
        <div className='flex flex-col gap-2'>
          {Object.entries(BASIS_LABELS).map(([value, label]) => (
            <label key={value} className='flex items-center gap-2 text-sm'>
              <input type='radio' name='basis' value={value} checked={values.basis === value} onChange={set('basis')} />
              {label}
            </label>
          ))}
        </div>
        {showCertification ? (
          <div className='grid gap-4 md:grid-cols-2' data-certification-fields>
            <label className='flex flex-col gap-1 text-sm font-medium'>
              Certifying body
              <input name='certifyingBody' list='certifying-bodies' maxLength={200} value={values.certifyingBody} onChange={set('certifyingBody')} className={field} />
              <datalist id='certifying-bodies'>
                {CERTIFYING_BODIES.map(body => (
                  <option key={body} value={body} />
                ))}
              </datalist>
            </label>
            <label className='flex flex-col gap-1 text-sm font-medium'>
              Certificate number
              <input name='certificateNumber' maxLength={100} value={values.certificateNumber} onChange={set('certificateNumber')} className={field} />
            </label>
            <label className='flex flex-col gap-1 text-sm font-medium'>
              Issued on
              <input type='date' name='issuedOn' max={today} value={values.issuedOn} onChange={set('issuedOn')} className={field} />
            </label>
            <label className='flex flex-col gap-1 text-sm font-medium'>
              Expires on
              <input type='date' name='expiresOn' value={values.expiresOn} onChange={set('expiresOn')} className={field} />
            </label>
          </div>
        ) : null}
      </fieldset>

      {showEvaluation ? (
        <fieldset disabled={pending} className='flex flex-col gap-4' data-evaluation-fields>
          <legend className='mb-2 text-lg font-semibold'>{isOperator ? "Employer's evaluation" : 'Evaluation'}</legend>
          {isOperator ? <p className='text-textSecondary text-sm'>OSHA 1926.1427(f): the employer evaluates every operator, certified or not.</p> : null}
          <div className='grid gap-4 md:grid-cols-2'>
            <label className='flex flex-col gap-1 text-sm font-medium'>
              Evaluated on
              <input type='date' name='evaluatedOn' max={today} value={values.evaluatedOn} onChange={set('evaluatedOn')} className={field} />
            </label>
            <label className='flex flex-col gap-1 text-sm font-medium'>
              Evaluator
              <select name='evaluatorPersonnelId' value={values.evaluatorPersonnelId} onChange={set('evaluatorPersonnelId')} className={field}>
                <option value=''>Someone else (type the name)</option>
                {evaluators.map(item => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
              </select>
            </label>
            {values.evaluatorPersonnelId ? null : (
              <label className='flex flex-col gap-1 text-sm font-medium'>
                Evaluator name
                <input name='evaluatorName' maxLength={200} value={values.evaluatorName} onChange={set('evaluatorName')} placeholder='Name and company of the evaluator' className={field} />
              </label>
            )}
            {values.basis === 'employer' ? (
              <label className='flex flex-col gap-1 text-sm font-medium'>
                Expires on (optional)
                <input type='date' name='expiresOn' value={values.expiresOn} onChange={set('expiresOn')} className={field} />
              </label>
            ) : null}
          </div>
        </fieldset>
      ) : null}

      <p className='text-sm' data-computed-expiry={computedExpiry || ''}>
        {computedExpiry ? (
          <>
            Qualification expires on <span className='font-semibold'>{formatDate(computedExpiry)}</span>
            {values.basis === 'employer' && !values.expiresOn ? ` (${settings.employer_qualification_months} months after the evaluation)` : ''}.
          </>
        ) : (
          <span className='text-textSecondary'>
            {values.basis === 'employer' ? 'Enter the evaluation date to see when the qualification expires.' : 'Enter the expiry date from the certificate.'}
          </span>
        )}
      </p>

      <fieldset disabled={pending} className='flex flex-col gap-4'>
        <label className='flex flex-col gap-1 text-sm font-medium'>
          Restrictions
          <textarea name='restrictions' rows={2} maxLength={1000} value={values.restrictions} onChange={set('restrictions')} placeholder='For example: pendant control only' className={field} />
        </label>
        <label className='flex flex-col gap-1 text-sm font-medium'>
          Notes
          <textarea name='notes' rows={3} maxLength={4000} value={values.notes} onChange={set('notes')} className={field} />
        </label>
      </fieldset>

      {tried && problems.length ? (
        <ul className='border-error text-error list-disc rounded-md border p-3 pl-8 text-sm' data-qualify-problems>
          {problems.map(problem => (
            <li key={problem}>{problem}</li>
          ))}
        </ul>
      ) : null}

      <div className='flex gap-2'>
        <Button type='submit' disabled={pending} data-qualify-submit>
          {pending ? 'Saving...' : fixedPerson ? 'Renew qualification' : 'Qualify'}
        </Button>
        <Button type='button' variant='outline' disabled={pending} onClick={() => router.back()}>
          Cancel
        </Button>
      </div>
    </form>
  )
}

export default QualificationForm
