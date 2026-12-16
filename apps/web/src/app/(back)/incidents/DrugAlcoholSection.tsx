'use client'

import { useCallback, useMemo } from 'react'
import type { Dispatch, SetStateAction } from 'react'

import Link from 'next/link'
import { TbPrinter } from 'react-icons/tb'

import { Button } from '@repo/ui/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@repo/ui/components/ui/card'
import { Input } from '@repo/ui/components/ui/input'
import { Label } from '@repo/ui/components/ui/label'
import { Textarea } from '@repo/ui/components/ui/textarea'

import { SignatureField } from './MedicalRefusalSection'
import {
  DRUG_ALCOHOL_CONSENT_INTRO,
  DRUG_ALCOHOL_CONSENT_OPTIONS,
  DRUG_ALCOHOL_CONSENT_TITLE,
  DRUG_ALCOHOL_REASON_OPTIONS,
  DRUG_ALCOHOL_SUBSTANCE_OPTIONS,
  DRUG_ALCOHOL_TEST_STATUS_OPTIONS,
  MAX_DRUG_ALCOHOL_CONSENTS,
  newDrugAlcoholConsent
} from '@/lib/forgeDrugAlcoholConsentRules'
import type { DrugAlcoholConsent, DrugAlcoholReasonId, DrugAlcoholSubstanceId, DrugAlcoholTestStatusId } from '@/lib/forgeDrugAlcoholConsentRules'

type PersonOption = { id: string; label: string }

const subheading = 'text-textPrimary mb-2 text-sm font-semibold'
const selectClass = 'border-input bg-card text-textSecondary mt-2 h-[38px] w-full rounded-md border px-3 disabled:opacity-60'

