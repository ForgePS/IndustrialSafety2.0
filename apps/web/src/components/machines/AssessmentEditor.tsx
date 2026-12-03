'use client'

import { useState, useTransition } from 'react'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@repo/ui/components/ui/card'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@repo/ui/components/ui/dialog'
import { toast } from '@repo/ui/utils/toast'

import { OpenCapaButton } from './MachineActionButtons'
import { RiskBadge } from './MachineStatusBadge'
import type { AssessmentValues } from '@/app/(back)/machines/assessmentActions'
import { saveAssessment, transitionAssessment } from '@/app/(back)/machines/assessmentActions'
import type { HazardRow } from '@/lib/forgeMachineRules'
import {
  ASSESSMENT_HAZARDS,
  assessmentProblems,
  hazardRowProblems,
  PL_AVOIDANCE,
  PL_FREQUENCY,
  PL_SEVERITY,
  plRank,
  PROBABILITY_LABELS,
  requiredPl,
  riskLevel,
  safeguardHasPl,
  SEVERITY_LABELS
} from '@/lib/forgeMachineRules'

const field = 'bg-background w-full rounded-md border px-2 py-1 text-sm'

type Row = {
  key: string
  id: string | null
  task: string
  hazard: string
  description: string
  severity: string
  probability: string
  safeguard_ids: string[]
  controls: string
  residual_severity: string
  residual_probability: string
  recommended_action: string
  capa_id: string | null
  pl_severity: string
  pl_frequency: string
  pl_avoidance: string
}

export type EditorHazard = HazardRow & { capa?: { id: string; action_number: string; status: string } | null }

const str = (value: unknown) => (value === null || value === undefined ? '' : String(value))

let counter = 0
const nextKey = () => `new-${++counter}`

const toRow = (row: EditorHazard): Row => ({
  key: row.id || nextKey(),
  id: row.id || null,
  task: str(row.task),
  hazard: str(row.hazard) || 'other',
  description: str(row.description),
  severity: str(row.severity),
  probability: str(row.probability),
  safeguard_ids: row.safeguard_ids || [],
  controls: str(row.controls),
  residual_severity: str(row.residual_severity),
  residual_probability: str(row.residual_probability),
  recommended_action: str(row.recommended_action),
  capa_id: row.capa_id || null,
  pl_severity: str(row.pl_severity),
  pl_frequency: str(row.pl_frequency),
  pl_avoidance: str(row.pl_avoidance)
})

const LEVELS = [4, 3, 2, 1]

/**
 * Port slice 21: write a guarding risk assessment (ANSI B11.0) as a draft: when and by whom, the team and scope, and a
 * row per task and hazard with its severity and probability (initial risk), the safeguards and other controls, and the
 * risk that remains. What stops it being completed is shown as you type (the same checks the database makes on
 * Complete). A saved row can open a corrective action; medium risk that remains needs one when the settings say so.
 */
