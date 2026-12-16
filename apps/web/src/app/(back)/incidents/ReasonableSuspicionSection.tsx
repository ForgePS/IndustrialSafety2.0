'use client'

import { useCallback } from 'react'
import type { Dispatch, SetStateAction } from 'react'

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@repo/ui/components/ui/card'
import { Input } from '@repo/ui/components/ui/input'
import { Label } from '@repo/ui/components/ui/label'
import { Textarea } from '@repo/ui/components/ui/textarea'

import { SignatureField } from './MedicalRefusalSection'
import { formatDrugAlcoholDateTime } from '@/lib/forgeDrugAlcoholConsentRules'
import {
  REASONABLE_SUSPICION_DOT_TRAINING_WARNING,
  REASONABLE_SUSPICION_INDICATOR_GROUPS,
  REASONABLE_SUSPICION_INSTRUCTIONS,
  REASONABLE_SUSPICION_TITLE,
  REASONABLE_SUSPICION_TRANSPORT_OPTIONS,
  reasonableSuspicionTestDeadlines
} from '@/lib/forgeReasonableSuspicionRules'
import type {
  ReasonableSuspicion,
  ReasonableSuspicionIndicatorId,
  ReasonableSuspicionTransportId
} from '@/lib/forgeReasonableSuspicionRules'

const subheading = 'text-textPrimary mb-2 text-sm font-semibold'
const required = <span className='text-destructive'> *</span>

