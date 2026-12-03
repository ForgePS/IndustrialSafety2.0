import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'

import {
  addControl,
  addHazard,
  addStep,
  approvePlan,
  deleteDraftPlan,
  recordVerification,
  removePlanItem,
  retirePlan,
  returnPlan,
  submitPlan,
  updatePlan
} from '@/app/(back)/food-safety/actions'
import ActionButton from '@/components/food-safety/ActionButton'
import FoodForm from '@/components/food-safety/FoodForm'
import {
  ActivityList,
  Empty,
  Facts,
  FoodHeader,
  Pill,
  RecordLink,
  Section,
  Table,
  Td,
  fmtDate,
  fmtTime
} from '@/components/food-safety/ui'
import {
  foodLocations,
  foodPage,
  listActivity,
  listProducts,
  loadMembers,
  loadPlan,
  options
} from '@/lib/forgeFoodSafety'
import {
  CONTROL_TYPES,
  HAZARD_TYPES,
  MEASURE_TYPES,
  RISK_LEVELS,
  STEP_TYPES,
  VERIFICATION_TYPES,
  allergenLabel,
  controlTypeLabel,
  describeLimits,
  deviationStatusLabel,
  frequencyLabel,
  hazardTypeLabel,
  planStatusLabel,
  riskLabel,
  stepTypeLabel,
  verificationTypeLabel
} from '@/lib/forgeFoodSafetyRules'

export const metadata: Metadata = { title: 'Food safety plan' }

/**
 * Slice 16: one version of a food safety plan. A draft is edited here (steps, hazard analysis, controls) and
 * submitted; someone else approves it. Approved versions are read-only: monitoring and verification run against
 * them, and a revision starts from an approved change request.
 */
const PlanPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params
  const { organizationId, rights, timeZone } = await foodPage()
  const found = await loadPlan(organizationId, rights, id)

  if (!found) notFound()

  const {
    plan,
    products,
    steps,
    hazards,
    controls,
    versions,
    verifications,
    deviations,
    readiness,
    names,
    canManage,
    canApprove,
    canVerify
  } = found

  const draft = plan.status === 'draft'
  const editable = draft && canManage

  const [activity, allProducts, members, locations] = await Promise.all([
    listActivity(organizationId, 'plan', plan.id),
    editable ? listProducts(organizationId) : Promise.resolve([]),
    editable ? loadMembers(organizationId) : Promise.resolve([]),
    editable ? foodLocations(organizationId, rights.manage) : Promise.resolve([])
  ])

  const stepOptions = options(steps, row => `${row.sequence}. ${row.name}`)
  const hazardOptions = options(hazards, row => `${hazardTypeLabel(row.hazard_type)}: ${row.description}`)
  const stepName = new Map<string, string>(steps.map((step: any) => [step.id, `${step.sequence}. ${step.name}`]))
  const remove = (kind: string, itemId: string) => removePlanItem.bind(null, plan.id, kind, itemId)

  return (
    <div className='flex flex-col gap-6'>
      <FoodHeader
        title={`${plan.plan_number} v${plan.version} · ${plan.title}`}
        current='plans'
        rights={rights}
        actions={
          <>
            {editable ? (
              <ActionButton
                action={submitPlan.bind(null, plan.id)}
                label='Submit for approval'
                confirm='Submit this plan for approval? It is locked while in review.'
              />
            ) : null}
            {plan.status === 'in_review' && canApprove ? (
              <ActionButton
                action={approvePlan.bind(null, plan.id)}
                label='Approve plan'
                confirm='Approve this plan? It takes effect now and supersedes the previous version.'
              />
            ) : null}
            {editable ? (
              <ActionButton
                action={deleteDraftPlan.bind(null, plan.id)}
                label='Delete draft'
                variant='outline'
                confirm='Delete this draft and its content?'
              />
            ) : null}
          </>
        }
      />

      <Section title='Plan' name='plan-facts'>
        <div className='flex items-center gap-2'>
          <Pill status={plan.status} label={planStatusLabel(plan.status)} />
          {plan.return_reason && draft ? (
            <span className='text-warning text-sm'>Sent back: {plan.return_reason}</span>
          ) : null}
        </div>
        <Facts
          items={[
            ['Facility', plan.locations?.name],
            ['PCQI', plan.pcqi_user_id ? names.get(plan.pcqi_user_id) : 'Not set'],
            [
              'Submitted',
              plan.submitted_at ? `${fmtDate(plan.submitted_at)} by ${names.get(plan.submitted_by) || '—'}` : '—'
            ],
            [
              'Approved',
              plan.approved_at ? `${fmtDate(plan.approved_at)} by ${names.get(plan.approved_by) || '—'}` : '—'
            ],
            ['Reanalysis due', fmtDate(plan.reanalysis_due_on)],
            [
              'Products',
              products
                .map(
                  (product: any) =>
                    product.name +
                    (product.allergens.length ? ` (allergens: ${product.allergens.map(allergenLabel).join(', ')})` : '')
                )
                .join('; ') || 'None'
            ],
            ['Scope', plan.scope_description]
          ]}
        />
        {plan.retired_reason ? <p className='text-sm'>Retired: {plan.retired_reason}</p> : null}
        {draft && readiness.length ? (
          <div data-readiness>
            <p className='text-sm font-semibold'>Before it can be submitted:</p>
            <ul className='text-warning list-disc pl-5 text-sm'>
              {readiness.map(problem => (
                <li key={problem.code}>{problem.message}</li>
              ))}
            </ul>
          </div>
        ) : null}
        {editable ? (
          <details>
            <summary className='text-primary cursor-pointer text-sm'>Edit plan details</summary>
            <div className='mt-3'>
              <FoodForm
                name='plan-edit'
                action={updatePlan.bind(null, plan.id)}
                initial={{
                  title: plan.title,
                  locationId: plan.location_id,
                  pcqiUserId: plan.pcqi_user_id || '',
                  scope: plan.scope_description || '',
                  productIds: products.map((product: any) => product.id)
                }}
                fields={[
                  { name: 'title', label: 'Title', required: true },
                  ...(plan.version === 1
                    ? [
                        {
                          name: 'locationId',
                          label: 'Facility',
                          type: 'select' as const,
                          required: true,
                          options: options(locations, row => row.name)
                        }
                      ]
                    : []),
                  {
                    name: 'pcqiUserId',
                    label: 'PCQI',
                    type: 'select',
                    options: options(members, row => row.name),
                    emptyLabel: 'Not set'
                  },
                  { name: 'scope', label: 'Scope and product description', type: 'textarea' },
                  {
                    name: 'productIds',
                    label: 'Products covered',
                    type: 'checkboxes',
                    options: options(allProducts, row => row.name)
                  }
                ]}
              />
            </div>
          </details>
        ) : null}
        {plan.status === 'in_review' && canApprove ? (
          <details>
            <summary className='text-primary cursor-pointer text-sm'>Send back to draft</summary>
            <div className='mt-3'>
              <FoodForm
                name='plan-return'
                action={returnPlan.bind(null, plan.id)}
                submitLabel='Send back'
                columns={1}
                fields={[{ name: 'reason', label: 'What needs to change', type: 'textarea', required: true }]}
              />
            </div>
          </details>
        ) : null}
        {['draft', 'approved'].includes(plan.status) && canApprove ? (
          <details>
            <summary className='text-textSecondary cursor-pointer text-sm'>Retire this plan</summary>
            <div className='mt-3'>
              <FoodForm
                name='plan-retire'
                action={retirePlan.bind(null, plan.id)}
                submitLabel='Retire plan'
                destructive
                columns={1}
                confirm='Retire this plan? Monitoring against it stops.'
                fields={[{ name: 'reason', label: 'Reason', type: 'textarea', required: true }]}
              />
            </div>
          </details>
        ) : null}
        {plan.status === 'approved' && canManage ? (
          <p className='text-textSecondary text-sm'>
            To change an approved plan,{' '}
            <RecordLink href={`/food-safety/changes/new?plan=${plan.id}`}>raise a change request</RecordLink> that names
            this plan for revision.
          </p>
        ) : null}
      </Section>

      <Section title='Process flow' name='steps'>
        {steps.length ? (
          <Table head={['#', 'Step', 'Type', 'Description', ...(editable ? [''] : [])]} name='steps'>
            {steps.map((step: any) => (
              <tr key={step.id} className='border-b last:border-0' data-step={step.name}>
                <Td>{step.sequence}</Td>
                <Td>{step.name}</Td>
                <Td>{stepTypeLabel(step.step_type)}</Td>
                <Td>{step.description}</Td>
                {editable ? (
                  <Td>
                    <ActionButton
                      action={remove('step', step.id)}
                      label='Remove'
                      size='sm'
                      variant='outline'
                      confirm='Remove this step and its hazards and controls?'
                    />
                  </Td>
                ) : null}
              </tr>
            ))}
          </Table>
        ) : (
          <Empty>No steps yet.</Empty>
        )}
        {editable ? (
          <FoodForm
            name='step'
            action={addStep.bind(null, plan.id)}
            submitLabel='Add step'
            resetOnSuccess
            columns={3}
            initial={{ sequence: String(((steps.at(-1) as any)?.sequence || 0) + 10) }}
            fields={[
              { name: 'sequence', label: 'Step number', type: 'number', required: true },
              { name: 'name', label: 'Step', required: true, maxLength: 160 },
              {
                name: 'stepType',
                label: 'Type',
                type: 'select',
                required: true,
                emptyLabel: 'Pick a type',
                options: STEP_TYPES
              },
              { name: 'description', label: 'Description', type: 'textarea' }
            ]}
          />
        ) : null}
      </Section>

      <Section title='Hazard analysis' name='hazards'>
        {hazards.length ? (
          <Table
            head={[
              'Step',
              'Hazard',
              'Severity',
              'Likelihood',
              'Needs a preventive control',
              'Justification',
              ...(editable ? [''] : [])
            ]}
            name='hazards'
          >
            {hazards.map((hazard: any) => (
              <tr key={hazard.id} className='border-b last:border-0' data-hazard={hazard.description}>
                <Td>{stepName.get(hazard.step_id)}</Td>
                <Td>
                  <strong>{hazardTypeLabel(hazard.hazard_type)}:</strong> {hazard.description}
                </Td>
                <Td>{riskLabel(hazard.severity)}</Td>
                <Td>{riskLabel(hazard.likelihood)}</Td>
                <Td>{hazard.requires_control ? 'Yes' : 'No'}</Td>
                <Td>{hazard.justification}</Td>
                {editable ? (
                  <Td>
                    <ActionButton action={remove('hazard', hazard.id)} label='Remove' size='sm' variant='outline' />
                  </Td>
                ) : null}
              </tr>
            ))}
          </Table>
        ) : (
          <Empty>No hazards evaluated yet.</Empty>
        )}
        {editable && steps.length ? (
          <FoodForm
            name='hazard'
            action={addHazard.bind(null, plan.id)}
            submitLabel='Add hazard'
            resetOnSuccess
            columns={3}
            fields={[
              {
                name: 'stepId',
                label: 'Step',
                type: 'select',
                required: true,
                emptyLabel: 'Pick a step',
                options: stepOptions
              },
              {
                name: 'hazardType',
                label: 'Type',
                type: 'select',
                required: true,
                emptyLabel: 'Pick a type',
                options: HAZARD_TYPES
              },
              { name: 'description', label: 'Hazard', required: true, maxLength: 500 },
              {
                name: 'severity',
                label: 'Severity',
                type: 'select',
                required: true,
                emptyLabel: 'Pick',
                options: RISK_LEVELS
              },
              {
                name: 'likelihood',
                label: 'Likelihood',
                type: 'select',
                required: true,
                emptyLabel: 'Pick',
                options: RISK_LEVELS
              },
              {
                name: 'requiresControl',
                label: 'Requires a preventive control',
                type: 'checkbox',
                help: 'Suggested when severity or likelihood is high, or both are medium.'
              },
              { name: 'justification', label: 'Justification for the decision', type: 'textarea', required: true }
            ]}
          />
        ) : null}
      </Section>

      <Section title='Preventive controls and CCPs' name='controls'>
        {controls.length ? (
          <Table
            head={[
              'Code',
              'Control',
              'Type',
              'Step',
              'Critical limits',
              'Monitoring',
              'Corrective action',
              'Verification',
              ...(editable ? [''] : [])
            ]}
            name='controls'
          >
            {controls.map((control: any) => (
              <tr key={control.id} className='border-b last:border-0' data-control={control.code}>
                <Td>
                  <strong>{control.code}</strong>
                </Td>
                <Td>
                  {control.name}
                  {control.parameter ? <p className='text-textSecondary text-xs'>{control.parameter}</p> : null}
                </Td>
                <Td>{controlTypeLabel(control.control_type)}</Td>
                <Td>{stepName.get(control.step_id)}</Td>
                <Td>{describeLimits(control)}</Td>
                <Td>
                  {frequencyLabel(control.frequency_minutes)}
                  <p className='text-textSecondary text-xs whitespace-pre-wrap'>{control.monitoring_procedure}</p>
                </Td>
                <Td className='text-xs whitespace-pre-wrap'>{control.corrective_action_procedure}</Td>
                <Td className='text-xs whitespace-pre-wrap'>{control.verification_procedure}</Td>
                {editable ? (
                  <Td>
                    <ActionButton action={remove('control', control.id)} label='Remove' size='sm' variant='outline' />
                  </Td>
                ) : null}
              </tr>
            ))}
          </Table>
        ) : (
          <Empty>No controls yet.</Empty>
        )}
        {editable && steps.length ? (
          <FoodForm
            name='control'
            action={addControl.bind(null, plan.id)}
            submitLabel='Add control'
            resetOnSuccess
            columns={3}
            initial={{ measureType: 'numeric', frequencyMinutes: '60' }}
            fields={[
              { name: 'code', label: 'Code', required: true, placeholder: 'CCP-1', maxLength: 30 },
              { name: 'name', label: 'Control', required: true, placeholder: 'Metal detection', maxLength: 200 },
              {
                name: 'controlType',
                label: 'Type',
                type: 'select',
                required: true,
                emptyLabel: 'Pick a type',
                options: CONTROL_TYPES
              },
              {
                name: 'stepId',
                label: 'Step',
                type: 'select',
                required: true,
                emptyLabel: 'Pick a step',
                options: stepOptions
              },
              {
                name: 'hazardId',
                label: 'Hazard it controls',
                type: 'select',
                options: hazardOptions,
                emptyLabel: 'None'
              },
              { name: 'measureType', label: 'Measured as', type: 'select', required: true, options: MEASURE_TYPES },
              { name: 'parameter', label: 'Parameter (measured value)', placeholder: 'Internal temperature' },
              { name: 'criticalMin', label: 'Critical minimum', type: 'number', step: 'any' },
              { name: 'criticalMax', label: 'Critical maximum', type: 'number', step: 'any' },
              { name: 'unit', label: 'Unit', placeholder: '°F, %, ppm, mm' },
              {
                name: 'frequencyMinutes',
                label: 'Monitoring every (minutes)',
                type: 'number',
                required: true,
                help: '60 = hourly, 1440 = daily.'
              },
              {
                name: 'monitoringProcedure',
                label: 'Monitoring procedure (what, how, who)',
                type: 'textarea',
                required: true
              },
              {
                name: 'correctiveActionProcedure',
                label: 'Corrective action procedure',
                type: 'textarea',
                help: 'Required for a CCP.'
              },
              {
                name: 'verificationProcedure',
                label: 'Verification procedure',
                type: 'textarea',
                help: 'Required for a CCP.'
              }
            ]}
          />
        ) : null}
      </Section>

      {['approved', 'superseded'].includes(plan.status) ? (
        <Section title='Verification' name='verification'>
          {verifications.length ? (
            <Table head={['Date', 'Activity', 'Control', 'Result', 'Findings', 'By']} name='verifications'>
              {verifications.map((row: any) => (
                <tr key={row.id} className='border-b last:border-0'>
                  <Td>{fmtDate(row.performed_on)}</Td>
                  <Td>{verificationTypeLabel(row.verification_type)}</Td>
                  <Td>{controls.find((control: any) => control.id === row.control_id)?.code || '—'}</Td>
                  <Td>
                    <Pill
                      status={row.acceptable ? 'ok' : 'overdue'}
                      label={row.acceptable ? 'Acceptable' : 'Not acceptable'}
                    />
                  </Td>
                  <Td>
                    {row.findings}
                    {row.capa_id ? (
                      <>
                        {' '}
                        <RecordLink href={'/corrective-actions/' + row.capa_id}>CAPA</RecordLink>
                      </>
                    ) : null}
                  </Td>
                  <Td>{names.get(row.performed_by)}</Td>
                </tr>
              ))}
            </Table>
          ) : (
            <Empty>No verification recorded yet.</Empty>
          )}
          {plan.status === 'approved' && canVerify ? (
            <FoodForm
              name='verification'
              action={recordVerification}
              values={{ planId: plan.id }}
              submitLabel='Record verification'
              resetOnSuccess
              columns={3}
              fields={[
                {
                  name: 'verificationType',
                  label: 'Activity',
                  type: 'select',
                  required: true,
                  emptyLabel: 'Pick',
                  options: VERIFICATION_TYPES
                },
                {
                  name: 'controlId',
                  label: 'Control',
                  type: 'select',
                  options: options(controls, row => `${row.code} ${row.name}`),
                  emptyLabel: 'Whole plan'
                },
                { name: 'performedOn', label: 'Date', type: 'date', required: true },
                {
                  name: 'result',
                  label: 'Result',
                  type: 'select',
                  required: true,
                  emptyLabel: 'Pick',
                  options: [
                    { key: 'acceptable', label: 'Acceptable' },
                    { key: 'unacceptable', label: 'Not acceptable' }
                  ]
                },
                {
                  name: 'findings',
                  label: 'Findings',
                  type: 'textarea',
                  help: 'Required when not acceptable; a Corrective Action is opened.'
                }
              ]}
            />
          ) : null}
        </Section>
      ) : null}

      <Section title='Deviations' name='plan-deviations'>
        {deviations.length ? (
          <ul className='flex flex-col gap-1 text-sm'>
            {deviations.map((row: any) => (
              <li key={row.id}>
                <RecordLink href={'/food-safety/deviations/' + row.id}>{row.deviation_number}</RecordLink> ·{' '}
                {deviationStatusLabel(row.status)} · {fmtTime(row.detected_at, timeZone)} ·{' '}
                {row.description.slice(0, 140)}
              </li>
            ))}
          </ul>
        ) : (
          <Empty>No deviations against this version.</Empty>
        )}
      </Section>

      <Section title='Versions' name='versions'>
        <ul className='flex flex-col gap-1 text-sm'>
          {versions.map((version: any) => (
            <li key={version.id}>
              {version.id === plan.id ? (
                <strong>v{version.version}</strong>
              ) : (
                <Link className='text-primary hover:underline' href={'/food-safety/plans/' + version.id}>
                  v{version.version}
                </Link>
              )}{' '}
              · {planStatusLabel(version.status)}
              {version.approved_at ? ` · approved ${fmtDate(version.approved_at)}` : ''}
              {version.change_id ? (
                <>
                  {' · '}
                  <RecordLink href={'/food-safety/changes/' + version.change_id}>change request</RecordLink>
                </>
              ) : null}
            </li>
          ))}
        </ul>
      </Section>

      <Section title='Activity' name='activity'>
        <ActivityList items={activity} timeZone={timeZone} />
      </Section>
    </div>
  )
}

export default PlanPage
