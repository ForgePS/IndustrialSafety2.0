'use client'

import { useMemo, useState, useTransition, type ReactNode } from 'react'

import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@repo/ui/components/ui/card'
import { Input } from '@repo/ui/components/ui/input'
import { Label } from '@repo/ui/components/ui/label'
import { Textarea } from '@repo/ui/components/ui/textarea'
import { toast } from '@repo/ui/utils/toast'

import { JSA_LIKELIHOOD_LEVELS, JSA_SEVERITY_LEVELS } from '@/lib/forgeJsaRiskRules'
import { REVIEW_STAGE_LABELS, VALIDATION_CHECKLIST_ITEMS, regulatoryReferenceLabel, reviewDecisions, type ReviewStage } from '@/lib/forgeJsaWorkflowRules'
import { appPath } from '@/lib/appPath'

import { callJsaApi } from './jsaApi'
import { RiskBadge } from './JsaBadges'
import SignatureFields, { type SignatureValue } from './SignatureFields'

type Option = { id: string; label: string }

export type JsaBuilderProps = {
  workspace: any
  options: { locations: Option[]; departments: Option[]; areas: Option[]; assets: Option[]; personnel: Option[] }
  rights: {
    edit: boolean
    validate: boolean
    decide: boolean
    submit: boolean
    publish: boolean
    assign: boolean
    archive: boolean
    exportPdf: boolean
  }
  permitTypes: readonly { key: string; label: string }[]
  controlTypes: readonly string[]
  attachments: ReactNode

  /** The 5 x 5 matrix, shown with the job steps and with site validation. */
  riskMatrix: ReactNode
}

const SECTIONS = [
  ['general', '1. General'],
  ['steps', '2. Steps & hazards'],
  ['ppe', '3. PPE'],
  ['permits', '4. Permits'],
  ['emergency', '5. Emergency'],
  ['stopwork', '6. Stop-work'],
  ['references', '7. References'],
  ['validation', '8. Site validation'],
  ['approvals', '9. Approvals'],
  ['attachments', '10. Attachments']
] as const

const select = 'h-9 w-full rounded-md border border-input bg-background px-2 text-sm'

const Field = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className='flex flex-col gap-1'>
    <Label>{label}</Label>
    {children}
  </div>
)

const RatingSelect = ({ kind, value, onChange, disabled }: { kind: 'likelihood' | 'severity'; value: string; onChange: (v: string) => void; disabled?: boolean }) => (
  <select className={select} value={value} disabled={disabled} onChange={e => onChange(e.target.value)}>
    <option value=''>{kind === 'likelihood' ? 'Likelihood...' : 'Severity...'}</option>
    {(kind === 'likelihood' ? JSA_LIKELIHOOD_LEVELS : JSA_SEVERITY_LEVELS).map(level => (
      <option key={level.key} value={level.key}>
        {level.value} - {level.label}
      </option>
    ))}
  </select>
)

const JsaBuilder = ({ workspace, options, rights, permitTypes, controlTypes, attachments, riskMatrix }: JsaBuilderProps) => {
  const router = useRouter()
  const [section, setSection] = useState<(typeof SECTIONS)[number][0]>('general')
  const [pending, start] = useTransition()
  const jsa = workspace.jsa
  const editable = rights.edit && ['draft', 'changes_requested'].includes(jsa.status)
  const validating = rights.validate && jsa.status === 'site_validation'
  const base = '/api/jsas/' + jsa.id

  const run = (path: string, body: unknown, message = 'Saved.', method: 'POST' | 'PATCH' = 'POST') =>
    new Promise<boolean>(resolve =>
      start(async () => {
        const result = await callJsaApi(path, method, body)

        if (!result.ok) {
          toast('error', result.error)
          resolve(false)
          
return
        }

        toast('success', message)
        router.refresh()
        resolve(true)
      })
    )

  const content = (op: string, extra: Record<string, unknown>, message?: string) => run(base + '/content', { op, ...extra }, message)

  return (
    <div className='flex flex-col gap-4'>
      <nav className='flex flex-wrap gap-1' aria-label='JSA sections'>
        {SECTIONS.map(([key, label]) => (
          <Button key={key} size='sm' variant={section === key ? 'default' : 'outline'} onClick={() => setSection(key)}>
            {label}
          </Button>
        ))}
      </nav>
      {!editable && ['draft', 'changes_requested'].includes(jsa.status) ? (
        <p className='text-sm text-slate-600'>You can view this draft; editing needs the JSA edit permission.</p>
      ) : null}
      {!['draft', 'changes_requested'].includes(jsa.status) ? (
        <p className='rounded-md bg-slate-50 px-3 py-2 text-sm text-slate-700'>
          This revision is locked. Content can only change in a new revision{rights.edit && ['approved', 'active', 'suspended'].includes(jsa.status) ? ' (see Approvals)' : ''}.
        </p>
      ) : null}

      {section === 'general' ? <GeneralSection jsa={jsa} options={options} editable={editable} pending={pending} onSave={values => run(base, { values, expectedRowVersion: jsa.row_version }, 'Details saved.', 'PATCH')} /> : null}
      {section === 'steps' || section === 'validation' ? riskMatrix : null}
      {section === 'steps' ? <StepsSection workspace={workspace} editable={editable} pending={pending} controlTypes={controlTypes} content={content} /> : null}
      {section === 'ppe' ? <PpeSection workspace={workspace} editable={editable} pending={pending} content={content} /> : null}
      {section === 'permits' ? <PermitSection workspace={workspace} editable={editable} pending={pending} permitTypes={permitTypes} content={content} /> : null}
      {section === 'emergency' ? (
        <TextSection
          title='Emergency procedures'
          description='Alarm, evacuation, rescue (including confined-space or engulfment rescue), first aid and communication arrangements for this task.'
          field='emergency_procedures'
          jsa={jsa}
          editable={editable}
          pending={pending}
          onSave={values => run(base, { values, expectedRowVersion: jsa.row_version }, 'Emergency procedures saved.', 'PATCH')}
        />
      ) : null}
      {section === 'stopwork' ? (
        <TextSection
          title='Stop-work criteria'
          description='Conditions under which anyone must stop the work, one per line.'
          field='stop_work_criteria'
          jsa={jsa}
          editable={editable}
          pending={pending}
          onSave={values => run(base, { values, expectedRowVersion: jsa.row_version }, 'Stop-work criteria saved.', 'PATCH')}
        />
      ) : null}
      {section === 'references' ? <ReferenceSection workspace={workspace} editable={editable} pending={pending} content={content} /> : null}
      {section === 'validation' ? <ValidationSection workspace={workspace} validating={validating} editable={editable} pending={pending} run={run} base={base} onSaveRequirements={(values: Record<string, unknown>) => run(base, { values, expectedRowVersion: jsa.row_version }, 'Saved.', 'PATCH')} /> : null}
      {section === 'approvals' ? <ApprovalSection workspace={workspace} rights={rights} pending={pending} run={run} base={base} options={options} /> : null}
      {section === 'attachments' ? attachments : null}
    </div>
  )
}