/** Port of 1.0's ReasonableSuspicionForm: the supervisor's observation record on a Drug & Alcohol incident. */
const ReasonableSuspicionSection = ({
  value,
  onChange,
  disabled = false
}: {
  value: ReasonableSuspicion
  onChange: Dispatch<SetStateAction<ReasonableSuspicion>>
  disabled?: boolean
}) => {
  // Applied to the latest value, so a signature pad reporting on mount can't undo another change.
  const patch = useCallback((partial: Partial<ReasonableSuspicion>) => onChange(current => ({ ...current, ...partial })), [onChange])
  const setObserverSignature = useCallback((observerSignature: string) => patch({ observerSignature }), [patch])
  const setSecondObserverSignature = useCallback((secondObserverSignature: string) => patch({ secondObserverSignature }), [patch])

  const toggleIndicator = (id: ReasonableSuspicionIndicatorId, checked: boolean) =>
    onChange(current => ({
      ...current,
      indicators: checked
        ? current.indicators.includes(id) ? current.indicators : [...current.indicators, id]
        : current.indicators.filter(item => item !== id)
    }))

  const deadlines = reasonableSuspicionTestDeadlines(value.observedAt)

  return (
    <Card data-testid='reasonable-suspicion-section'>
      <CardHeader>
        <CardTitle>{REASONABLE_SUSPICION_TITLE}</CardTitle>
        <CardDescription>Supervisor documentation of the specific signs observed, removal from duty, and transportation.</CardDescription>
      </CardHeader>
      <CardContent className='flex flex-col gap-6 text-sm'>
        <p>{REASONABLE_SUSPICION_INSTRUCTIONS}</p>

        <div className='grid gap-4 md:grid-cols-3'>
          <div className='flex flex-col gap-2'>
            <Label htmlFor='rs-observed-at'>Observed date / time{required}</Label>
            <Input
              id='rs-observed-at'
              type='datetime-local'
              value={value.observedAt.slice(0, 16)}
              disabled={disabled}
              onChange={event => patch({ observedAt: event.target.value })}
            />
          </div>
          <fieldset className='md:col-span-2'>
            <legend className={subheading}>DOT-covered driver?{required}</legend>
            <div className='flex flex-wrap gap-4'>
              {[
                { id: 'yes', label: 'Yes - DOT rules apply', flag: true },
                { id: 'no', label: 'No - company policy', flag: false }
              ].map(option => (
                <label key={option.id} className='flex items-center gap-2'>
                  <input
                    type='radio'
                    name='rs-dot-covered'
                    checked={value.dotCovered === option.flag}
                    disabled={disabled}
                    onChange={() => patch({ dotCovered: option.flag })}
                  />
                  <span>{option.label}</span>
                </label>
              ))}
            </div>
          </fieldset>
        </div>

        {deadlines ? (
          <div role='note' className='rounded-md border border-sky-300 bg-sky-50 px-3 py-2 text-sky-950' data-testid='reasonable-suspicion-deadlines'>
            <strong>Testing windows:</strong> alcohol test by {formatDrugAlcoholDateTime(deadlines.alcoholBy)} (2 hours; stop trying after{' '}
            {formatDrugAlcoholDateTime(deadlines.alcoholCutoff)}) · drug test by {formatDrugAlcoholDateTime(deadlines.drugBy)} (32 hours). Document the
            reason if a test is late or not done.
          </div>
        ) : null}

        {value.dotCovered && !value.observerTrained ? (
          <div role='note' className='rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-amber-950'>
            {REASONABLE_SUSPICION_DOT_TRAINING_WARNING}
          </div>
        ) : null}

        <fieldset>
          <legend className={subheading}>Observed signs{required}</legend>
          <div className='grid gap-4 md:grid-cols-2 xl:grid-cols-3'>
            {REASONABLE_SUSPICION_INDICATOR_GROUPS.map(group => (
              <div key={group.id}>
                <div className='text-textSecondary mb-1 text-xs uppercase'>{group.label}</div>
                <div className='flex flex-col gap-1'>
                  {group.options.map(option => (
                    <label key={option.id} className='flex items-start gap-2'>
                      <input
                        type='checkbox'
                        className='mt-1'
                        checked={value.indicators.includes(option.id)}
                        disabled={disabled}
                        onChange={event => toggleIndicator(option.id, event.target.checked)}
                      />
                      <span>{option.label}</span>
                    </label>
                  ))}
                </div>
              </div>
            ))}
          </div>
          <div className='mt-3 flex flex-col gap-2'>
            <Label htmlFor='rs-indicators-other'>Other signs</Label>
            <Input id='rs-indicators-other' value={value.indicatorsOther} maxLength={200} disabled={disabled} onChange={event => patch({ indicatorsOther: event.target.value })} />
          </div>
        </fieldset>

        <div className='flex flex-col gap-2'>
          <Label htmlFor='rs-narrative'>What did you observe?{required}</Label>
          <Textarea
            id='rs-narrative'
            rows={4}
            maxLength={4000}
            placeholder='Who, what, when, and where. Describe exactly what you saw, heard, or smelled.'
            value={value.observationNarrative}
            disabled={disabled}
            onChange={event => patch({ observationNarrative: event.target.value })}
          />
        </div>

        <div className='grid gap-6 md:grid-cols-2'>
          <div className='flex flex-col gap-2'>
            <Label htmlFor='rs-observer-name'>Observing supervisor{required}</Label>
            <Input id='rs-observer-name' value={value.observerName} maxLength={200} disabled={disabled} onChange={event => patch({ observerName: event.target.value })} />
            <Label htmlFor='rs-observer-title'>Title</Label>
            <Input id='rs-observer-title' value={value.observerTitle} maxLength={200} disabled={disabled} onChange={event => patch({ observerTitle: event.target.value })} />
            <label className='flex items-start gap-2'>
              <input
                type='checkbox'
                className='mt-1'
                checked={value.observerTrained}
                disabled={disabled}
                onChange={event => patch({ observerTrained: event.target.checked })}
              />
              <span>Supervisor has completed reasonable-suspicion training</span>
            </label>
          </div>
          <div className='flex flex-col gap-2'>
            <SignatureField label='Supervisor signature' value={value.observerSignature} disabled={disabled} onChange={setObserverSignature} />
            <Label htmlFor='rs-observer-signed-at'>Signed date / time</Label>
            <Input
              id='rs-observer-signed-at'
              type='datetime-local'
              value={value.observerSignedAt.slice(0, 16)}
              disabled={disabled}
              onChange={event => patch({ observerSignedAt: event.target.value })}
            />
          </div>
          <div className='flex flex-col gap-2'>
            <Label htmlFor='rs-second-observer-name'>Second observer (recommended)</Label>
            <Input
              id='rs-second-observer-name'
              value={value.secondObserverName}
              maxLength={200}
              disabled={disabled}
              onChange={event => patch({ secondObserverName: event.target.value })}
            />
            <Label htmlFor='rs-second-observer-title'>Title</Label>
            <Input
              id='rs-second-observer-title'
              value={value.secondObserverTitle}
              maxLength={200}
              disabled={disabled}
              onChange={event => patch({ secondObserverTitle: event.target.value })}
            />
          </div>
          <SignatureField label='Second observer signature' value={value.secondObserverSignature} disabled={disabled} onChange={setSecondObserverSignature} />
        </div>

        <div>
          <div className={subheading}>Removal from duty and transportation</div>
          <div className='grid gap-6 md:grid-cols-2'>
            <div className='flex flex-col gap-2'>
              <label className='flex items-start gap-2'>
                <input
                  type='checkbox'
                  className='mt-1'
                  checked={value.removedFromDuty}
                  disabled={disabled}
                  onChange={event => patch({ removedFromDuty: event.target.checked, ...(event.target.checked ? {} : { removedFromDutyAt: '' }) })}
                />
                <span>Employee removed from safety-sensitive duty</span>
              </label>
              {value.removedFromDuty ? (
                <Input
                  id='rs-removed-at'
                  type='datetime-local'
                  aria-label='Removed from duty date / time'
                  value={value.removedFromDutyAt.slice(0, 16)}
                  disabled={disabled}
                  onChange={event => patch({ removedFromDutyAt: event.target.value })}
                />
              ) : null}
            </div>
            <div className='flex flex-col gap-2'>
              <Label htmlFor='rs-transportation'>Transportation (employee must not drive)</Label>
              <select
                id='rs-transportation'
                className='border-input bg-card h-10 rounded-md border px-3 text-sm'
                value={value.transportation}
                disabled={disabled}
                onChange={event => patch({ transportation: event.target.value as ReasonableSuspicionTransportId })}
              >
                <option value=''>Select…</option>
                {REASONABLE_SUSPICION_TRANSPORT_OPTIONS.map(option => (
                  <option key={option.id} value={option.id}>
                    {option.label}
                  </option>
                ))}
              </select>
              {value.transportation === 'other' ? (
                <Input
                  aria-label='Other transportation'
                  placeholder='Describe transportation'
                  maxLength={200}
                  value={value.transportationOther}
                  disabled={disabled}
                  onChange={event => patch({ transportationOther: event.target.value })}
                />
              ) : null}
            </div>
          </div>
        </div>

        <div className='grid gap-6 md:grid-cols-2'>
          <div className='flex flex-col gap-2'>
            <Label htmlFor='rs-employee-statement'>Employee statement / explanation</Label>
            <Textarea
              id='rs-employee-statement'
              rows={3}
              maxLength={4000}
              placeholder='What the employee said when asked about the observations (medications, illness, etc.)'
              value={value.employeeStatement}
              disabled={disabled}
              onChange={event => patch({ employeeStatement: event.target.value })}
            />
          </div>
          <div className='flex flex-col gap-2'>
            <Label htmlFor='rs-follow-up'>Follow-up / outcome</Label>
            <Textarea
              id='rs-follow-up'
              rows={3}
              maxLength={4000}
              placeholder='Suspended pending results, return-to-duty steps, referral to EAP, etc.'
              value={value.followUpNotes}
              disabled={disabled}
              onChange={event => patch({ followUpNotes: event.target.value })}
            />
          </div>
        </div>
      </CardContent>
    </Card>
  )
}

export default ReasonableSuspicionSection
