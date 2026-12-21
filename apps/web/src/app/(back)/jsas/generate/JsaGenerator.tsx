'use client'

import { useMemo, useRef, useState, useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { TbArrowDown, TbArrowUp, TbPlus, TbSparkles, TbTrash } from 'react-icons/tb'
import { Badge } from '@repo/ui/components/ui/badge'
import { Button } from '@repo/ui/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@repo/ui/components/ui/card'
import { Input } from '@repo/ui/components/ui/input'
import { Label } from '@repo/ui/components/ui/label'
import { Textarea } from '@repo/ui/components/ui/textarea'
import { toast } from '@repo/ui/utils/toast'

import { generateJsaAction, loadTenantTemplateAction, suggestJsaHazardsAction } from './actions'
import { riskBandClass } from '../riskBand'
import {
  CONTROL_HIERARCHY,
  CONTROL_TYPE_LABELS,
  acceptHazardSuggestion,
  adaptDraftToMatrix,
  blankDraft,
  draftFromLibraryTemplate,
  draftFromTenantTemplate,
  emptyHazard,
  emptyStep,
  makeIdFactory,
  normalizePpeLabels,
  validateGeneratorDraft,
  type GeneratorDraft,
  type GeneratorHazard,
  type GeneratorStep,
  type HazardSuggestion
} from '@/lib/forgeJsaGenerator'
import { JSA_TASK_LIBRARY, type JsaControlType } from '@/lib/forgeJsaTaskLibrary'

type Option = { key: string; label: string }
type IdOption = { id: string; label: string }
type Cell = { likelihoodKey: string; severityKey: string; score: number; bandKey: string; bandLabel: string }

const selectClass = 'border-input bg-card text-textSecondary mt-1 h-[38px] w-full rounded-md border px-2 text-sm'

const newKey = () =>
  typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : String(Date.now()) + Math.random()

const OriginBadge = ({ origin }: { origin: string }) =>
  origin === 'ai' ? (
    <Badge variant='outline' className='border-violet-300 bg-violet-50 text-violet-900'>
      AI suggested
    </Badge>
  ) : null

const JsaGenerator = ({
  aiAvailable,
  canAssign,
  categories,
  likelihoods,
  severities,
  cells,
  tenantTemplates,
  personnel,
  locations,
  divisions
}: {
  aiAvailable: boolean
  canAssign: boolean
  categories: Option[]
  likelihoods: Option[]
  severities: Option[]
  cells: Cell[]
  tenantTemplates: IdOption[]
  personnel: IdOption[]
  locations: IdOption[]
  divisions: IdOption[]
}) => {
  const router = useRouter()
  const nextId = useRef(makeIdFactory()).current
  const idempotencyKey = useRef(newKey())

  const matrixKeys = useMemo(
    () => ({ likelihoodKeys: likelihoods.map(item => item.key), severityKeys: severities.map(item => item.key) }),
    [likelihoods, severities]
  )

  const validationContext = useMemo(
    () => ({ ...matrixKeys, categoryKeys: categories.map(item => item.key) }),
    [matrixKeys, categories]
  )

  const cellMap = useMemo(() => new Map(cells.map(cell => [cell.likelihoodKey + '|' + cell.severityKey, cell])), [cells])

  const [draft, setDraft] = useState<GeneratorDraft>(() => blankDraft(nextId))
  const [dirty, setDirty] = useState(false)
  const [errors, setErrors] = useState<string[]>([])
  const [ppeInput, setPpeInput] = useState('')
  const [templateId, setTemplateId] = useState('')
  const [suggestions, setSuggestions] = useState<Record<string, HazardSuggestion[]>>({})
  const [ppeSuggestions, setPpeSuggestions] = useState<string[]>([])
  const [aiRunId, setAiRunId] = useState<string | null>(null)
  const [pending, startTransition] = useTransition()
  const [aiPending, startAiTransition] = useTransition()

  const update = (next: GeneratorDraft) => {
    setDraft(next)
    setDirty(true)
  }

  const replaceDraft = (next: GeneratorDraft) => {
    if (dirty && !window.confirm('Replace the current JSA with this one? Your edits will be lost.')) return false
    const adapted = adaptDraftToMatrix(next, matrixKeys)

    setDraft(adapted.draft)
    setDirty(false)
    setErrors([])
    setSuggestions({})
    setPpeSuggestions([])
    setAiRunId(null)
    idempotencyKey.current = newKey()

    if (adapted.cleared) {
      toast('info', 'Re-rate some hazards: ' + adapted.cleared + ' risk ratings did not match your risk matrix.')
    }

    
return true
  }

  const updateStep = (stepId: string, patch: (step: GeneratorStep) => GeneratorStep) =>
    update({ ...draft, steps: draft.steps.map(step => (step.id === stepId ? patch(step) : step)) })

  const updateHazard = (stepId: string, hazardId: string, patch: (hazard: GeneratorHazard) => GeneratorHazard) =>
    updateStep(stepId, step => ({ ...step, hazards: step.hazards.map(hazard => (hazard.id === hazardId ? patch(hazard) : hazard)) }))

  const moveStep = (index: number, direction: -1 | 1) => {
    const target = index + direction

    if (target < 0 || target >= draft.steps.length) return

    const steps = [...draft.steps]

    ;[steps[index], steps[target]] = [steps[target], steps[index]]
    update({ ...draft, steps })
  }

  const addPpe = (label: string, origin: 'manual' | 'ai' = 'manual') => {
    const labels = normalizePpeLabels([...draft.ppe.map(item => item.label), label])

    if (labels.length === draft.ppe.length) return
    update({ ...draft, ppe: [...draft.ppe, { id: nextId(), label: labels[labels.length - 1], origin }] })
  }

  const loadTemplate = () => {
    if (!templateId) return
    startTransition(async () => {
      const result = await loadTenantTemplateAction(templateId)

      if (!result.ok) {
        toast('error', result.error)
        
return
      }

      replaceDraft(draftFromTenantTemplate(result.rows, nextId))
    })
  }

  const askAi = () => {
    startAiTransition(async () => {
      const result = await suggestJsaHazardsAction({ draft })

      if (!result.ok) {
        toast('error', result.error)
        
return
      }

      const titled = draft.steps.filter(step => step.title.trim())
      const byStepId: Record<string, HazardSuggestion[]> = {}

      for (const [number, list] of Object.entries(result.suggestions.byStep)) {
        const step = titled[Number(number) - 1]

        if (step) byStepId[step.id] = list
      }

      setSuggestions(byStepId)
      setPpeSuggestions(result.suggestions.ppe)
      setAiRunId(result.agentRunId)
      toast('info', 
        result.suggestions.total
          ? result.suggestions.total + ' suggestions ready. Review each one before adding it.'
          : 'Forge AI had nothing to add to this JSA.'
      )
    })
  }

  const submit = () => {
    const checked = validateGeneratorDraft(draft, validationContext)

    setErrors(checked.errors)

    if (!checked.ok) {
      toast('error', checked.errors[0])
      
return
    }

    startTransition(async () => {
      const result = await generateJsaAction({ draft, idempotencyKey: idempotencyKey.current, aiAgentRunId: aiRunId })

      if (!result.ok) {
        setErrors(result.errors || [result.error])
        toast('error', result.error)
        
return
      }

      toast('success', result.message)
      router.push('/jsas/' + result.id)
    })
  }

  const risk = (likelihood: string, severity: string) => (likelihood && severity ? cellMap.get(likelihood + '|' + severity) : undefined)

  // A render helper, not a component, so the selects keep their identity across renders.
  const renderRiskPicker = ({
    idPrefix,
    likelihood,
    severity,
    onChange,
    label,
    optional
  }: {
    idPrefix: string
    likelihood: string
    severity: string
    onChange: (likelihood: string, severity: string) => void
    label: string
    optional?: boolean
  }) => {
    const cell = risk(likelihood, severity)

    
return (
      <div className='grid gap-2'>
        <div className='flex items-center justify-between gap-2'>
          <span className='text-sm font-medium'>{label}</span>
          {cell ? (
            <span className={'rounded border px-2 py-0.5 text-xs font-semibold ' + riskBandClass(cell.bandKey)} data-testid={idPrefix + '-band'}>
              {cell.bandLabel} · {cell.score}
            </span>
          ) : (
            <span className='text-textSecondary text-xs'>{optional ? 'Optional' : 'Not rated'}</span>
          )}
        </div>
        <div className='grid grid-cols-2 gap-2'>
          <select
            aria-label={label + ' likelihood'}
            data-testid={idPrefix + '-likelihood'}
            className={selectClass}
            value={likelihood}
            disabled={pending}
            onChange={event => onChange(event.target.value, severity)}
          >
            <option value=''>Likelihood…</option>
            {likelihoods.map(option => (
              <option key={option.key} value={option.key}>
                {option.label}
              </option>
            ))}
          </select>
          <select
            aria-label={label + ' severity'}
            data-testid={idPrefix + '-severity'}
            className={selectClass}
            value={severity}
            disabled={pending}
            onChange={event => onChange(likelihood, event.target.value)}
          >
            <option value=''>Severity…</option>
            {severities.map(option => (
              <option key={option.key} value={option.key}>
                {option.label}
              </option>
            ))}
          </select>
        </div>
      </div>
    )
  }

  const sourceLabel =
    draft.source.kind === 'library'
      ? 'Started from the Forge task library: ' + (JSA_TASK_LIBRARY.find(item => item.key === (draft.source as any).templateKey)?.name || '')
      : draft.source.kind === 'tenant_template'
        ? 'Started from your template ' + (draft.source.sourceJsaNumber || '')
        : 'Blank JSA'

  return (
    <div className='flex flex-col gap-6' data-testid='jsa-generator'>
      <Card>
        <CardHeader>
          <CardTitle>1. Pick a task</CardTitle>
          <CardDescription>Tasks fill in starter steps, hazards, controls and PPE. Everything stays editable.</CardDescription>
        </CardHeader>
        <CardContent className='grid gap-4'>
          <div className='grid gap-2 sm:grid-cols-2 lg:grid-cols-4'>
            {JSA_TASK_LIBRARY.map(template => (
              <button
                key={template.key}
                type='button'
                data-testid={'jsa-gen-task-' + template.key}
                disabled={pending}
                onClick={() => replaceDraft(draftFromLibraryTemplate(template, nextId))}
                className={
                  'hover:border-primary rounded-lg border p-3 text-left transition ' +
                  (draft.source.kind === 'library' && draft.source.templateKey === template.key ? 'border-primary bg-primary/5' : '')
                }
              >
                <span className='block font-semibold'>{template.name}</span>
                <span className='text-textSecondary mt-1 block text-xs'>{template.summary}</span>
              </button>
            ))}
            <button
              type='button'
              data-testid='jsa-gen-task-blank'
              disabled={pending}
              onClick={() => replaceDraft(blankDraft(nextId))}
              className='hover:border-primary rounded-lg border border-dashed p-3 text-left transition'
            >
              <span className='block font-semibold'>Write my own</span>
              <span className='text-textSecondary mt-1 block text-xs'>Start with empty steps.</span>
            </button>
          </div>
          {tenantTemplates.length ? (
            <div className='flex flex-col gap-2 sm:flex-row sm:items-end'>
              <div className='grow'>
                <Label htmlFor='jsa-gen-tenant-template'>Or start from one of your JSA templates</Label>
                <select
                  id='jsa-gen-tenant-template'
                  className={selectClass}
                  value={templateId}
                  onChange={event => setTemplateId(event.target.value)}
                >
                  <option value=''>Select a template…</option>
                  {tenantTemplates.map(option => (
                    <option key={option.id} value={option.id}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </div>
              <Button type='button' variant='outline' disabled={!templateId || pending} onClick={loadTemplate}>
                Use template
              </Button>
            </div>
          ) : null}
          <p className='text-textSecondary text-sm' data-testid='jsa-gen-source'>
            {sourceLabel}
          </p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>2. Job details</CardTitle>
        </CardHeader>
        <CardContent className='grid gap-4 md:grid-cols-2'>
          <div className='md:col-span-2'>
            <Label htmlFor='jsa-gen-title'>JSA title</Label>
            <Input
              id='jsa-gen-title'
              className='mt-1'
              value={draft.title}
              maxLength={200}
              onChange={event => update({ ...draft, title: event.target.value })}
            />
          </div>
          <div>
            <Label htmlFor='jsa-gen-task'>Task</Label>
            <Input id='jsa-gen-task' className='mt-1' value={draft.taskName} onChange={event => update({ ...draft, taskName: event.target.value })} />
          </div>
          <div>
            <Label htmlFor='jsa-gen-job'>Job title / crew</Label>
            <Input id='jsa-gen-job' className='mt-1' value={draft.jobTitle} onChange={event => update({ ...draft, jobTitle: event.target.value })} />
          </div>
          <div>
            <Label htmlFor='jsa-gen-area'>Work area</Label>
            <Input id='jsa-gen-area' className='mt-1' value={draft.workArea} onChange={event => update({ ...draft, workArea: event.target.value })} />
          </div>
          <div>
            <Label htmlFor='jsa-gen-location'>Location</Label>
            <select id='jsa-gen-location' className={selectClass} value={draft.locationId} onChange={event => update({ ...draft, locationId: event.target.value })}>
              <option value=''>No location</option>
              {locations.map(option => (
                <option key={option.id} value={option.id}>
                  {option.label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <Label htmlFor='jsa-gen-division'>Division</Label>
            <select id='jsa-gen-division' className={selectClass} value={draft.divisionId} onChange={event => update({ ...draft, divisionId: event.target.value })}>
              <option value=''>No division</option>
              {divisions.map(option => (
                <option key={option.id} value={option.id}>
                  {option.label}
                </option>
              ))}
            </select>
          </div>
          {canAssign ? (
            <div>
              <Label htmlFor='jsa-gen-prepared'>Prepared by</Label>
              <select
                id='jsa-gen-prepared'
                className={selectClass}
                value={draft.preparedByPersonnelId}
                onChange={event => update({ ...draft, preparedByPersonnelId: event.target.value })}
              >
                <option value=''>Not set</option>
                {personnel.map(option => (
                  <option key={option.id} value={option.id}>
                    {option.label}
                  </option>
                ))}
              </select>
            </div>
          ) : null}
          <div className='md:col-span-2'>
            <Label htmlFor='jsa-gen-description'>Scope and notes</Label>
            <Textarea
              id='jsa-gen-description'
              className='mt-1'
              rows={2}
              value={draft.description}
              onChange={event => update({ ...draft, description: event.target.value })}
            />
            {draft.references.length ? (
              <p className='text-textSecondary mt-2 text-xs'>Standards to check: {draft.references.join(', ')}</p>
            ) : null}
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className='flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between'>
          <div>
            <CardTitle>3. Steps, hazards and controls</CardTitle>
            <CardDescription>
              Rate each hazard on your risk matrix. List controls from most to least effective; PPE is the last line of defense.
            </CardDescription>
          </div>
          {aiAvailable ? (
            <Button type='button' variant='outline' onClick={askAi} disabled={aiPending || pending} data-testid='jsa-gen-ai'>
              <TbSparkles className='mr-2' />
              {aiPending ? 'Asking Forge AI…' : 'Suggest hazards with Forge AI'}
            </Button>
          ) : null}
        </CardHeader>
        <CardContent className='grid gap-4'>
          {aiAvailable ? (
            <p className='text-textSecondary text-xs'>
              AI suggestions are drafts. Nothing is added until you choose it, and a qualified person must review the JSA.
            </p>
          ) : null}
          {draft.steps.map((step, stepIndex) => (
            <div key={step.id} className='rounded-lg border p-3 sm:p-4' data-testid={'jsa-gen-step-' + (stepIndex + 1)}>
              <div className='flex items-start gap-2'>
                <span className='bg-primary text-primary-foreground mt-1 flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-sm font-semibold'>
                  {stepIndex + 1}
                </span>
                <div className='grow'>
                  <Label htmlFor={'step-title-' + step.id} className='sr-only'>
                    Job step {stepIndex + 1}
                  </Label>
                  <Input
                    id={'step-title-' + step.id}
                    placeholder='What is done in this step?'
                    value={step.title}
                    onChange={event => updateStep(step.id, current => ({ ...current, title: event.target.value }))}
                  />
                </div>
                <div className='flex shrink-0 gap-1'>
                  <Button type='button' size='icon' variant='ghost' aria-label='Move step up' disabled={stepIndex === 0} onClick={() => moveStep(stepIndex, -1)}>
                    <TbArrowUp />
                  </Button>
                  <Button
                    type='button'
                    size='icon'
                    variant='ghost'
                    aria-label='Move step down'
                    disabled={stepIndex === draft.steps.length - 1}
                    onClick={() => moveStep(stepIndex, 1)}
                  >
                    <TbArrowDown />
                  </Button>
                  <Button
                    type='button'
                    size='icon'
                    variant='ghost'
                    aria-label='Remove step'
                    disabled={draft.steps.length === 1}
                    onClick={() => update({ ...draft, steps: draft.steps.filter(item => item.id !== step.id) })}
                  >
                    <TbTrash />
                  </Button>
                </div>
              </div>

              <div className='mt-3 grid gap-3 sm:pl-9'>
                {step.hazards.map((hazard, hazardIndex) => (
                  <div key={hazard.id} className='bg-muted/30 grid gap-3 rounded-md border p-3'>
                    <div className='flex items-start gap-2'>
                      <div className='grow'>
                        <div className='flex items-center gap-2'>
                          <Label htmlFor={'hazard-' + hazard.id}>Hazard {hazardIndex + 1}</Label>
                          <OriginBadge origin={hazard.origin} />
                        </div>
                        <Textarea
                          id={'hazard-' + hazard.id}
                          className='mt-1'
                          rows={2}
                          placeholder='What could go wrong?'
                          value={hazard.description}
                          onChange={event => updateHazard(step.id, hazard.id, current => ({ ...current, description: event.target.value }))}
                        />
                      </div>
                      <Button
                        type='button'
                        size='icon'
                        variant='ghost'
                        aria-label='Remove hazard'
                        className='mt-6'
                        onClick={() => updateStep(step.id, current => ({ ...current, hazards: current.hazards.filter(item => item.id !== hazard.id) }))}
                      >
                        <TbTrash />
                      </Button>
                    </div>
                    <div className='grid gap-3 lg:grid-cols-3'>
                      <div>
                        <Label htmlFor={'category-' + hazard.id}>Category</Label>
                        <select
                          id={'category-' + hazard.id}
                          className={selectClass}
                          value={hazard.category}
                          onChange={event => updateHazard(step.id, hazard.id, current => ({ ...current, category: event.target.value }))}
                        >
                          <option value=''>Select…</option>
                          {categories.map(option => (
                            <option key={option.key} value={option.key}>
                              {option.label}
                            </option>
                          ))}
                        </select>
                      </div>
                      {renderRiskPicker({
                        idPrefix: 'jsa-gen-s' + (stepIndex + 1) + 'h' + (hazardIndex + 1) + '-initial',
                        label: 'Initial risk',
                        likelihood: hazard.likelihood,
                        severity: hazard.severity,
                        onChange: (likelihood, severity) => updateHazard(step.id, hazard.id, current => ({ ...current, likelihood, severity }))
                      })}
                      {renderRiskPicker({
                        idPrefix: 'jsa-gen-s' + (stepIndex + 1) + 'h' + (hazardIndex + 1) + '-residual',
                        label: 'Residual risk (with controls)',
                        optional: true,
                        likelihood: hazard.residualLikelihood,
                        severity: hazard.residualSeverity,
                        onChange: (residualLikelihood, residualSeverity) =>
                          updateHazard(step.id, hazard.id, current => ({ ...current, residualLikelihood, residualSeverity }))
                      })}
                    </div>
                    <div className='grid gap-2'>
                      <span className='text-sm font-medium'>Controls</span>
                      {hazard.controls.map(control => (
                        <div key={control.id} className='flex flex-col gap-2 sm:flex-row sm:items-center'>
                          <select
                            aria-label='Control level'
                            className={selectClass + ' mt-0 sm:w-44'}
                            value={control.type}
                            onChange={event =>
                              updateHazard(step.id, hazard.id, current => ({
                                ...current,
                                controls: current.controls.map(item =>
                                  item.id === control.id ? { ...item, type: event.target.value as JsaControlType } : item
                                )
                              }))
                            }
                          >
                            {CONTROL_HIERARCHY.map(type => (
                              <option key={type} value={type}>
                                {CONTROL_TYPE_LABELS[type]}
                              </option>
                            ))}
                          </select>
                          <Input
                            aria-label='Control'
                            className='grow'
                            placeholder='How is this hazard controlled?'
                            value={control.text}
                            onChange={event =>
                              updateHazard(step.id, hazard.id, current => ({
                                ...current,
                                controls: current.controls.map(item => (item.id === control.id ? { ...item, text: event.target.value } : item))
                              }))
                            }
                          />
                          <Button
                            type='button'
                            size='icon'
                            variant='ghost'
                            aria-label='Remove control'
                            onClick={() =>
                              updateHazard(step.id, hazard.id, current => ({
                                ...current,
                                controls: current.controls.filter(item => item.id !== control.id)
                              }))
                            }
                          >
                            <TbTrash />
                          </Button>
                        </div>
                      ))}
                      <div>
                        <Button
                          type='button'
                          size='sm'
                          variant='ghost'
                          onClick={() =>
                            updateHazard(step.id, hazard.id, current => ({
                              ...current,
                              controls: [...current.controls, { id: nextId(), type: 'administrative', text: '', origin: 'manual' }]
                            }))
                          }
                        >
                          <TbPlus className='mr-1' /> Add a control
                        </Button>
                      </div>
                    </div>
                  </div>
                ))}
                <div>
                  <Button
                    type='button'
                    size='sm'
                    variant='outline'
                    onClick={() => updateStep(step.id, current => ({ ...current, hazards: [...current.hazards, emptyHazard(nextId)] }))}
                  >
                    <TbPlus className='mr-1' /> Add a hazard
                  </Button>
                </div>

                {suggestions[step.id]?.length ? (
                  <div className='grid gap-2 rounded-md border border-violet-200 bg-violet-50/60 p-3' data-testid={'jsa-gen-suggestions-' + (stepIndex + 1)}>
                    <span className='text-sm font-semibold text-violet-950'>Forge AI suggestions for this step</span>
                    {suggestions[step.id].map((suggestion, index) => (
                      <div key={index} className='flex flex-col gap-2 rounded border bg-white p-2 sm:flex-row sm:items-start sm:justify-between'>
                        <div className='text-sm'>
                          <p className='font-medium'>{suggestion.description}</p>
                          <ul className='text-textSecondary mt-1 list-disc pl-5 text-xs'>
                            {suggestion.controls.map((control, controlIndex) => (
                              <li key={controlIndex}>
                                {CONTROL_TYPE_LABELS[control.type]}: {control.text}
                              </li>
                            ))}
                          </ul>
                        </div>
                        <div className='flex shrink-0 gap-1'>
                          <Button
                            type='button'
                            size='sm'
                            data-testid={'jsa-gen-accept-' + (stepIndex + 1) + '-' + (index + 1)}
                            onClick={() => {
                              update(acceptHazardSuggestion(draft, step.id, suggestion, nextId))
                              setSuggestions({ ...suggestions, [step.id]: suggestions[step.id].filter((_, i) => i !== index) })
                            }}
                          >
                            Add
                          </Button>
                          <Button
                            type='button'
                            size='sm'
                            variant='ghost'
                            onClick={() => setSuggestions({ ...suggestions, [step.id]: suggestions[step.id].filter((_, i) => i !== index) })}
                          >
                            Dismiss
                          </Button>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : null}
              </div>
            </div>
          ))}
          <div>
            <Button
              type='button'
              variant='outline'
              disabled={draft.steps.length >= 40}
              onClick={() => update({ ...draft, steps: [...draft.steps, emptyStep(nextId)] })}
              data-testid='jsa-gen-add-step'
            >
              <TbPlus className='mr-2' /> Add a step
            </Button>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>4. Required PPE</CardTitle>
          <CardDescription>The crew confirms this PPE during the pre-job briefing.</CardDescription>
        </CardHeader>
        <CardContent className='grid gap-3'>
          <div className='flex flex-wrap gap-2' data-testid='jsa-gen-ppe'>
            {draft.ppe.map(item => (
              <span key={item.id} className='inline-flex items-center gap-1 rounded-full border px-3 py-1 text-sm'>
                {item.label}
                {item.origin === 'ai' ? <span className='text-xs text-violet-700'>(AI)</span> : null}
                <button
                  type='button'
                  aria-label={'Remove ' + item.label}
                  className='text-textSecondary hover:text-destructive ml-1'
                  onClick={() => update({ ...draft, ppe: draft.ppe.filter(entry => entry.id !== item.id) })}
                >
                  ×
                </button>
              </span>
            ))}
            {!draft.ppe.length ? <span className='text-textSecondary text-sm'>No PPE listed yet.</span> : null}
          </div>
          <form
            className='flex gap-2'
            onSubmit={event => {
              event.preventDefault()
              addPpe(ppeInput)
              setPpeInput('')
            }}
          >
            <Input aria-label='Add PPE' placeholder='e.g. Safety glasses' value={ppeInput} onChange={event => setPpeInput(event.target.value)} />
            <Button type='submit' variant='outline' disabled={!ppeInput.trim()}>
              Add
            </Button>
          </form>
          {ppeSuggestions.length ? (
            <div className='flex flex-wrap items-center gap-2'>
              <span className='text-sm text-violet-950'>Forge AI suggests:</span>
              {ppeSuggestions.map(label => (
                <Button
                  key={label}
                  type='button'
                  size='sm'
                  variant='outline'
                  className='border-violet-300'
                  onClick={() => {
                    addPpe(label, 'ai')
                    setPpeSuggestions(ppeSuggestions.filter(item => item !== label))
                  }}
                >
                  <TbPlus className='mr-1' /> {label}
                </Button>
              ))}
            </div>
          ) : null}
        </CardContent>
      </Card>

      {errors.length ? (
        <div className='border-destructive/40 bg-destructive/5 rounded-lg border p-4 text-sm' role='alert' data-testid='jsa-gen-errors'>
          <p className='font-semibold'>Fix these before saving:</p>
          <ul className='mt-2 list-disc pl-5'>
            {errors.slice(0, 12).map(error => (
              <li key={error}>{error}</li>
            ))}
          </ul>
        </div>
      ) : null}

      <div className='flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-end'>
        <p className='text-textSecondary text-sm sm:mr-auto'>
          Saves as a draft. Crew sign-off happens on the JSA execution or the printed copy.
        </p>
        <Button type='button' onClick={submit} disabled={pending} data-testid='jsa-gen-save'>
          {pending ? 'Saving…' : 'Create draft JSA'}
        </Button>
      </div>
    </div>
  )
}

export default JsaGenerator