// ------------------------------------------------------------------------------------------------ 1. general

const GeneralSection = ({ jsa, options, editable, pending, onSave }: { jsa: any; options: JsaBuilderProps['options']; editable: boolean; pending: boolean; onSave: (v: Record<string, unknown>) => void }) => {
  const [v, setV] = useState<Record<string, any>>({
    title: jsa.title || '',
    description: jsa.description || '',
    scope: jsa.scope || '',
    job_classification: jsa.job_classification || '',
    task_name: jsa.task_name || '',
    location_id: jsa.location_id || '',
    department_id: jsa.department_id || '',
    work_area_id: jsa.work_area_id || '',
    equipment_id: jsa.equipment_id || '',
    supervisor_personnel_id: jsa.supervisor_personnel_id || '',
    review_frequency_days: jsa.review_frequency_days ?? '',
    authorized_personnel_requirements: jsa.authorized_personnel_requirements || '',
    training_requirements_text: jsa.training_requirements_text || ''
  })

  const set = (k: string) => (e: { target: { value: string } }) => setV(prev => ({ ...prev, [k]: e.target.value }))

  const ref = (k: string, label: string, list: Option[]) => (
    <Field label={label}>
      <select className={select} value={v[k]} disabled={!editable} onChange={set(k)}>
        <option value=''>Not set</option>
        {list.map(o => (
          <option key={o.id} value={o.id}>
            {o.label}
          </option>
        ))}
      </select>
    </Field>
  )

  
return (
    <Card>
      <CardHeader>
        <CardTitle>General information</CardTitle>
        <CardDescription>Job, location and the people the JSA applies to.</CardDescription>
      </CardHeader>
      <CardContent className='grid gap-3 md:grid-cols-2'>
        <Field label='Title'>
          <Input value={v.title} disabled={!editable} onChange={set('title')} />
        </Field>
        <Field label='Task'>
          <Input value={v.task_name} disabled={!editable} onChange={set('task_name')} />
        </Field>
        <Field label='Job classification'>
          <Input value={v.job_classification} disabled={!editable} onChange={set('job_classification')} />
        </Field>
        <Field label='Review frequency (days)'>
          <Input type='number' min={30} max={1825} value={v.review_frequency_days} disabled={!editable} onChange={set('review_frequency_days')} />
        </Field>
        {ref('location_id', 'Facility', options.locations)}
        {ref('department_id', 'Department', options.departments)}
        {ref('work_area_id', 'Work area', options.areas)}
        {ref('equipment_id', 'Equipment', options.assets)}
        {ref('supervisor_personnel_id', 'Responsible supervisor', options.personnel)}
        <div className='md:col-span-2'>
          <Field label='Scope'>
            <Textarea rows={3} value={v.scope} disabled={!editable} onChange={set('scope')} />
          </Field>
        </div>
        <div className='md:col-span-2'>
          <Field label='Description'>
            <Textarea rows={2} value={v.description} disabled={!editable} onChange={set('description')} />
          </Field>
        </div>
        <Field label='Authorized personnel'>
          <Textarea rows={3} value={v.authorized_personnel_requirements} disabled={!editable} onChange={set('authorized_personnel_requirements')} />
        </Field>
        <Field label='Training requirements'>
          <Textarea rows={3} value={v.training_requirements_text} disabled={!editable} onChange={set('training_requirements_text')} />
        </Field>
        <p className='text-xs text-slate-500 md:col-span-2'>
          Listing training here does not record or replace it: workers still need valid training records and any required permits.
        </p>
        {editable ? (
          <div className='md:col-span-2'>
            <Button disabled={pending} onClick={() => onSave({ ...v, review_frequency_days: v.review_frequency_days === '' ? null : Number(v.review_frequency_days) })}>
              Save general information
            </Button>
          </div>
        ) : null}
      </CardContent>
    </Card>
  )
}

const TextSection = ({ title, description, field, jsa, editable, pending, onSave }: { title: string; description: string; field: string; jsa: any; editable: boolean; pending: boolean; onSave: (v: Record<string, unknown>) => void }) => {
  const [text, setText] = useState<string>(jsa[field] || '')

  
return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent className='flex flex-col gap-3'>
        <Textarea rows={8} value={text} disabled={!editable} onChange={e => setText(e.target.value)} />
        {editable ? (
          <Button className='self-start' disabled={pending} onClick={() => onSave({ [field]: text })}>
            Save
          </Button>
        ) : null}
      </CardContent>
    </Card>
  )
}

// ------------------------------------------------------------------------------------------------ 2. steps

type ContentFn = (op: string, extra: Record<string, unknown>, message?: string) => Promise<boolean>

const StepsSection = ({ workspace, editable, pending, controlTypes, content }: { workspace: any; editable: boolean; pending: boolean; controlTypes: readonly string[]; content: ContentFn }) => {
  const [newStep, setNewStep] = useState('')
  const steps: any[] = workspace.steps

  const move = (index: number, delta: number) => {
    const ids = steps.map(s => s.id)
    const [id] = ids.splice(index, 1)

    ids.splice(index + delta, 0, id)
    content('reorder_steps', { stepIds: ids }, 'Steps reordered.')
  }

  
return (
    <div className='flex flex-col gap-3'>
      {steps.length === 0 ? <p className='text-sm text-slate-600'>No steps yet. Add the job steps in the order they are performed.</p> : null}
      {steps.map((step, index) => (
        <StepCard
          key={step.id}
          step={step}
          index={index}
          last={index === steps.length - 1}
          hazards={workspace.hazards.filter((h: any) => h.step_id === step.id)}
          controls={workspace.controls}
          editable={editable}
          pending={pending}
          controlTypes={controlTypes}
          content={content}
          move={move}
        />
      ))}
      {editable ? (
        <Card>
          <CardContent className='flex flex-col gap-2 pt-6 sm:flex-row'>
            <Input placeholder='Next job step' value={newStep} onChange={e => setNewStep(e.target.value)} />
            <Button
              disabled={pending || !newStep.trim()}
              onClick={async () => {
                if (await content('add_step', { title: newStep }, 'Step added.')) setNewStep('')
              }}
            >
              Add step
            </Button>
          </CardContent>
        </Card>
      ) : null}
    </div>
  )
}

