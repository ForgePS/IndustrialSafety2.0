'use client'

import { useEffect, useMemo, useState, useTransition } from 'react'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@repo/ui/components/ui/card'
import { Input } from '@repo/ui/components/ui/input'
import { Label } from '@repo/ui/components/ui/label'
import { Switch } from '@repo/ui/components/ui/switch'
import { Textarea } from '@repo/ui/components/ui/textarea'
import { toast } from '@repo/ui/utils/toast'

import { createIncident, updateIncident } from './actions'
import type { IncidentFormValues } from './actions'
import DrugAlcoholSection from './DrugAlcoholSection'
import MedicalRefusalSection from './MedicalRefusalSection'
import ReasonableSuspicionSection from './ReasonableSuspicionSection'
import { drugAlcoholConsentsValidationMessage } from '@/lib/forgeDrugAlcoholConsentRules'
import type { DrugAlcoholConsent } from '@/lib/forgeDrugAlcoholConsentRules'
import {
  MEDICAL_REFUSAL_INCIDENT_TYPE,
  emptyMedicalRefusal,
  medicalRefusalValidationMessage
} from '@/lib/forgeMedicalRefusalRules'
import type { MedicalRefusal } from '@/lib/forgeMedicalRefusalRules'
import {
  DRUG_ALCOHOL_CONSENT_REQUIRED,
  DRUG_ALCOHOL_INCIDENT_TYPE,
  emptyReasonableSuspicion,
  reasonableSuspicionValidationMessage
} from '@/lib/forgeReasonableSuspicionRules'
import type { ReasonableSuspicion } from '@/lib/forgeReasonableSuspicionRules'

type Field = {
  id: string
  key: string
  label: string
  helpText: string | null
  placeholder: string | null
  fieldType: string
  sectionKey: string
  sectionLabel: string
  sortOrder: number
  width: string
  required: boolean
  readOnly: boolean
  lookupOptions: Array<{ key: string; label: string }>
}

type FormDefinition = {
  id: string
  key: string
  name: string
  description: string | null
  submitLabel: string
  cancelLabel: string
  fields: Field[]
}

type ResourceOption = { id: string; label: string }

const widthClass: Record<string, string> = {
  quarter: 'md:col-span-3',
  third: 'md:col-span-4',
  half: 'md:col-span-6',
  two_thirds: 'md:col-span-8',
  three_quarters: 'md:col-span-9',
  full: 'md:col-span-12'
}

