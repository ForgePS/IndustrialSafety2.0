import type { Metadata } from 'next'
import { notFound } from 'next/navigation'

import {
  addEmpSite,
  addScheduleTask,
  archiveProgram,
  archiveScheduleTask,
  completeScheduleTask,
  resultSample,
  saveProgram,
  takeSample,
  verifyCompletion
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
  fmtDate,
  fmtTime
} from '@/components/food-safety/ui'
import { assetOptions, foodPage, listActivity, loadMembers, loadProgram, options } from '@/lib/forgeFoodSafety'
import { EMP_TESTS, EMP_ZONES, empResultLabel, empTestLabel, programTypeLabel } from '@/lib/forgeFoodSafetyRules'

export const metadata: Metadata = { title: 'Program' }

const DUE: Record<string, string> = { overdue: 'Overdue', due_soon: 'Due soon', scheduled: 'Scheduled' }

/** Slice 16: one prerequisite program — its schedule and completions, or its swab sites and results. */
const ProgramPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params
  const { organizationId, userId, rights, timeZone } = await foodPage()
  const found = await loadProgram(organizationId, rights, id)

  if (!found) notFound()

  const { program, tasks, sites, names, canRecord, canManage, canVerify } = found
  const emp = program.program_type === 'environmental_monitoring'

  const [activity, members, linkOptions] = await Promise.all([
    listActivity(organizationId, 'program', program.id),
    canManage ? loadMembers(organizationId) : Promise.resolve([]),
    canManage && !emp
      ? assetOptions(organizationId, program.location_id)
      : Promise.resolve({ assets: [], procedures: [] })
  ])

  return (
    <div className='flex flex-col gap-6'>
      <FoodHeader
        title={program.name}
        current='programs'
        rights={rights}
        actions={
          canManage ? (
            <ActionButton
              action={archiveProgram.bind(null, program.id)}
              label='Archive program'
              variant='outline'
              confirm='Archive this program? Its history stays.'
            />
          ) : null
        }
      />
      <Section title='Program' name='program'>
        <Facts
          items={[
            ['Type', programTypeLabel(program.program_type)],
            ['Location', program.locations?.name],
            ['Owner', program.owner_user_id ? names.get(program.owner_user_id) : 'None'],
            ['Description', program.description]
          ]}
        />
        {canManage ? (
          <details>
            <summary className='text-primary cursor-pointer text-sm'>Edit</summary>
            <FoodForm
              name='program-edit'
              action={saveProgram}
              values={{ id: program.id, locationId: program.location_id }}
              initial={{
                name: program.name,
                ownerUserId: program.owner_user_id || '',
                description: program.description || ''
              }}
              fields={[
                { name: 'name', label: 'Name', required: true },
                {
                  name: 'ownerUserId',
                  label: 'Owner',
                  type: 'select',
                  options: options(members, row => row.name),
                  emptyLabel: 'None'
                },
                { name: 'description', label: 'Description', type: 'textarea' }
              ]}
            />
          </details>
        ) : null}
      </Section>

      {!emp ? (
        <Section title='Schedule' name='schedule'>
          {tasks.length ? (
            <div className='flex flex-col gap-4'>
              {tasks.map((task: any) => (
                <div key={task.id} className='rounded-md border p-3' data-task={task.name}>
                  <div className='flex flex-wrap items-center justify-between gap-2'>
                    <div>
                      <p className='font-semibold'>{task.name}</p>
                      <p className='text-textSecondary text-xs'>
                        Every {task.frequency_days} day{task.frequency_days === 1 ? '' : 's'}
                        {task.area ? ' · ' + task.area : ''}
                        {task.forge_assets ? ` · ${task.forge_assets.asset_number} ${task.forge_assets.name}` : ''}
                        {task.requires_verification ? ' · needs verification' : ''}
                      </p>
                      {task.loto_procedure_id ? (
                        <p className='text-xs'>
                          Lock out first:{' '}
                          <RecordLink
                            href={'/loto/' + task.loto_procedure_id}
                          >{`${task.forge_loto_procedures?.procedure_number || ''} ${task.forge_loto_procedures?.title || 'LOTO procedure'}`}</RecordLink>
                        </p>
                      ) : null}
                    </div>
                    <div className='flex items-center gap-2'>
                      <span className='text-sm'>Due {fmtDate(task.next_due_on)}</span>
                      <Pill status={task.dueState} label={DUE[task.dueState]} />
                    </div>
                  </div>
                  {task.procedure ? <p className='mt-2 text-sm whitespace-pre-wrap'>{task.procedure}</p> : null}
                  {task.completions.length ? (
                    <ul className='mt-2 flex flex-col gap-1 text-xs'>
                      {task.completions.map((row: any) => (
                        <li key={row.id} className='flex flex-wrap items-center gap-2'>
                          <Pill status={row.passed ? 'ok' : 'overdue'} label={row.passed ? 'Pass' : 'Fail'} />
                          {fmtDate(row.completed_on)} by {names.get(row.completed_by) || '—'}
                          {row.pre_op_check ? ' · pre-op' : ''}
                          {row.notes ? ' · ' + row.notes : ''}
                          {row.capa_id ? (
                            <RecordLink href={'/corrective-actions/' + row.capa_id}>CAPA</RecordLink>
                          ) : null}
                          {row.verified_at ? (
                            ` · verified by ${names.get(row.verified_by) || '—'}`
                          ) : task.requires_verification && canVerify && row.completed_by !== userId ? (
                            <ActionButton
                              action={verifyCompletion.bind(null, row.id)}
                              label='Verify'
                              size='sm'
                              variant='outline'
                            />
                          ) : null}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                  {canRecord ? (
                    <details className='mt-2'>
                      <summary className='text-primary cursor-pointer text-sm'>Record completion</summary>
                      <FoodForm
                        name={'complete-' + task.id}
                        action={completeScheduleTask.bind(null, task.id)}
                        submitLabel='Record'
                        columns={3}
                        initial={{ result: 'pass' }}
                        fields={[
                          {
                            name: 'result',
                            label: 'Result',
                            type: 'select',
                            required: true,
                            options: [
                              { key: 'pass', label: 'Pass / done' },
                              { key: 'fail', label: 'Fail' }
                            ]
                          },
                          { name: 'completedOn', label: 'Done on', type: 'date' },
                          { name: 'preOpCheck', label: 'Pre-operational check', type: 'checkbox' },
                          {
                            name: 'notes',
                            label: 'Notes',
                            type: 'textarea',
                            help: 'Required when it failed; a Corrective Action is opened.'
                          }
                        ]}
                      />
                    </details>
                  ) : null}
                  {canManage ? (
                    <div className='mt-2'>
                      <ActionButton
                        action={archiveScheduleTask.bind(null, program.id, task.id)}
                        label='Remove from schedule'
                        size='sm'
                        variant='outline'
                        confirm='Remove this task from the schedule?'
                      />
                    </div>
                  ) : null}
                </div>
              ))}
            </div>
          ) : (
            <Empty>Nothing scheduled yet.</Empty>
          )}
          {canManage ? (
            <FoodForm
              name='schedule-task'
              action={addScheduleTask.bind(null, program.id)}
              submitLabel='Add to schedule'
              resetOnSuccess
              columns={3}
              initial={{ frequencyDays: '7' }}
              fields={[
                { name: 'name', label: 'Task', required: true, placeholder: 'Clean and sanitize bagger hopper' },
                { name: 'area', label: 'Area', placeholder: 'Packing room' },
                { name: 'frequencyDays', label: 'Every (days)', type: 'number', required: true },
                { name: 'firstDueOn', label: 'Next due', type: 'date', required: true },
                {
                  name: 'assetId',
                  label: 'Equipment',
                  type: 'select',
                  options: linkOptions.assets,
                  emptyLabel: 'None'
                },
                {
                  name: 'lotoProcedureId',
                  label: 'LOTO procedure to apply first',
                  type: 'select',
                  options: linkOptions.procedures,
                  emptyLabel: 'None'
                },
                { name: 'requiresVerification', label: 'Completion is verified by someone else', type: 'checkbox' },
                { name: 'procedure', label: 'Procedure (SSOP)', type: 'textarea' }
              ]}
            />
          ) : null}
        </Section>
      ) : (
        <Section title='Swab sites' name='sites'>
          {sites.length ? (
            <div className='flex flex-col gap-4'>
              {sites.map((site: any) => (
                <div key={site.id} className='rounded-md border p-3' data-site={site.site_code}>
                  <div className='flex flex-wrap items-center justify-between gap-2'>
                    <div>
                      <p className='font-semibold'>
                        {site.site_code} · Zone {site.zone}
                      </p>
                      <p className='text-textSecondary text-xs'>
                        {site.description} · {site.tests.map(empTestLabel).join(', ')}
                        {site.atp_limit ? ` · ATP pass ≤ ${Number(site.atp_limit)} RLU` : ''} · every{' '}
                        {site.frequency_days} days
                      </p>
                    </div>
                    <div className='flex items-center gap-2'>
                      <span className='text-sm'>Due {fmtDate(site.next_due_on)}</span>
                      <Pill status={site.dueState} label={DUE[site.dueState]} />
                    </div>
                  </div>
                  {site.samples.length ? (
                    <ul className='mt-2 flex flex-col gap-1 text-xs'>
                      {site.samples.map((sample: any) => (
                        <li key={sample.id} className='flex flex-wrap items-center gap-2' data-sample={sample.test}>
                          <Pill status={sample.result} label={empResultLabel(sample.result)} />
                          {fmtTime(sample.sampled_at, timeZone)} · {empTestLabel(sample.test)}
                          {sample.value !== null ? ` · ${Number(sample.value)}` : ''}
                          {sample.lab_reference ? ` · lab ${sample.lab_reference}` : ''} ·{' '}
                          {names.get(sample.sampled_by) || '—'}
                          {sample.capa_id ? (
                            <RecordLink href={'/corrective-actions/' + sample.capa_id}>CAPA</RecordLink>
                          ) : null}
                          {sample.result === 'pending' && canRecord ? (
                            <details>
                              <summary className='text-primary cursor-pointer'>Enter result</summary>
                              <FoodForm
                                name={'result-' + sample.id}
                                action={resultSample.bind(null, site.id, sample.id)}
                                submitLabel='Save result'
                                columns={2}
                                fields={[
                                  ...(sample.test === 'atp' || sample.test === 'apc'
                                    ? [
                                        {
                                          name: 'value',
                                          label: sample.test === 'atp' ? 'RLU' : 'Count',
                                          type: 'number' as const,
                                          step: 'any',
                                          required: true
                                        }
                                      ]
                                    : []),
                                  ...(sample.test === 'atp'
                                    ? []
                                    : [
                                        {
                                          name: 'result',
                                          label: 'Result',
                                          type: 'select' as const,
                                          required: true,
                                          emptyLabel: 'Pick',
                                          options: [
                                            { key: 'negative', label: 'Negative / pass' },
                                            { key: 'positive', label: 'Positive / fail' }
                                          ]
                                        }
                                      ])
                                ]}
                              />
                            </details>
                          ) : null}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                  {canRecord ? (
                    <details className='mt-2'>
                      <summary className='text-primary cursor-pointer text-sm'>Record a swab</summary>
                      <FoodForm
                        name={'swab-' + site.id}
                        action={takeSample.bind(null, site.id)}
                        submitLabel='Record swab'
                        columns={3}
                        initial={{ test: site.tests[0] }}
                        fields={[
                          {
                            name: 'test',
                            label: 'Test',
                            type: 'select',
                            required: true,
                            options: EMP_TESTS.filter(test => site.tests.includes(test.key))
                          },
                          { name: 'labReference', label: 'Lab reference' },
                          { name: 'sampledAt', label: 'Taken at (if not now)', type: 'datetime' },
                          ...(site.tests.includes('atp')
                            ? [
                                {
                                  name: 'value',
                                  label: 'ATP reading (RLU), if read now',
                                  type: 'number' as const,
                                  step: 'any'
                                }
                              ]
                            : [])
                        ]}
                      />
                    </details>
                  ) : null}
                </div>
              ))}
            </div>
          ) : (
            <Empty>No swab sites yet.</Empty>
          )}
          {canManage ? (
            <FoodForm
              name='emp-site'
              action={addEmpSite.bind(null, program.id)}
              submitLabel='Add site'
              resetOnSuccess
              columns={3}
              initial={{ frequencyDays: '7', tests: [] }}
              fields={[
                { name: 'siteCode', label: 'Site code', required: true, placeholder: 'Z1-04' },
                { name: 'zone', label: 'Zone', type: 'select', required: true, emptyLabel: 'Pick', options: EMP_ZONES },
                { name: 'description', label: 'Where', required: true, placeholder: 'Bagger discharge chute' },
                { name: 'frequencyDays', label: 'Every (days)', type: 'number', required: true },
                { name: 'firstDueOn', label: 'Next due', type: 'date', required: true },
                { name: 'atpLimit', label: 'ATP pass limit (RLU)', type: 'number', step: 'any' },
                { name: 'tests', label: 'Tests', type: 'checkboxes', options: EMP_TESTS }
              ]}
            />
          ) : null}
        </Section>
      )}

      <Section title='Activity' name='activity'>
        <ActivityList items={activity} timeZone={timeZone} />
      </Section>
    </div>
  )
}

export default ProgramPage