/** One employee's consent and test (1.0 DrugAlcoholIncidentForm). */
const ConsentForm = ({
  value,
  patch,
  disabled,
  personnel
}: {
  value: DrugAlcoholConsent
  patch: (partial: Partial<DrugAlcoholConsent>) => void
  disabled: boolean
  personnel: PersonOption[]
}) => {
  const fieldId = (suffix: string) => `drug-alcohol-${value.id}-${suffix}`

  // The pads call these on mount; patch applies to the latest list, so a pad never overwrites other fields.
  const setEmployeeSignature = useCallback((employeeSignature: string) => patch({ employeeSignature }), [patch])
  const setWitnessSignature = useCallback((witnessSignature: string) => patch({ witnessSignature }), [patch])

  const setEmployee = (text: string) => {
    const match = personnel.find(person => person.label === text.trim())

    patch({ employeeName: text, personnelId: match ? match.id : '' })
  }

  const toggleSubstance = (id: DrugAlcoholSubstanceId, checked: boolean) =>
    patch({
      substances: checked
        ? value.substances.includes(id) ? value.substances : [...value.substances, id]
        : value.substances.filter(item => item !== id)
    })

  return (
    <div className='flex flex-col gap-5 text-sm'>
      <div className='grid gap-4 md:grid-cols-2'>
        <div>
          <Label htmlFor={fieldId('employee')}>
            Employee <span className='text-destructive'>*</span>
          </Label>
          <Input
            id={fieldId('employee')}
            className='mt-2'
            list='drug-alcohol-personnel'
            maxLength={200}
            placeholder='Search by name or employee number, or type a name'
            value={value.employeeName}
            disabled={disabled}
            onChange={event => setEmployee(event.target.value)}
          />
          <p className='text-textSecondary mt-1 text-xs'>
            {value.personnelId ? 'Linked to the employee profile.' : 'Not linked to an employee profile.'}
          </p>
        </div>
      </div>

      <label className='flex items-start gap-2'>
        <input
          type='checkbox'
          className='mt-1'
          checked={value.testingRequired}
          disabled={disabled}
          onChange={event => patch({ testingRequired: event.target.checked })}
        />
        <span>Drug and/or alcohol testing required for this employee</span>
      </label>

      {!value.testingRequired ? (
        <p className='text-textSecondary'>
          Check the box above when post-accident or other required testing applies. Consent and test details will appear here.
        </p>
      ) : (
        <>
          <div className='grid gap-4 md:grid-cols-2'>
            <div>
              <Label htmlFor={fieldId('reason')}>
                Reason for testing <span className='text-destructive'>*</span>
              </Label>
              <select
                id={fieldId('reason')}
                className={selectClass}
                value={value.reason}
                disabled={disabled}
                onChange={event => patch({ reason: event.target.value as DrugAlcoholReasonId })}
              >
                <option value=''>Select...</option>
                {DRUG_ALCOHOL_REASON_OPTIONS.map(option => (
                  <option key={option.id} value={option.id}>
                    {option.label}
                  </option>
                ))}
              </select>
            </div>
            {value.reason === 'other' ? (
              <div>
                <Label htmlFor={fieldId('reason-other')}>Other reason</Label>
                <Input
                  id={fieldId('reason-other')}
                  className='mt-2'
                  maxLength={200}
                  value={value.reasonOther}
                  disabled={disabled}
                  onChange={event => patch({ reasonOther: event.target.value })}
                />
              </div>
            ) : null}
          </div>

          <div className='flex flex-col gap-2'>
            {DRUG_ALCOHOL_CONSENT_INTRO.map(paragraph => (
              <p key={paragraph.slice(0, 40)}>{paragraph}</p>
            ))}
          </div>

          <fieldset>
            <legend className={subheading}>
              Employee consent acknowledgments <span className='text-destructive'>*</span>
            </legend>
            <div className='flex flex-col gap-2'>
              {DRUG_ALCOHOL_CONSENT_OPTIONS.map(option => (
                <label key={option.id} className='flex items-start gap-2'>
                  <input
                    type='checkbox'
                    className='mt-1'
                    checked={value.consent[option.id]}
                    disabled={disabled}
                    onChange={event => patch({ consent: { ...value.consent, [option.id]: event.target.checked } })}
                  />
                  <span>{option.label}</span>
                </label>
              ))}
            </div>
          </fieldset>

          <div className='grid gap-4 md:grid-cols-3'>
            <div className='md:col-span-2'>
              <SignatureField
                label='Employee signature'
                value={value.employeeSignature}
                disabled={disabled}
                onChange={setEmployeeSignature}
              />
            </div>
            <div>
              <Label htmlFor={fieldId('employee-signed-at')}>Date / time</Label>
              <Input
                id={fieldId('employee-signed-at')}
                className='mt-2'
                type='datetime-local'
                value={value.employeeSignedAt.slice(0, 16)}
                disabled={disabled}
                onChange={event => patch({ employeeSignedAt: event.target.value })}
              />
            </div>
          </div>

          <div className='grid gap-4 md:grid-cols-3'>
            <div className='flex flex-col gap-3 md:col-span-2'>
              <div>
                <Label htmlFor={fieldId('witness-name')}>Witness name</Label>
                <Input
                  id={fieldId('witness-name')}
                  className='mt-2'
                  maxLength={200}
                  value={value.witnessName}
                  disabled={disabled}
                  onChange={event => patch({ witnessName: event.target.value })}
                />
              </div>
              <SignatureField
                label='Witness signature'
                value={value.witnessSignature}
                disabled={disabled}
                onChange={setWitnessSignature}
              />
            </div>
            <div>
              <Label htmlFor={fieldId('witness-signed-at')}>Witness date / time</Label>
              <Input
                id={fieldId('witness-signed-at')}
                className='mt-2'
                type='datetime-local'
                value={value.witnessSignedAt.slice(0, 16)}
                disabled={disabled}
                onChange={event => patch({ witnessSignedAt: event.target.value })}
              />
            </div>
          </div>

          <div className='flex flex-col gap-4 border-t pt-4'>
            <div className={subheading}>Test details</div>
            <fieldset>
              <legend className='text-textSecondary mb-1 text-xs'>
                Substances <span className='text-destructive'>*</span>
              </legend>
              <div className='flex flex-wrap gap-4'>
                {DRUG_ALCOHOL_SUBSTANCE_OPTIONS.map(option => (
                  <label key={option.id} className='flex items-center gap-2'>
                    <input
                      type='checkbox'
                      checked={value.substances.includes(option.id)}
                      disabled={disabled}
                      onChange={event => toggleSubstance(option.id, event.target.checked)}
                    />
                    <span>{option.label}</span>
                  </label>
                ))}
              </div>
            </fieldset>
            <div className='grid gap-4 md:grid-cols-3'>
              <div>
                <Label htmlFor={fieldId('status')}>Test status</Label>
                <select
                  id={fieldId('status')}
                  className={selectClass}
                  value={value.testStatus}
                  disabled={disabled}
                  onChange={event => patch({ testStatus: event.target.value as DrugAlcoholTestStatusId })}
                >
                  {DRUG_ALCOHOL_TEST_STATUS_OPTIONS.map(option => (
                    <option key={option.id} value={option.id}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <Label htmlFor={fieldId('site')}>Collection site</Label>
                <Input
                  id={fieldId('site')}
                  className='mt-2'
                  maxLength={200}
                  placeholder='Clinic / collector'
                  value={value.collectionSite}
                  disabled={disabled}
                  onChange={event => patch({ collectionSite: event.target.value })}
                />
              </div>
              <div>
                <Label htmlFor={fieldId('ordered')}>Ordered / scheduled</Label>
                <Input
                  id={fieldId('ordered')}
                  className='mt-2'
                  type='datetime-local'
                  value={value.orderedAt.slice(0, 16)}
                  disabled={disabled}
                  onChange={event => patch({ orderedAt: event.target.value })}
                />
              </div>
              <div>
                <Label htmlFor={fieldId('completed')}>Collection completed</Label>
                <Input
                  id={fieldId('completed')}
                  className='mt-2'
                  type='datetime-local'
                  value={value.completedAt.slice(0, 16)}
                  disabled={disabled}
                  onChange={event => patch({ completedAt: event.target.value })}
                />
              </div>
              <div className='md:col-span-2'>
                <Label htmlFor={fieldId('results')}>Result / MRO notes</Label>
                <Input
                  id={fieldId('results')}
                  className='mt-2'
                  maxLength={4000}
                  placeholder='Pending, negative, positive, dilute, etc.'
                  value={value.resultNotes}
                  disabled={disabled}
                  onChange={event => patch({ resultNotes: event.target.value })}
                />
              </div>
              <div className='md:col-span-3'>
                <Label htmlFor={fieldId('comments')}>Additional comments</Label>
                <Textarea
                  id={fieldId('comments')}
                  className='mt-2'
                  rows={2}
                  maxLength={4000}
                  value={value.additionalComments}
                  disabled={disabled}
                  onChange={event => patch({ additionalComments: event.target.value })}
                />
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  )
}

/** One drug & alcohol consent form per employee involved in the incident (1.0 DrugAlcoholConsentList). */
const DrugAlcoholSection = ({
  value,
  onChange,
  disabled = false,
  personnel,
  reasonableSuspicion = false,
  incidentId,
  savedConsentIds = []
}: {
  value: DrugAlcoholConsent[]
  onChange: Dispatch<SetStateAction<DrugAlcoholConsent[]>>
  disabled?: boolean
  personnel: PersonOption[]

  /** A saved incident: its saved consent forms can be printed from here (the printout shows the saved form). */
  incidentId?: string
  savedConsentIds?: readonly string[]

  /** A Drug & Alcohol incident: the forms are for the reasonable-suspicion test, and new ones default to that reason. */
  reasonableSuspicion?: boolean
}) => {
  const patchers = useMemo(() => new Map<string, (partial: Partial<DrugAlcoholConsent>) => void>(), [])

  // One stable patch function per form, applied to the latest list.
  const patchFor = (id: string) => {
    if (!patchers.has(id)) {
      patchers.set(id, partial => onChange(list => list.map(consent => (consent.id === id ? { ...consent, ...partial } : consent))))
    }

    return patchers.get(id) as (partial: Partial<DrugAlcoholConsent>) => void
  }

  return (
    <Card data-testid='drug-alcohol-section'>
      <CardHeader>
        <CardTitle>{DRUG_ALCOHOL_CONSENT_TITLE}</CardTitle>
        <CardDescription>
          {reasonableSuspicion
            ? 'Employee consent, test type, collection, and results for the reasonable-suspicion test.'
            : 'Document post-accident or other required drug and/or alcohol testing, employee consent, and collection status. Add a separate consent form for each employee involved.'}
        </CardDescription>
      </CardHeader>
      <CardContent className='flex flex-col gap-4'>
        <datalist id='drug-alcohol-personnel'>
          {personnel.map(person => (
            <option key={person.id} value={person.label} />
          ))}
        </datalist>
        {value.length === 0 ? (
          <p className='text-textSecondary text-sm'>No drug and alcohol consent forms yet. Add one for each employee who needs testing.</p>
        ) : null}
        {value.map((consent, index) => (
          <div key={consent.id} className='rounded-md border' data-testid='drug-alcohol-consent'>
            <div className='flex items-center justify-between gap-2 border-b px-4 py-2'>
              <span className='font-semibold'>
                Consent form {index + 1}
                {consent.employeeName.trim() ? ` - ${consent.employeeName.trim()}` : ''}
              </span>
              <div className='flex items-center gap-2'>
                {incidentId && savedConsentIds.includes(consent.id) ? (
                  <Button type='button' size='sm' variant='outline' asChild data-testid='drug-alcohol-consent-print-link'>
                    <Link
                      href={`/incidents/${incidentId}/drug-alcohol/print?consent=${encodeURIComponent(consent.id)}`}
                      target='_blank'
                      rel='noopener'
                      title='Prints this form as last saved. Save first to print your changes.'
                    >
                      <TbPrinter />
                      Print
                    </Link>
                  </Button>
                ) : null}
                <Button type='button' size='sm' variant='outline' disabled={disabled} onClick={() => onChange(list => list.filter(item => item.id !== consent.id))}>
                  Remove
                </Button>
              </div>
            </div>
            <div className='p-4'>
              <ConsentForm value={consent} disabled={disabled} personnel={personnel} patch={patchFor(consent.id)} />
            </div>
          </div>
        ))}
        <div>
          <Button
            type='button'
            variant='outline'
            disabled={disabled || value.length >= MAX_DRUG_ALCOHOL_CONSENTS}
            onClick={() => onChange(list => [...list, newDrugAlcoholConsent({}, reasonableSuspicion ? 'reasonable-suspicion' : 'post-accident')])}
          >
            {value.length === 0 ? 'Add consent form' : 'Add another employee'}
          </Button>
        </div>
      </CardContent>
    </Card>
  )
}

export default DrugAlcoholSection