const IncidentRecordForm = ({
  form,
  initialValues = {},
  initialMedicalRefusal = null,
  initialReasonableSuspicion = null,
  initialDrugAlcoholConsents = [],
  incidentId,
  locations,
  divisions,
  personnel
}: {
  form: FormDefinition
  initialValues?: IncidentFormValues
  initialMedicalRefusal?: MedicalRefusal | null
  initialReasonableSuspicion?: ReasonableSuspicion | null
  initialDrugAlcoholConsents?: DrugAlcoholConsent[]
  incidentId?: string
  locations: ResourceOption[]
  divisions: ResourceOption[]
  personnel: ResourceOption[]
}) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()

  const [values, setValues] = useState<IncidentFormValues>(() => {
    const next: IncidentFormValues = { ...initialValues }

    for (const field of form.fields) {
      if (!(field.key in next)) {
        next[field.key] = ['checkbox','switch'].includes(field.fieldType) ? false : ''
      }
    }

    return next
  })

  const [medicalRefusal, setMedicalRefusal] = useState<MedicalRefusal>(() => initialMedicalRefusal ?? emptyMedicalRefusal())
  const isMedicalRefusal = values.incident_type === MEDICAL_REFUSAL_INCIDENT_TYPE
  const [drugAlcoholConsents, setDrugAlcoholConsents] = useState<DrugAlcoholConsent[]>(initialDrugAlcoholConsents)
  const [reasonableSuspicion, setReasonableSuspicion] = useState<ReasonableSuspicion>(() => initialReasonableSuspicion ?? emptyReasonableSuspicion())
  const isDrugAlcohol = values.incident_type === DRUG_ALCOHOL_INCIDENT_TYPE
  const occurredAt = String(values.occurred_at ?? '')

  // As in 1.0, a new observation starts at the incident's date and time.
  useEffect(() => {
    if (isDrugAlcohol && occurredAt) setReasonableSuspicion(current => (current.observedAt ? current : { ...current, observedAt: occurredAt }))
  }, [isDrugAlcohol, occurredAt])

  const sections = useMemo(() => {
    const map = new Map<string, { label: string; fields: Field[] }>()

    for (const field of form.fields) {
      if (!map.has(field.sectionKey)) map.set(field.sectionKey, { label: field.sectionLabel, fields: [] })
      map.get(field.sectionKey)?.fields.push(field)
    }

    
return Array.from(map.entries())
  }, [form.fields])

  const setValue = (key: string, value: string | boolean | null) => {
    setValues(current => ({ ...current, [key]: value }))
  }

  const renderField = (field: Field) => {
    const disabled = pending || field.readOnly
    const value = values[field.key]

    if (field.fieldType === 'textarea') {
      return (
        <Textarea
          id={field.key}
          value={String(value ?? '')}
          placeholder={field.placeholder || undefined}
          disabled={disabled}
          rows={4}
          onChange={event => setValue(field.key, event.target.value)}
        />
      )
    }

    if (field.fieldType === 'select') {
      return (
        <select
          id={field.key}
          value={String(value ?? '')}
          disabled={disabled}
          onChange={event => setValue(field.key, event.target.value)}
          className='border-input bg-card text-textSecondary h-[38px] w-full rounded-md border px-3 disabled:opacity-60'
        >
          <option value=''>Select...</option>
          {field.lookupOptions.map(option => <option key={option.key} value={option.key}>{option.label}</option>)}
        </select>
      )
    }

    if (field.fieldType === 'location' || field.fieldType === 'division' || field.fieldType === 'person') {
      const options =
        field.fieldType === 'location'
          ? locations
          : field.fieldType === 'division'
            ? divisions
            : personnel

      return (
        <select
          id={field.key}
          value={String(value ?? '')}
          disabled={disabled}
          onChange={event => setValue(field.key, event.target.value)}
          className='border-input bg-card text-textSecondary h-[38px] w-full rounded-md border px-3 disabled:opacity-60'
        >
          <option value=''>Select...</option>
          {options.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
        </select>
      )
    }

    if (field.fieldType === 'checkbox' || field.fieldType === 'switch') {
      return (
        <div className='flex h-[38px] items-center gap-3'>
          <Switch
            id={field.key}
            checked={Boolean(value)}
            disabled={disabled}
            onCheckedChange={checked => setValue(field.key, checked)}
          />
          <span className='text-textSecondary text-sm'>{Boolean(value) ? 'Yes' : 'No'}</span>
        </div>
      )
    }

    const inputType =
      field.fieldType === 'date' ? 'date' :
      field.fieldType === 'datetime' ? 'datetime-local' :
      field.fieldType === 'time' ? 'time' :
      field.fieldType === 'number' ? 'number' :
      'text'

    return (
      <Input
        id={field.key}
        type={inputType}
        value={String(value ?? '')}
        placeholder={field.placeholder || undefined}
        disabled={disabled}
        onChange={event => setValue(field.key, event.target.value)}
      />
    )
  }

  const save = () => {
    if (isMedicalRefusal) {
      const refusalError = medicalRefusalValidationMessage(medicalRefusal)

      if (refusalError) {
        toast('error', refusalError)

        return
      }
    }

    if (isDrugAlcohol) {
      const suspicionError = reasonableSuspicionValidationMessage(reasonableSuspicion) || (drugAlcoholConsents.length ? null : DRUG_ALCOHOL_CONSENT_REQUIRED)

      if (suspicionError) {
        toast('error', suspicionError)

        return
      }
    }

    const consentError = drugAlcoholConsentsValidationMessage(drugAlcoholConsents)

    if (consentError) {
      toast('error', consentError)

      return
    }

    const refusal = isMedicalRefusal ? medicalRefusal : null
    const suspicion = isDrugAlcohol ? reasonableSuspicion : null

    startTransition(async () => {
      const result = incidentId
        ? await updateIncident({ incidentId, values, medicalRefusal: refusal, drugAlcoholConsents, reasonableSuspicion: suspicion })
        : await createIncident(values, refusal, drugAlcoholConsents, suspicion)

      if ('error' in result) {
        toast('error', result.error || 'Unable to save incident.')
        
return
      }

      toast('success', 'message' in result ? String(result.message) : 'Incident saved.')

      if (!incidentId && 'id' in result && result.id) {
        router.push('/incidents/' + result.id)
      } else {
        router.refresh()
      }
    })
  }

  return (
    <div className='flex flex-col gap-6'>
      {sections.map(([sectionKey, section]) => (
        <Card key={sectionKey}>
          <CardHeader>
            <CardTitle>{section.label}</CardTitle>
            <CardDescription>Fields, wording and dropdowns are controlled by this tenant's Forge configuration.</CardDescription>
          </CardHeader>
          <CardContent className='grid grid-cols-1 gap-5 md:grid-cols-12'>
            {section.fields.map(field => (
              <div key={field.id} className={widthClass[field.width] || 'md:col-span-12'}>
                <Label htmlFor={field.key}>
                  {field.label}
                  {field.required ? <span className='text-destructive'> *</span> : null}
                </Label>
                <div className='mt-2'>{renderField(field)}</div>
                {field.helpText ? <p className='text-textSecondary mt-1 text-xs'>{field.helpText}</p> : null}
              </div>
            ))}
          </CardContent>
        </Card>
      ))}

      {isMedicalRefusal ? (
        <MedicalRefusalSection value={medicalRefusal} onChange={setMedicalRefusal} disabled={pending} />
      ) : null}

      {isDrugAlcohol ? <ReasonableSuspicionSection value={reasonableSuspicion} onChange={setReasonableSuspicion} disabled={pending} /> : null}

      <DrugAlcoholSection
        value={drugAlcoholConsents}
        onChange={setDrugAlcoholConsents}
        disabled={pending}
        personnel={personnel}
        reasonableSuspicion={isDrugAlcohol}
        incidentId={incidentId}
        savedConsentIds={initialDrugAlcoholConsents.map(consent => consent.id)}
      />

      <div className='flex flex-wrap gap-3'>
        <Button onClick={save} disabled={pending}>{pending ? 'Saving...' : form.submitLabel}</Button>
        <Button variant='outline' asChild><Link href='/incidents'>{form.cancelLabel || 'Cancel'}</Link></Button>
      </div>
    </div>
  )
}

export default IncidentRecordForm