const AssessmentEditor = ({
  machineId,
  assessmentId,
  initial,
  hazards,
  safeguards,
  machineHazards,
  mediumNeedsAction,
  people,
  today,
  capas
}: {
  machineId: string
  assessmentId?: string
  initial: Required<AssessmentValues>
  hazards: EditorHazard[]
  safeguards: { id: string; description: string; hazard: string | null; safeguard_type: string; performance_level: string | null }[]
  machineHazards: string[]
  mediumNeedsAction: boolean
  people: { id: string; name: string }[]
  today: string
  capas: Record<string, { action_number: string; status: string }>
}) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [values, setValues] = useState<Required<AssessmentValues>>(initial)

  const [rows, setRows] = useState<Row[]>(() =>
    hazards.length ? hazards.map(toRow) : machineHazards.map(hazard => toRow({ task: 'Normal operation', hazard, safeguard_ids: safeguards.filter(guard => guard.hazard === hazard).map(guard => guard.id) }))
  )

  const [dirty, setDirty] = useState(!assessmentId)
  const [canceling, setCanceling] = useState(false)
  const [reason, setReason] = useState('')

  const set = (key: keyof AssessmentValues) => (event: { target: { value: string } }) => {
    setDirty(true)
    setValues(current => ({ ...current, [key]: event.target.value }))
  }

  const setRow = (key: string, patch: Partial<Row>) => {
    setDirty(true)
    setRows(current => current.map(row => (row.key === key ? { ...row, ...patch } : row)))
  }

  const problems = assessmentProblems(values, rows, machineHazards, { medium_residual_needs_action: mediumNeedsAction }, safeguards)
  const rowProblems = hazardRowProblems(rows)

  const save = async () => {
    const result = await saveAssessment({ machineId, assessmentId: assessmentId || null, values, hazards: rows.map(row => {
        const { key, capa_id, ...rest } = row

        void key
        void capa_id

        return rest
      }) })

    if (result.error) {
      toast('error', result.error)

      return null
    }

    return result
  }

  const onSave = () =>
    startTransition(async () => {
      if (rowProblems.length) return void toast('error', rowProblems[0])
      const result = await save()

      if (!result) return
      toast('success', result.message || 'Saved.')
      setDirty(false)
      if (!assessmentId) router.push('/machines/assessments/' + result.id)
      else router.refresh()
    })

  const onComplete = () =>
    startTransition(async () => {
      if (problems.length) return void toast('error', problems[0])

      if (dirty) {
        const saved = await save()

        if (!saved) return
        setDirty(false)
      }

      const result = await transitionAssessment(assessmentId as string, 'complete')

      if (result.error) return void toast('error', result.error)
      toast('success', result.message || 'Completed.')
      router.refresh()
    })

  const level = (row: Row, key: 'severity' | 'probability' | 'residual_severity' | 'residual_probability', labels: Record<number, string>, label: string) => (
    <select name={key} aria-label={label} value={row[key]} onChange={event => setRow(row.key, { [key]: event.target.value })} className={field}>
      <option value=''>-</option>
      {LEVELS.map(value => (
        <option key={value} value={value} title={labels[value]}>
          {value} {labels[value].split(':')[0]}
        </option>
      ))}
    </select>
  )

  const plPick = (row: Row, key: 'pl_severity' | 'pl_frequency' | 'pl_avoidance', labels: Record<string, string>, label: string) => (
    <select name={key} aria-label={label} value={row[key]} onChange={event => setRow(row.key, { [key]: event.target.value })} className={field}>
      <option value=''>-</option>
      {Object.entries(labels).map(([value, text]) => (
        <option key={value} value={value} title={text}>
          {value}
        </option>
      ))}
    </select>
  )

  return (
    <div className='flex flex-col gap-4' data-assessment-editor={assessmentId ? 'edit' : 'new'}>
      <Card>
        <CardHeader>
          <CardTitle>Assessment</CardTitle>
        </CardHeader>
        <CardContent className='grid gap-4 md:grid-cols-2'>
          <label className='flex flex-col gap-1 text-sm font-medium'>
            Date of the assessment
            <input name='assessed_on' type='date' max={today} value={values.assessed_on} onChange={set('assessed_on')} className={field + ' py-2'} />
          </label>
          <label className='flex flex-col gap-1 text-sm font-medium'>
            Led by
            <select name='assessor_personnel_id' value={values.assessor_personnel_id} onChange={set('assessor_personnel_id')} className={field + ' py-2'}>
              <option value=''>Pick the person</option>
              {people.map(person => (
                <option key={person.id} value={person.id}>
                  {person.name}
                </option>
              ))}
            </select>
          </label>
          <label className='flex flex-col gap-1 text-sm font-medium md:col-span-2'>
            Team (operators, maintenance, engineering)
            <input name='team' maxLength={1000} value={values.team} onChange={set('team')} className={field + ' py-2'} />
          </label>
          <label className='flex flex-col gap-1 text-sm font-medium'>
            Scope (tasks and modes covered, limits of the machine)
            <textarea name='scope' rows={3} maxLength={4000} value={values.scope} onChange={set('scope')} className={field + ' py-2'} />
          </label>
          <label className='flex flex-col gap-1 text-sm font-medium'>
            Summary
            <textarea name='summary' rows={3} maxLength={4000} value={values.summary} onChange={set('summary')} className={field + ' py-2'} />
          </label>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className='flex flex-row flex-wrap items-center justify-between gap-2'>
          <CardTitle>Tasks and hazards</CardTitle>
          <Button
            type='button'
            size='sm'
            variant='outline'
            data-add-hazard
            onClick={() => {
              setDirty(true)
              setRows(current => [...current, toRow({ task: '', hazard: 'other' })])
            }}
          >
            Add row
          </Button>
        </CardHeader>
        <CardContent className='overflow-x-auto p-0'>
          <table className='w-full min-w-[1250px] border-collapse text-sm' data-hazard-table>
            <thead>
              <tr className='border-b text-left align-bottom'>
                <th className='px-2 py-2 font-semibold'>Task or mode</th>
                <th className='px-2 py-2 font-semibold'>Hazard</th>
                <th className='px-2 py-2 font-semibold'>Severity</th>
                <th className='px-2 py-2 font-semibold'>Probability</th>
                <th className='px-2 py-2 font-semibold'>Initial risk</th>
                <th className='px-2 py-2 font-semibold'>Safeguards and other controls</th>
                <th className='px-2 py-2 font-semibold'>Residual severity</th>
                <th className='px-2 py-2 font-semibold'>Residual probability</th>
                <th className='px-2 py-2 font-semibold'>Risk that remains</th>
                <th className='px-2 py-2 font-semibold' title='ISO 13849-1 risk graph: severity S, frequency or exposure F, possibility of avoiding P'>
                  Required PL (S / F / P)
                </th>
                <th className='px-2 py-2 font-semibold'>Recommended action</th>
                <th className='px-2 py-2' />
              </tr>
            </thead>
            <tbody>
              {rows.map((row, index) => {
                const initialRisk = riskLevel(row.severity, row.probability)
                const residual = riskLevel(row.residual_severity, row.residual_probability)
                const capa = row.capa_id ? capas[row.capa_id] : null
                const plr = requiredPl(row.pl_severity, row.pl_frequency, row.pl_avoidance)

                return (
                  <tr key={row.key} id={row.id ? 'hazard-' + row.id : undefined} className='border-b align-top last:border-0' data-hazard-row={index + 1} data-hazard-task={row.task}>
                    <td className='px-2 py-2'>
                      <input name='task' aria-label={`Task ${index + 1}`} maxLength={200} value={row.task} placeholder='Normal operation, setup, cleaning' onChange={event => setRow(row.key, { task: event.target.value })} className={field} />
                      <textarea
                        name='description'
                        aria-label={`What happens ${index + 1}`}
                        rows={2}
                        maxLength={1000}
                        value={row.description}
                        placeholder='What could happen'
                        onChange={event => setRow(row.key, { description: event.target.value })}
                        className={field + ' mt-1'}
                      />
                    </td>
                    <td className='px-2 py-2'>
                      <select name='hazard' aria-label={`Hazard ${index + 1}`} value={row.hazard} onChange={event => setRow(row.key, { hazard: event.target.value })} className={field}>
                        {Object.entries(ASSESSMENT_HAZARDS).map(([value, label]) => (
                          <option key={value} value={value}>
                            {label}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className='px-2 py-2'>{level(row, 'severity', SEVERITY_LABELS, `Severity ${index + 1}`)}</td>
                    <td className='px-2 py-2'>{level(row, 'probability', PROBABILITY_LABELS, `Probability ${index + 1}`)}</td>
                    <td className='px-2 py-2'>
                      <RiskBadge level={initialRisk} name='initial' />
                    </td>
                    <td className='px-2 py-2'>
                      {safeguards.length ? (
                        <div className='flex flex-col gap-1' data-hazard-safeguards>
                          {safeguards.map(guard => (
                            <label key={guard.id} className='flex items-center gap-1 text-xs'>
                              <input
                                type='checkbox'
                                name='safeguard'
                                value={guard.id}
                                checked={row.safeguard_ids.includes(guard.id)}
                                onChange={event => setRow(row.key, { safeguard_ids: event.target.checked ? [...row.safeguard_ids, guard.id] : row.safeguard_ids.filter(id => id !== guard.id) })}
                              />
                              {guard.description}
                              {safeguardHasPl(guard.safeguard_type) ? (
                                <span
                                  className={
                                    plr && row.safeguard_ids.includes(guard.id) && (plRank(guard.performance_level) || 0) < (plRank(plr) || 0) ? 'text-destructive font-semibold' : 'text-textSecondary'
                                  }
                                >
                                  {' '}
                                  ({guard.performance_level ? `PL ${guard.performance_level}` : 'no PL'})
                                </span>
                              ) : null}
                            </label>
                          ))}
                        </div>
                      ) : (
                        <p className='text-textSecondary text-xs'>No safeguards listed on the machine.</p>
                      )}
                      <textarea
                        name='controls'
                        aria-label={`Other controls ${index + 1}`}
                        rows={2}
                        maxLength={2000}
                        value={row.controls}
                        placeholder='Training, signs, procedures'
                        onChange={event => setRow(row.key, { controls: event.target.value })}
                        className={field + ' mt-1'}
                      />
                    </td>
                    <td className='px-2 py-2'>{level(row, 'residual_severity', SEVERITY_LABELS, `Residual severity ${index + 1}`)}</td>
                    <td className='px-2 py-2'>{level(row, 'residual_probability', PROBABILITY_LABELS, `Residual probability ${index + 1}`)}</td>
                    <td className='px-2 py-2'>
                      <RiskBadge level={residual} name='residual' />
                    </td>
                    <td className='px-2 py-2' data-hazard-plr={plr || ''}>
                      <div className='flex gap-1'>
                        {plPick(row, 'pl_severity', PL_SEVERITY, `PL severity ${index + 1}`)}
                        {plPick(row, 'pl_frequency', PL_FREQUENCY, `PL frequency ${index + 1}`)}
                        {plPick(row, 'pl_avoidance', PL_AVOIDANCE, `PL avoidance ${index + 1}`)}
                      </div>
                      <p className='mt-1 text-xs font-semibold'>{plr ? `PLr ${plr}` : <span className='text-textSecondary font-normal'>Optional</span>}</p>
                    </td>
                    <td className='px-2 py-2'>
                      <textarea
                        name='recommended_action'
                        aria-label={`Recommended action ${index + 1}`}
                        rows={2}
                        maxLength={2000}
                        value={row.recommended_action}
                        onChange={event => setRow(row.key, { recommended_action: event.target.value })}
                        className={field}
                      />
                      <div className='mt-1'>
                        {row.capa_id ? (
                          <Link href={'/corrective-actions/' + row.capa_id} className='text-primary text-xs hover:underline' data-hazard-capa>
                            {capa ? `${capa.action_number} (${capa.status.replace(/_/g, ' ')})` : 'Corrective action'}
                          </Link>
                        ) : row.id && assessmentId ? (
                          <OpenCapaButton
                            subject='hazard'
                            subjectId={row.id}
                            defaultTitle={`${row.task}: ${ASSESSMENT_HAZARDS[row.hazard] || row.hazard}`}
                            defaultSeverity={residual === 'high' ? 'high' : 'moderate'}
                            people={people}
                            today={today}
                            disabledReason={dirty ? 'Save the assessment first.' : undefined}
                          />
                        ) : null}
                      </div>
                    </td>
                    <td className='px-2 py-2'>
                      {!row.capa_id ? (
                        <Button
                          type='button'
                          size='sm'
                          variant='outline'
                          aria-label={`Remove row ${index + 1}`}
                          onClick={() => {
                            setDirty(true)
                            setRows(current => current.filter(item => item.key !== row.key))
                          }}
                        >
                          Remove
                        </Button>
                      ) : null}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
          {!rows.length ? <p className='text-textSecondary p-4 text-sm'>No rows yet. Add a row for each task and hazard.</p> : null}
        </CardContent>
      </Card>

      <Card data-assessment-problems={problems.length}>
        <CardContent className='flex flex-col gap-3 pt-6'>
          {problems.length ? (
            <div>
              <p className='text-sm font-semibold'>Before it can be completed:</p>
              <ul className='text-warning list-disc pl-5 text-sm' data-assessment-problem-list>
                {problems.map(problem => (
                  <li key={problem} data-assessment-problem>
                    {problem}
                  </li>
                ))}
              </ul>
            </div>
          ) : (
            <p className='text-success text-sm font-semibold' data-assessment-ready>
              Ready to complete.
            </p>
          )}
          <div className='flex flex-wrap gap-2'>
            <Button type='button' disabled={pending} data-assessment-save onClick={onSave}>
              {pending ? 'Working...' : assessmentId ? 'Save draft' : 'Start assessment'}
            </Button>
            {assessmentId ? (
              <>
                <Button type='button' variant='outline' disabled={pending || problems.length > 0} data-assessment-complete onClick={onComplete}>
                  Complete
                </Button>
                <Button
                  type='button'
                  variant='outline'
                  disabled={pending}
                  data-assessment-cancel
                  onClick={() => {
                    setReason('')
                    setCanceling(true)
                  }}
                >
                  Cancel assessment
                </Button>
              </>
            ) : null}
          </div>
        </CardContent>
      </Card>

      <Dialog open={canceling} onOpenChange={value => !value && !pending && setCanceling(false)}>
        <DialogContent className='max-w-md' data-assessment-cancel-dialog>
          <DialogHeader>
            <DialogTitle>Cancel the assessment</DialogTitle>
            <DialogDescription>It stays in the history as canceled.</DialogDescription>
          </DialogHeader>
          <label className='flex flex-col gap-1 text-sm font-medium'>
            Why is it canceled?
            <textarea name='cancelReason' rows={3} maxLength={1000} value={reason} onChange={event => setReason(event.target.value)} className={field + ' py-2'} />
          </label>
          <DialogFooter>
            <Button type='button' variant='outline' disabled={pending} onClick={() => setCanceling(false)}>
              Back
            </Button>
            <Button
              type='button'
              variant='destructive'
              disabled={pending}
              data-assessment-cancel-confirm
              onClick={() =>
                startTransition(async () => {
                  if (!reason.trim()) return void toast('error', 'Say why the assessment is canceled.')
                  const result = await transitionAssessment(assessmentId as string, 'cancel', reason)

                  if (result.error) return void toast('error', result.error)
                  toast('success', result.message || 'Canceled.')
                  setCanceling(false)
                  router.refresh()
                })
              }
            >
              Cancel assessment
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

export default AssessmentEditor