const StepCard = ({ step, index, last, hazards, controls, editable, pending, controlTypes, content, move }: any) => {
  const [title, setTitle] = useState(step.title)
  const [hazard, setHazard] = useState({ hazard_description: '', potential_consequence: '', likelihood_key: '', severity_key: '', residual_likelihood_key: '', residual_severity_key: '' })
  const setH = (k: string) => (value: string) => setHazard(prev => ({ ...prev, [k]: value }))

  
return (
    <Card>
      <CardHeader className='pb-2'>
        <div className='flex flex-wrap items-center gap-2'>
          <span className='text-sm font-semibold text-slate-500'>Step {step.step_number}</span>
          {editable ? (
            <>
              <Input className='max-w-md' value={title} onChange={(e: any) => setTitle(e.target.value)} />
              <Button size='sm' variant='outline' disabled={pending || title === step.title} onClick={() => content('update_step', { stepId: step.id, title }, 'Step saved.')}>
                Save
              </Button>
              <Button size='sm' variant='outline' disabled={pending || index === 0} onClick={() => move(index, -1)} aria-label='Move step up'>
                Up
              </Button>
              <Button size='sm' variant='outline' disabled={pending || last} onClick={() => move(index, 1)} aria-label='Move step down'>
                Down
              </Button>
              <Button size='sm' variant='outline' disabled={pending} onClick={() => content('duplicate_step', { stepId: step.id }, 'Step duplicated.')}>
                Duplicate
              </Button>
              <Button
                size='sm'
                variant='destructive'
                disabled={pending}
                onClick={() => window.confirm('Delete this step with its hazards and controls?') && content('delete_step', { stepId: step.id }, 'Step deleted.')}
              >
                Delete
              </Button>
            </>
          ) : (
            <CardTitle className='text-base'>{step.title}</CardTitle>
          )}
        </div>
      </CardHeader>
      <CardContent className='flex flex-col gap-3'>
        {hazards.length === 0 ? <p className='text-sm text-amber-700'>No hazards identified for this step.</p> : null}
        {hazards.map((h: any) => (
          <HazardRow key={h.id} hazard={h} controls={controls.filter((c: any) => c.hazard_id === h.id)} editable={editable} pending={pending} controlTypes={controlTypes} content={content} />
        ))}
        {editable ? (
          <div className='grid gap-2 rounded-md border border-dashed p-3 md:grid-cols-2'>
            <Input placeholder='Hazard' value={hazard.hazard_description} onChange={e => setH('hazard_description')(e.target.value)} />
            <Input placeholder='Potential consequence' value={hazard.potential_consequence} onChange={e => setH('potential_consequence')(e.target.value)} />
            <div className='grid grid-cols-2 gap-2'>
              <RatingSelect kind='likelihood' value={hazard.likelihood_key} onChange={setH('likelihood_key')} />
              <RatingSelect kind='severity' value={hazard.severity_key} onChange={setH('severity_key')} />
            </div>
            <div className='grid grid-cols-2 gap-2'>
              <RatingSelect kind='likelihood' value={hazard.residual_likelihood_key} onChange={setH('residual_likelihood_key')} />
              <RatingSelect kind='severity' value={hazard.residual_severity_key} onChange={setH('residual_severity_key')} />
            </div>
            <p className='text-xs text-slate-500 md:col-span-2'>Left: initial risk. Right: residual risk with controls. Scores are calculated by the server.</p>
            <Button
              className='md:col-span-2'
              disabled={pending || !hazard.hazard_description.trim()}
              onClick={async () => {
                if (await content('add_hazard', { stepId: step.id, values: hazard }, 'Hazard added.'))
                  setHazard({ hazard_description: '', potential_consequence: '', likelihood_key: '', severity_key: '', residual_likelihood_key: '', residual_severity_key: '' })
              }}
            >
              Add hazard
            </Button>
          </div>
        ) : null}
      </CardContent>
    </Card>
  )
}

