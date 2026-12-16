'use client'

import { useCallback, useState } from 'react'

import { Button } from '@repo/ui/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@repo/ui/components/ui/card'
import { Input } from '@repo/ui/components/ui/input'
import { Label } from '@repo/ui/components/ui/label'
import { Textarea } from '@repo/ui/components/ui/textarea'

import SignaturePad from '@/components/common/SignaturePad'
import {
  MEDICAL_REFUSAL_CONFIRMATION_OPTIONS,
  MEDICAL_REFUSAL_DECISION_OPTIONS,
  MEDICAL_REFUSAL_EMERGENCY_NOTICE,
  MEDICAL_REFUSAL_EMPLOYEE_STATEMENT,
  MEDICAL_REFUSAL_INTRO,
  MEDICAL_REFUSAL_PATIENT_STATEMENT_MAX,
  MEDICAL_REFUSAL_PATIENT_STATEMENT_PROMPT,
  MEDICAL_REFUSAL_TITLE,
  MEDICAL_REFUSAL_WITNESS_STATEMENT,
  MEDICAL_SERVICES_OFFERED_OPTIONS
} from '@/lib/forgeMedicalRefusalRules'
import type { MedicalRefusal, MedicalServiceOfferedId } from '@/lib/forgeMedicalRefusalRules'

const subheading = 'text-textPrimary mb-2 text-sm font-semibold'

/**
 * A saved signature is shown as an image until someone chooses to sign again; the pad itself starts blank
 * (and reports "no signature" when it mounts), so it only replaces the saved one on request.
 */
export const SignatureField = ({
  label,
  value,
  disabled,
  onChange
}: {
  label: string
  value: string
  disabled: boolean
  onChange: (value: string) => void
}) => {
  const [resigning, setResigning] = useState(!value)
  const handleChange = useCallback((dataUrl: string | null) => onChange(dataUrl || ''), [onChange])

  if (!resigning && value) {
    return (
      <div className='flex flex-col gap-2'>
        <div className='flex items-center justify-between gap-3'>
          <span className='text-sm font-medium'>{label}</span>
          <Button type='button' size='sm' variant='outline' disabled={disabled} onClick={() => setResigning(true)}>
            Sign again
          </Button>
        </div>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={value} alt={label} className='h-[120px] w-full rounded-md border bg-white object-contain' />
      </div>
    )
  }

  return <SignaturePad label={label} disabled={disabled} onChange={handleChange} />
}