const HazardRow = ({ hazard, controls, editable, pending, controlTypes, content }: any) => {
  const [ratings, setRatings] = useState({
    likelihood_key: hazard.likelihood_key || '',
    severity_key: hazard.severity_key || '',
    residual_likelihood_key: hazard.residual_likelihood_key || '',
    residual_severity_key: hazard.residual_severity_key || ''
  })

  const [control, setControl] = useState({ control_type: 'engineering', title: '', responsible_role: '', mandatory: false, verification_required: false, verification_method: '' })
  const dirty = Object.entries(ratings).some(([k, v]) => (hazard[k] || '') !== v)

  
return (
    <div className='rounded-md border p-3'>
      <div className='flex flex-wrap items-start justify-between gap-2'>
        <div>
          <p className='font-medium'>{hazard.hazard_description}</p>
          {hazard.potential_consequence ? <p className='text-sm text-slate-600'>Consequence: {hazard.potential_consequence}</p> : null}
        </div>
        <div className='flex flex-wrap items-center gap-2 text-xs'>
          <span>Initial</span>
          <RiskBadge band={hazard.risk_band_key} score={hazard.risk_score} />
          <span>Residual</span>
          <RiskBadge band={hazard.residual_band_key} score={hazard.residual_score} />
          <span>Validated</span>
          <RiskBadge band={hazard.validated_band_key} score={hazard.validated_score} />
        </div>
      </div>
      {editable ? (
        <div className='mt-2 grid gap-2 md:grid-cols-5'>
          <RatingSelect kind='likelihood' value={ratings.likelihood_key} onChange={v => setRatings(p => ({ ...p, likelihood_key: v }))} />
          <RatingSelect kind='severity' value={ratings.severity_key} onChange={v => setRatings(p => ({ ...p, severity_key: v }))} />
          <RatingSelect kind='likelihood' value={ratings.residual_likelihood_key} onChange={v => setRatings(p => ({ ...p, residual_likelihood_key: v }))} />
          <RatingSelect kind='severity' value={ratings.residual_severity_key} onChange={v => setRatings(p => ({ ...p, residual_severity_key: v }))} />
          <div className='flex gap-2'>
            <Button size='sm' variant='outline' disabled={pending || !dirty} onClick={() => content('update_hazard', { hazardId: hazard.id, values: ratings }, 'Risk updated.')}>
              Save risk
            </Button>
            <Button size='sm' variant='destructive' disabled={pending} onClick={() => window.confirm('Delete this hazard and its controls?') && content('delete_hazard', { hazardId: hazard.id }, 'Hazard deleted.')}>
              Delete
            </Button>
          </div>
        </div>
      ) : null}
      <ul className='mt-3 flex flex-col gap-1 text-sm'>
        {controls.length === 0 ? <li className='text-amber-700'>No controls for this hazard.</li> : null}
        {controls.map((c: any) => (
          <li key={c.id} className='flex flex-wrap items-center gap-2'>
            <span className='rounded bg-slate-100 px-1.5 py-0.5 text-xs uppercase'>{c.control_type}</span>
            <span>{c.title}</span>
            {c.mandatory ? <span className='text-xs font-semibold text-red-700'>Mandatory</span> : null}
            {c.verification_required ? <span className='text-xs text-slate-600'>Verify: {c.verification_method}</span> : null}
            <span className='text-xs text-slate-500'>({String(c.control_status).replace(/_/g, ' ')})</span>
            {editable ? (
              <Button size='sm' variant='ghost' disabled={pending} onClick={() => content('delete_control', { controlId: c.id }, 'Control removed.')}>
                Remove
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
      {editable ? (
        <div className='mt-2 grid gap-2 md:grid-cols-6'>
          <select className={select} value={control.control_type} onChange={e => setControl(p => ({ ...p, control_type: e.target.value }))}>
            {controlTypes.map((t: string) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>
          <Input className='md:col-span-2' placeholder='Control' value={control.title} onChange={e => setControl(p => ({ ...p, title: e.target.value }))} />
          <Input placeholder='Responsible role' value={control.responsible_role} onChange={e => setControl(p => ({ ...p, responsible_role: e.target.value }))} />
          <label className='flex items-center gap-1 text-sm'>
            <input type='checkbox' checked={control.mandatory} onChange={e => setControl(p => ({ ...p, mandatory: e.target.checked }))} /> Mandatory
          </label>
          <label className='flex items-center gap-1 text-sm'>
            <input type='checkbox' checked={control.verification_required} onChange={e => setControl(p => ({ ...p, verification_required: e.target.checked }))} /> Verify on site
          </label>
          {control.verification_required ? (
            <Input className='md:col-span-4' placeholder='How the control is verified' value={control.verification_method} onChange={e => setControl(p => ({ ...p, verification_method: e.target.value }))} />
          ) : null}
          <Button
            size='sm'
            disabled={pending || !control.title.trim()}
            onClick={async () => {
              if (await content('add_control', { hazardId: hazard.id, values: control }, 'Control added.'))
                setControl({ control_type: 'engineering', title: '', responsible_role: '', mandatory: false, verification_required: false, verification_method: '' })
            }}
          >
            Add control
          </Button>
        </div>
      ) : null}
    </div>
  )
}

// ------------------------------------------------------------------------------------------------ 3-4. PPE, permits

const PpeSection = ({ workspace, editable, pending, content }: { workspace: any; editable: boolean; pending: boolean; content: ContentFn }) => {
  const [v, setV] = useState({ ppe_type_key: '', label: '', required: true, conditional_requirement: '', inspection_requirements: '' })

  
return (
    <Card>
      <CardHeader>
        <CardTitle>Personal protective equipment</CardTitle>
        <CardDescription>Required and conditional PPE with inspection requirements.</CardDescription>
      </CardHeader>
      <CardContent className='flex flex-col gap-3'>
        <ul className='flex flex-col gap-1 text-sm'>
          {workspace.ppe.length === 0 ? <li className='text-amber-700'>No PPE recorded.</li> : null}
          {workspace.ppe.map((p: any) => (
            <li key={p.id} className='flex flex-wrap items-center gap-2'>
              <span className='font-medium'>{p.label}</span>
              <span className='text-xs text-slate-600'>{p.required ? 'Required' : 'When: ' + p.conditional_requirement}</span>
              {p.inspection_requirements ? <span className='text-xs text-slate-600'>Inspect: {p.inspection_requirements}</span> : null}
              {editable ? (
                <Button size='sm' variant='ghost' disabled={pending} onClick={() => content('delete_ppe', { id: p.id }, 'PPE removed.')}>
                  Remove
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
        {editable ? (
          <div className='grid gap-2 md:grid-cols-2'>
            <select className={select} value={v.ppe_type_key} onChange={e => setV(p => ({ ...p, ppe_type_key: e.target.value }))}>
              <option value=''>PPE type...</option>
              {workspace.ppeTypes.map((t: any) => (
                <option key={t.ppe_key} value={t.ppe_key}>
                  {t.label}
                </option>
              ))}
            </select>
            <Input placeholder='Specification (e.g. ANSI Z87.1, cut level A4)' value={v.label} onChange={e => setV(p => ({ ...p, label: e.target.value }))} />
            <label className='flex items-center gap-2 text-sm'>
              <input type='checkbox' checked={!v.required} onChange={e => setV(p => ({ ...p, required: !e.target.checked }))} /> Conditional
            </label>
            {!v.required ? <Input placeholder='Required when...' value={v.conditional_requirement} onChange={e => setV(p => ({ ...p, conditional_requirement: e.target.value }))} /> : <span />}
            <Input className='md:col-span-2' placeholder='Inspection before use' value={v.inspection_requirements} onChange={e => setV(p => ({ ...p, inspection_requirements: e.target.value }))} />
            <Button
              className='self-start'
              disabled={pending || (!v.ppe_type_key && !v.label.trim())}
              onClick={async () => {
                if (await content('add_ppe', { values: v }, 'PPE added.')) setV({ ppe_type_key: '', label: '', required: true, conditional_requirement: '', inspection_requirements: '' })
              }}
            >
              Add PPE
            </Button>
          </div>
        ) : null}
      </CardContent>
    </Card>
  )
}

const PermitSection = ({ workspace, editable, pending, permitTypes, content }: { workspace: any; editable: boolean; pending: boolean; permitTypes: readonly { key: string; label: string }[]; content: ContentFn }) => {
  const [v, setV] = useState({ permit_type_key: '', required: true, conditional_requirement: '', verification_requirements: '' })
  const label = (key: string) => permitTypes.find(p => p.key === key)?.label || key

  
return (
    <Card>
      <CardHeader>
        <CardTitle>Permits</CardTitle>
        <CardDescription>Permits this work needs. A JSA does not replace a permit: each required permit is verified at the pre-job briefing.</CardDescription>
      </CardHeader>
      <CardContent className='flex flex-col gap-3'>
        <ul className='flex flex-col gap-1 text-sm'>
          {workspace.permits.length === 0 ? <li className='text-slate-600'>No permits recorded. Record a permit with &quot;Other&quot; or confirm none applies during site validation.</li> : null}
          {workspace.permits.map((p: any) => (
            <li key={p.id} className='flex flex-wrap items-center gap-2'>
              <span className='font-medium'>{label(p.permit_type_key)}</span>
              <span className='text-xs text-slate-600'>{p.required ? 'Required' : 'When: ' + p.conditional_requirement}</span>
              {p.verification_requirements ? <span className='text-xs text-slate-600'>Verify: {p.verification_requirements}</span> : null}
              {editable ? (
                <Button size='sm' variant='ghost' disabled={pending} onClick={() => content('delete_permit', { id: p.id }, 'Permit removed.')}>
                  Remove
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
        {editable ? (
          <div className='grid gap-2 md:grid-cols-2'>
            <select className={select} value={v.permit_type_key} onChange={e => setV(p => ({ ...p, permit_type_key: e.target.value }))}>
              <option value=''>Permit type...</option>
              {permitTypes.map(t => (
                <option key={t.key} value={t.key}>
                  {t.label}
                </option>
              ))}
            </select>
            <label className='flex items-center gap-2 text-sm'>
              <input type='checkbox' checked={!v.required} onChange={e => setV(p => ({ ...p, required: !e.target.checked }))} /> Conditional
            </label>
            {!v.required ? <Input placeholder='Required when...' value={v.conditional_requirement} onChange={e => setV(p => ({ ...p, conditional_requirement: e.target.value }))} /> : null}
            <Input className='md:col-span-2' placeholder='Verification before work starts' value={v.verification_requirements} onChange={e => setV(p => ({ ...p, verification_requirements: e.target.value }))} />
            <Button
              className='self-start'
              disabled={pending || !v.permit_type_key}
              onClick={async () => {
                if (await content('add_permit', { values: v }, 'Permit added.')) setV({ permit_type_key: '', required: true, conditional_requirement: '', verification_requirements: '' })
              }}
            >
              Add permit
            </Button>
          </div>
        ) : null}
      </CardContent>
    </Card>
  )
}

// ------------------------------------------------------------------------------------------------ 7. references

const ReferenceSection = ({ workspace, editable, pending, content }: { workspace: any; editable: boolean; pending: boolean; content: ContentFn }) => {
  const [libraryId, setLibraryId] = useState('')
  const [applicability, setApplicability] = useState('')
  const [custom, setCustom] = useState({ regulatory_authority: '', standard_number: '', section_number: '', edition: '', applicability: '', source_url: '' })

  
return (
    <Card>
      <CardHeader>
        <CardTitle>Regulatory references</CardTitle>
        <CardDescription>
          References point to requirements to review. They are not applied automatically, do not establish applicability, and do not certify compliance. 29 CFR 1910.272
          applicability differs between grain elevators and rice mills: confirm it for each facility.
        </CardDescription>
      </CardHeader>
      <CardContent className='flex flex-col gap-3'>
        <ul className='flex flex-col gap-1 text-sm'>
          {workspace.references.length === 0 ? <li className='text-slate-600'>No references recorded.</li> : null}
          {workspace.references.map((r: any) => (
            <li key={r.id} className='flex flex-wrap items-center gap-2'>
              <span className='font-medium'>
                {regulatoryReferenceLabel(r.regulatory_authority, r.standard_number)}
                {r.section_number ? ' ' + r.section_number : ''}
              </span>
              {r.applicability ? <span className='text-xs text-slate-600'>{r.applicability}</span> : null}
              <span className='text-xs text-slate-500'>Scope: {String(r.facility_scope).replace(/_/g, ' ')}</span>
              {!r.verified_date ? <span className='text-xs text-amber-700'>Edition and applicability not verified</span> : null}
              {r.source_url ? (
                <a className='text-xs text-primary underline' href={r.source_url} target='_blank' rel='noreferrer'>
                  Source
                </a>
              ) : null}
              {editable ? (
                <Button size='sm' variant='ghost' disabled={pending} onClick={() => content('delete_reference', { id: r.id }, 'Reference removed.')}>
                  Remove
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
        {editable ? (
          <>
            <div className='grid gap-2 md:grid-cols-3'>
              <select className={select + ' md:col-span-2'} value={libraryId} onChange={e => setLibraryId(e.target.value)}>
                <option value=''>From the reference library...</option>
                {workspace.library.map((l: any) => (
                  <option key={l.id} value={l.id}>
                    {regulatoryReferenceLabel(l.regulatory_authority, l.standard_number)} - {l.title}
                    {l.facility_scope !== 'all' ? ' (' + String(l.facility_scope).replace(/_/g, ' ') + ')' : ''}
                  </option>
                ))}
              </select>
              <Input placeholder='Why it applies to this task' value={applicability} onChange={e => setApplicability(e.target.value)} />
              <Button
                className='self-start'
                disabled={pending || !libraryId}
                onClick={async () => {
                  if (await content('add_reference', { values: { library_id: libraryId, applicability } }, 'Reference added.')) {
                    setLibraryId('')
                    setApplicability('')
                  }
                }}
              >
                Add from library
              </Button>
            </div>
            <div className='grid gap-2 md:grid-cols-3'>
              <Input placeholder='Authority (e.g. State OSHA)' value={custom.regulatory_authority} onChange={e => setCustom(p => ({ ...p, regulatory_authority: e.target.value }))} />
              <Input placeholder='Standard number' value={custom.standard_number} onChange={e => setCustom(p => ({ ...p, standard_number: e.target.value }))} />
              <Input placeholder='Section' value={custom.section_number} onChange={e => setCustom(p => ({ ...p, section_number: e.target.value }))} />
              <Input placeholder='Edition' value={custom.edition} onChange={e => setCustom(p => ({ ...p, edition: e.target.value }))} />
              <Input placeholder='Applicability' value={custom.applicability} onChange={e => setCustom(p => ({ ...p, applicability: e.target.value }))} />
              <Input placeholder='https:// source' value={custom.source_url} onChange={e => setCustom(p => ({ ...p, source_url: e.target.value }))} />
              <Button
                className='self-start'
                variant='outline'
                disabled={pending || !custom.regulatory_authority.trim() || !custom.standard_number.trim()}
                onClick={async () => {
                  if (await content('add_reference', { values: custom }, 'Reference added.'))
                    setCustom({ regulatory_authority: '', standard_number: '', section_number: '', edition: '', applicability: '', source_url: '' })
                }}
              >
                Add state / local reference
              </Button>
            </div>
          </>
        ) : null}
      </CardContent>
    </Card>
  )
}

// ------------------------------------------------------------------------------------------------ 8. site validation

const ValidationSection = ({ workspace, validating, editable, pending, run, base, onSaveRequirements }: any) => {
  const jsa = workspace.jsa
  const checklist = jsa.site_validation_checklist || {}
  const [requirements, setRequirements] = useState<string>(jsa.site_validation_requirements || '')
  const [evidence, setEvidence] = useState<string>(jsa.validation_evidence || '')
  const [notes, setNotes] = useState<Record<string, string>>(Object.fromEntries(VALIDATION_CHECKLIST_ITEMS.map(i => [i.key, checklist[i.key]?.notes || ''])))

  
return (
    <div className='flex flex-col gap-3'>
      <Card>
        <CardHeader>
          <CardTitle>Site-specific validation</CardTitle>
          <CardDescription>
            Status: {String(jsa.validation_status).replace(/_/g, ' ')}. Validation is recorded by a qualified person at the work location while the JSA is in site validation.
          </CardDescription>
        </CardHeader>
        <CardContent className='flex flex-col gap-3'>
          <Field label='Validation requirements for this task'>
            <Textarea rows={4} value={requirements} disabled={!editable} onChange={e => setRequirements(e.target.value)} />
          </Field>
          {editable ? (
            <Button className='self-start' disabled={pending} onClick={() => onSaveRequirements({ site_validation_requirements: requirements })}>
              Save requirements
            </Button>
          ) : null}
          <div className='flex flex-col gap-2'>
            {VALIDATION_CHECKLIST_ITEMS.map(item => {
              const current = checklist[item.key]?.status || 'pending'

              
return (
                <div key={item.key} className='grid gap-2 rounded-md border p-2 md:grid-cols-[1fr_160px_1fr_auto] md:items-center'>
                  <span className='text-sm'>{item.label}</span>
                  <span className={'text-xs font-semibold ' + (current === 'pending' ? 'text-amber-700' : 'text-emerald-700')}>{current.replace(/_/g, ' ')}</span>
                  {validating ? (
                    <>
                      <Input placeholder='Notes / evidence reference' value={notes[item.key]} onChange={e => setNotes(p => ({ ...p, [item.key]: e.target.value }))} />
                      <div className='flex gap-1'>
                        <Button size='sm' disabled={pending} onClick={() => run(base + '/validate', { op: 'item', key: item.key, status: 'complete', notes: notes[item.key] })}>
                          Complete
                        </Button>
                        <Button size='sm' variant='outline' disabled={pending} onClick={() => run(base + '/validate', { op: 'item', key: item.key, status: 'not_applicable', notes: notes[item.key] })}>
                          N/A
                        </Button>
                      </div>
                    </>
                  ) : (
                    <span className='text-xs text-slate-600 md:col-span-2'>{checklist[item.key]?.notes || ''}</span>
                  )}
                </div>
              )
            })}
          </div>
          <Field label='Supporting evidence'>
            <Textarea rows={3} value={evidence} disabled={!validating} onChange={e => setEvidence(e.target.value)} />
          </Field>
          {validating ? (
            <Button className='self-start' variant='outline' disabled={pending} onClick={() => run(base + '/validate', { op: 'evidence', evidence })}>
              Save evidence notes
            </Button>
          ) : null}
        </CardContent>
      </Card>
      {validating ? <ValidatedRisk workspace={workspace} pending={pending} run={run} base={base} /> : null}
    </div>
  )
}

const ValidatedRisk = ({ workspace, pending, run, base }: any) => {
  const [ratings, setRatings] = useState<Record<string, { l: string; s: string; n: string }>>(
    Object.fromEntries(workspace.hazards.map((h: any) => [h.id, { l: h.validated_likelihood_key || '', s: h.validated_severity_key || '', n: h.validation_notes || '' }]))
  )

  
return (
    <Card>
      <CardHeader>
        <CardTitle>Validated residual risk and control verification</CardTitle>
        <CardDescription>Rate the residual risk as observed on site and verify each control. Mandatory safeguards must be verified before approval.</CardDescription>
      </CardHeader>
      <CardContent className='flex flex-col gap-3'>
        {workspace.hazards.map((h: any) => (
          <div key={h.id} className='rounded-md border p-3'>
            <div className='flex flex-wrap items-center justify-between gap-2'>
              <span className='font-medium'>{h.hazard_description}</span>
              <RiskBadge band={h.validated_band_key} score={h.validated_score} />
            </div>
            <div className='mt-2 grid gap-2 md:grid-cols-4'>
              <RatingSelect kind='likelihood' value={ratings[h.id]?.l || ''} onChange={v => setRatings(p => ({ ...p, [h.id]: { ...p[h.id], l: v } }))} />
              <RatingSelect kind='severity' value={ratings[h.id]?.s || ''} onChange={v => setRatings(p => ({ ...p, [h.id]: { ...p[h.id], s: v } }))} />
              <Input placeholder='Observation' value={ratings[h.id]?.n || ''} onChange={e => setRatings(p => ({ ...p, [h.id]: { ...p[h.id], n: e.target.value } }))} />
              <Button
                size='sm'
                disabled={pending}
                onClick={() =>
                  run(base + '/validate', { op: 'risk', hazardId: h.id, values: { validated_likelihood_key: ratings[h.id]?.l, validated_severity_key: ratings[h.id]?.s, validation_notes: ratings[h.id]?.n } }, 'Validated risk saved.')
                }
              >
                Save
              </Button>
            </div>
            <ul className='mt-2 flex flex-col gap-1 text-sm'>
              {workspace.controls
                .filter((c: any) => c.hazard_id === h.id)
                .map((c: any) => (
                  <ControlVerify key={c.id} control={c} pending={pending} run={run} base={base} />
                ))}
            </ul>
          </div>
        ))}
      </CardContent>
    </Card>
  )
}

const ControlVerify = ({ control, pending, run, base }: any) => {
  const [note, setNote] = useState(control.verification_notes || '')
  const send = (status: string) => run(base + '/validate', { op: 'control', controlId: control.id, control_status: status, verification_notes: note }, 'Control updated.')

  
return (
    <li className='flex flex-wrap items-center gap-2'>
      <span>{control.title}</span>
      {control.mandatory ? <span className='text-xs font-semibold text-red-700'>Mandatory</span> : null}
      <span className='text-xs text-slate-500'>{String(control.control_status).replace(/_/g, ' ')}</span>
      <Input className='h-8 max-w-xs' placeholder='Verification note' value={note} onChange={e => setNote(e.target.value)} />
      <Button size='sm' variant='outline' disabled={pending} onClick={() => send('verified')}>
        Verified
      </Button>
      <Button size='sm' variant='outline' disabled={pending} onClick={() => send('not_verified')}>
        Not in place
      </Button>
      {!control.mandatory ? (
        <Button size='sm' variant='ghost' disabled={pending} onClick={() => send('not_applicable')}>
          N/A
        </Button>
      ) : null}
    </li>
  )
}

// ------------------------------------------------------------------------------------------------ 9. approvals

const ApprovalSection = ({ workspace, rights, pending, run, base, options }: any) => {
  const jsa = workspace.jsa
  const stage = jsa.status as ReviewStage
  const inReview = ['site_validation', 'supervisor_review', 'safety_manager_review'].includes(stage)
  const decisions = inReview ? reviewDecisions(stage) : []
  const [decision, setDecision] = useState<string>('')
  const [comments, setComments] = useState('')
  const [signature, setSignature] = useState<SignatureValue>({ signatureName: '', signatureMethod: 'typed_name', signatureData: null })
  const [revisionSummary, setRevisionSummary] = useState('')
  const [assignees, setAssignees] = useState<string[]>([])
  const [dueDate, setDueDate] = useState('')
  const [extraStage, setExtraStage] = useState('')
  const chosen = decisions.find(d => d.decision === decision)
  const stagesSigned = useMemo(() => new Set(workspace.approvals.filter((a: any) => a.review_cycle === jsa.review_cycle && a.decision === 'approved').map((a: any) => a.approval_stage)), [workspace.approvals, jsa.review_cycle])

  return (
    <div className='flex flex-col gap-3'>
      <Card>
        <CardHeader>
          <CardTitle>Approval gates</CardTitle>
          <CardDescription>
            {workspace.blockers.length
              ? 'These items block ' + (workspace.blockerTarget === 'validation_complete' ? 'completing site validation' : 'approval') + '. They are checked again by the server.'
              : 'No open gates for the next step.'}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <ul className='flex list-disc flex-col gap-1 pl-5 text-sm'>
            {workspace.blockers.map((b: any, i: number) => (
              <li key={b.code + i} className='text-red-700'>
                {b.message}
              </li>
            ))}
          </ul>
        </CardContent>
      </Card>

      {inReview && rights.decide ? (
        <Card>
          <CardHeader>
            <CardTitle>{REVIEW_STAGE_LABELS[stage]}: your decision</CardTitle>
            <CardDescription>Approval and validation are electronically signed. Returning or rejecting needs a comment.</CardDescription>
          </CardHeader>
          <CardContent className='flex flex-col gap-3'>
            <div className='flex flex-wrap gap-2'>
              {decisions.map(d => (
                <Button key={d.decision} variant={decision === d.decision ? 'default' : 'outline'} onClick={() => setDecision(d.decision)}>
                  {d.label}
                </Button>
              ))}
            </div>
            {decision ? (
              <>
                <Field label={chosen?.needsComment ? 'Comment (required)' : 'Comment'}>
                  <Textarea rows={3} value={comments} onChange={e => setComments(e.target.value)} />
                </Field>
                {chosen?.signed ? <SignatureFields onChange={setSignature} /> : null}
                <Button
                  className='self-start'
                  disabled={pending || (chosen?.needsComment && !comments.trim()) || (chosen?.signed && signature.signatureName.trim().length < 2)}
                  onClick={() =>
                    run(base + '/review', { stage, decision, comments, ...(chosen?.signed ? signature : {}), expectedRowVersion: jsa.row_version }, 'Decision recorded.')
                  }
                >
                  Record decision
                </Button>
              </>
            ) : null}
            {stage === 'safety_manager_review' && workspace.settings.additional_approval_stages.length ? (
              <div className='flex flex-col gap-2 border-t pt-3'>
                <Label>Additional approval stages (signed before final approval)</Label>
                <div className='flex flex-wrap gap-2 text-sm'>
                  {workspace.settings.additional_approval_stages.map((s: string) => (
                    <span key={s} className={stagesSigned.has(s) ? 'text-emerald-700' : 'text-amber-700'}>
                      {s.replace(/_/g, ' ')}: {stagesSigned.has(s) ? 'signed' : 'pending'}
                    </span>
                  ))}
                </div>
                <select className={select} value={extraStage} onChange={e => setExtraStage(e.target.value)}>
                  <option value=''>Sign an additional stage...</option>
                  {workspace.settings.additional_approval_stages
                    .filter((s: string) => !stagesSigned.has(s))
                    .map((s: string) => (
                      <option key={s} value={s}>
                        {s.replace(/_/g, ' ')}
                      </option>
                    ))}
                </select>
                {extraStage ? (
                  <>
                    <SignatureFields onChange={setSignature} />
                    <Button
                      className='self-start'
                      disabled={pending || signature.signatureName.trim().length < 2}
                      onClick={() => run(base + '/approve', { stage: extraStage, comments, ...signature, expectedRowVersion: jsa.row_version }, 'Stage approval recorded.')}
                    >
                      Sign {extraStage.replace(/_/g, ' ')}
                    </Button>
                  </>
                ) : null}
              </div>
            ) : null}
          </CardContent>
        </Card>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>Lifecycle</CardTitle>
        </CardHeader>
        <CardContent className='flex flex-wrap gap-2'>
          {rights.submit && ['draft', 'changes_requested'].includes(jsa.status) ? (
            <Button disabled={pending} onClick={() => run(base + '/submit', { expectedRowVersion: jsa.row_version }, 'Sent to site validation.')}>
              Submit for site validation
            </Button>
          ) : null}
          {rights.publish && jsa.status === 'approved' ? (
            <Button disabled={pending} onClick={() => window.confirm('Publish this revision for field use? The current active revision will be superseded.') && run(base + '/publish', { expectedRowVersion: jsa.row_version }, 'Published.')}>
              Publish for field use
            </Button>
          ) : null}
          {rights.publish && jsa.status === 'active' ? <SuspendButton pending={pending} onSuspend={(comment: string) => run(base + '/suspend', { comment, expectedRowVersion: jsa.row_version }, 'Suspended.')} /> : null}
          {rights.publish && jsa.status === 'suspended' ? (
            <Button variant='outline' disabled={pending} onClick={() => run(base + '/suspend', { action: 'reinstate', expectedRowVersion: jsa.row_version }, 'Reinstated as approved.')}>
              Reinstate
            </Button>
          ) : null}
          {rights.edit && ['approved', 'active', 'suspended'].includes(jsa.status) ? (
            <div className='flex w-full flex-col gap-2 sm:flex-row'>
              <Input placeholder='What changes in the new revision?' value={revisionSummary} onChange={e => setRevisionSummary(e.target.value)} />
              <Button
                variant='outline'
                disabled={pending || !revisionSummary.trim()}
                onClick={async () => {
                  const result = await callJsaApi(base + '/revisions', 'POST', { changeSummary: revisionSummary })

                  if (!result.ok) return toast('error', result.error)
                  toast('success', 'Draft revision created.')
                  window.location.href = appPath('/jsas/' + result.data.jsaId + '/manage')
                }}
              >
                Create new revision
              </Button>
            </div>
          ) : null}
          {rights.exportPdf ? (
            <Button variant='outline' asChild>
              <a href={appPath(base + '/export')}>Download PDF (this revision)</a>
            </Button>
          ) : null}
        </CardContent>
      </Card>

      {rights.assign ? (
        <Card>
          <CardHeader>
            <CardTitle>Assign employees</CardTitle>
            <CardDescription>Assigned employees acknowledge the current active revision; a new revision needs a new acknowledgment.</CardDescription>
          </CardHeader>
          <CardContent className='flex flex-col gap-2'>
            <select multiple className='h-40 w-full rounded-md border p-2 text-sm' value={assignees} onChange={e => setAssignees(Array.from(e.target.selectedOptions).map(o => o.value))}>
              {options.personnel.map((p: Option) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </select>
            <div className='flex flex-col gap-2 sm:flex-row'>
              <Input type='date' value={dueDate} onChange={e => setDueDate(e.target.value)} />
              <Button
                disabled={pending || !assignees.length}
                onClick={async () => {
                  if (await run(base + '/assign', { personnelIds: assignees, dueDate: dueDate || null }, 'Assigned.')) setAssignees([])
                }}
              >
                Assign {assignees.length || ''}
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>Review history</CardTitle>
        </CardHeader>
        <CardContent>
          <ul className='flex flex-col gap-2 text-sm'>
            {workspace.approvals.length === 0 ? <li className='text-slate-600'>No review decisions yet.</li> : null}
            {workspace.approvals.map((a: any) => (
              <li key={a.id} className='border-b pb-1'>
                <span className='font-medium'>Cycle {a.review_cycle}</span> · {String(a.approval_stage).replace(/_/g, ' ')} · {String(a.decision).replace(/_/g, ' ')}
                {a.signature_name ? ' · signed by ' + a.signature_name + ' at ' + new Date(a.signed_at).toLocaleString() : ''}
                {a.comments ? <div className='text-slate-600'>{a.comments}</div> : null}
                {a.signature_reference ? <div className='font-mono text-[10px] text-slate-400'>{a.signature_reference}</div> : null}
              </li>
            ))}
          </ul>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Revisions</CardTitle>
        </CardHeader>
        <CardContent>
          <ul className='flex flex-col gap-1 text-sm'>
            {workspace.revisions.map((r: any) => (
              <li key={r.id}>
                <a className={r.id === jsa.id ? 'font-semibold' : 'text-primary underline'} href={appPath('/jsas/' + r.id + '/manage')}>
                  Rev {r.revision_label}
                </a>{' '}
                · {String(r.status).replace(/_/g, ' ')}
                {r.effective_at ? ' · effective ' + String(r.effective_at).slice(0, 10) : ''}
              </li>
            ))}
          </ul>
        </CardContent>
      </Card>
    </div>
  )
}

const SuspendButton = ({ pending, onSuspend }: { pending: boolean; onSuspend: (comment: string) => void }) => {
  const [open, setOpen] = useState(false)
  const [reason, setReason] = useState('')

  if (!open)
    return (
      <Button variant='destructive' disabled={pending} onClick={() => setOpen(true)}>
        Suspend
      </Button>
    )
  
return (
    <div className='flex w-full flex-col gap-2 sm:flex-row'>
      <Input placeholder='Reason for suspension' value={reason} onChange={e => setReason(e.target.value)} />
      <Button variant='destructive' disabled={pending || !reason.trim()} onClick={() => onSuspend(reason)}>
        Confirm suspension
      </Button>
    </div>
  )
}

export default JsaBuilder