/** Port of 1.0's MedicalRefusalAcknowledgmentForm, with the new Patient Statement before the employee signs. */
const MedicalRefusalSection = ({
  value,
  onChange,
  disabled = false
}: {
  value: MedicalRefusal
  onChange: (next: MedicalRefusal) => void
  disabled?: boolean
}) => {
  const patch = (partial: Partial<MedicalRefusal>) => onChange({ ...value, ...partial })

  const toggleService = (id: MedicalServiceOfferedId, checked: boolean) =>
    patch({
      servicesOffered: checked
        ? value.servicesOffered.includes(id) ? value.servicesOffered : [...value.servicesOffered, id]
        : value.servicesOffered.filter(item => item !== id)
    })

  // The pads call these on mount, so they must not change identity on every render.
  const setEmployeeSignature = useCallback((employeeSignature: string) => onChange({ ...value, employeeSignature }), [onChange, value])
  const setWitnessSignature = useCallback((witnessSignature: string) => onChange({ ...value, witnessSignature }), [onChange, value])

  return (
    <Card data-testid='medical-refusal-section'>
      <CardHeader>
        <CardTitle>{MEDICAL_REFUSAL_TITLE}</CardTitle>
        <CardDescription>Completed with the employee who declined the medical services offered.</CardDescription>
      </CardHeader>
      <CardContent className='flex flex-col gap-6 text-sm'>
        <div className='flex flex-col gap-2'>
          {MEDICAL_REFUSAL_INTRO.map(paragraph => <p key={paragraph.slice(0, 48)}>{paragraph}</p>)}
        </div>

        <fieldset>
          <legend className={subheading}>By signing below, I confirm that: <span className='text-destructive'>*</span></legend>
          <div className='flex flex-col gap-2'>
            {MEDICAL_REFUSAL_CONFIRMATION_OPTIONS.map(option => (
              <label key={option.id} className='flex items-start gap-2'>
                <input
                  type='checkbox'
                  className='mt-1'
                  checked={value.confirmations[option.id]}
                  disabled={disabled}
                  onChange={event => patch({ confirmations: { ...value.confirmations, [option.id]: event.target.checked } })}
                />
                <span>{option.label}</span>
              </label>
            ))}
          </div>
        </fieldset>

        <fieldset>
          <legend className={subheading}>Medical Services Offered <span className='text-destructive'>*</span></legend>
          <div className='flex flex-col gap-2'>
            {MEDICAL_SERVICES_OFFERED_OPTIONS.map(option => (
              <div key={option.id} className='flex flex-wrap items-center gap-2'>
                <label className='flex items-center gap-2'>
                  <input
                    type='checkbox'
                    checked={value.servicesOffered.includes(option.id)}
                    disabled={disabled}
                    onChange={event => toggleService(option.id, event.target.checked)}
                  />
                  <span>{option.label}</span>
                </label>
                {option.id === 'other' && value.servicesOffered.includes('other') ? (
                  <Input
                    className='max-w-xs'
                    aria-label='Other medical service offered'
                    placeholder='Describe other service'
                    maxLength={200}
                    value={value.servicesOther}
                    disabled={disabled}
                    onChange={event => patch({ servicesOther: event.target.value })}
                  />
                ) : null}
              </div>
            ))}
          </div>
        </fieldset>

        <fieldset>
          <legend className={subheading}>Employee Decision <span className='text-destructive'>*</span></legend>
          <div className='flex flex-col gap-2'>
            {MEDICAL_REFUSAL_DECISION_OPTIONS.map(option => (
              <div key={option.id} className='flex flex-wrap items-center gap-2'>
                <label className='flex items-start gap-2'>
                  <input
                    type='radio'
                    className='mt-1'
                    name='medical-refusal-decision'
                    checked={value.employeeDecision === option.id}
                    disabled={disabled}
                    onChange={() => patch({ employeeDecision: option.id })}
                  />
                  <span>{option.label}</span>
                </label>
                {option.id === 'other' && value.employeeDecision === 'other' ? (
                  <Input
                    className='max-w-xs'
                    aria-label='Other employee decision'
                    placeholder='Describe decision'
                    maxLength={200}
                    value={value.employeeDecisionOther}
                    disabled={disabled}
                    onChange={event => patch({ employeeDecisionOther: event.target.value })}
                  />
                ) : null}
              </div>
            ))}
          </div>
        </fieldset>

        <div>
          <Label htmlFor='medical-refusal-patient-statement' className={subheading}>Patient Statement</Label>
          <p className='text-textSecondary mb-2 mt-1'>{MEDICAL_REFUSAL_PATIENT_STATEMENT_PROMPT}</p>
          <Textarea
            id='medical-refusal-patient-statement'
            rows={6}
            maxLength={MEDICAL_REFUSAL_PATIENT_STATEMENT_MAX}
            value={value.patientStatement}
            disabled={disabled}
            onChange={event => patch({ patientStatement: event.target.value })}
          />
          <p className='text-textSecondary mt-1 text-xs'>
            Written by the employee. {value.patientStatement.length.toLocaleString('en-US')} / {MEDICAL_REFUSAL_PATIENT_STATEMENT_MAX.toLocaleString('en-US')} characters.
          </p>
        </div>

        <div>
          <div className={subheading}>Employee Statement <span className='text-destructive'>*</span></div>
          <p className='mb-2'>{MEDICAL_REFUSAL_EMPLOYEE_STATEMENT}</p>
          <label className='mb-3 flex items-start gap-2'>
            <input
              type='checkbox'
              className='mt-1'
              checked={value.employeeStatementAck}
              disabled={disabled}
              onChange={event => patch({ employeeStatementAck: event.target.checked })}
            />
            <span>Employee acknowledges and agrees with the statement above.</span>
          </label>
          <div className='grid gap-4 md:grid-cols-3'>
            <div className='md:col-span-2'>
              <SignatureField label='Employee signature' value={value.employeeSignature} disabled={disabled} onChange={setEmployeeSignature} />
            </div>
            <div>
              <Label htmlFor='medical-refusal-employee-signed-at'>Date / time</Label>
              <Input
                id='medical-refusal-employee-signed-at'
                className='mt-2'
                type='datetime-local'
                value={value.employeeSignedAt}
                disabled={disabled}
                onChange={event => patch({ employeeSignedAt: event.target.value })}
              />
            </div>
          </div>
        </div>

        <div>
          <div className={subheading}>Company Representative / Witness</div>
          <p className='mb-3'>{MEDICAL_REFUSAL_WITNESS_STATEMENT}</p>
          <div className='mb-3 grid gap-4 md:grid-cols-2'>
            <div>
              <Label htmlFor='medical-refusal-witness-name'>
                Representative / witness name <span className='text-destructive'>*</span>
              </Label>
              <Input
                id='medical-refusal-witness-name'
                className='mt-2'
                maxLength={200}
                value={value.witnessName}
                disabled={disabled}
                onChange={event => patch({ witnessName: event.target.value })}
              />
            </div>
            <div>
              <Label htmlFor='medical-refusal-witness-title'>Title</Label>
              <Input
                id='medical-refusal-witness-title'
                className='mt-2'
                maxLength={200}
                value={value.witnessTitle}
                disabled={disabled}
                onChange={event => patch({ witnessTitle: event.target.value })}
              />
            </div>
          </div>
          <div className='grid gap-4 md:grid-cols-3'>
            <div className='md:col-span-2'>
              <SignatureField
                label='Representative / witness signature'
                value={value.witnessSignature}
                disabled={disabled}
                onChange={setWitnessSignature}
              />
            </div>
            <div>
              <Label htmlFor='medical-refusal-witness-signed-at'>Date / time</Label>
              <Input
                id='medical-refusal-witness-signed-at'
                className='mt-2'
                type='datetime-local'
                value={value.witnessSignedAt}
                disabled={disabled}
                onChange={event => patch({ witnessSignedAt: event.target.value })}
              />
            </div>
          </div>
        </div>

        <div>
          <Label htmlFor='medical-refusal-comments' className={subheading}>Additional comments / observations</Label>
          <Textarea
            id='medical-refusal-comments'
            className='mt-2'
            rows={3}
            maxLength={4000}
            value={value.additionalComments}
            disabled={disabled}
            onChange={event => patch({ additionalComments: event.target.value })}
          />
        </div>

        <div role='note' className='rounded-md border border-amber-300 bg-amber-50 p-3 text-amber-900'>
          {MEDICAL_REFUSAL_EMERGENCY_NOTICE}
        </div>
      </CardContent>
    </Card>
  )
}

export default MedicalRefusalSection
