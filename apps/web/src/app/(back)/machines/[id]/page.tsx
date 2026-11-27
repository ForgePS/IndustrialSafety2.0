import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { Badge } from '@repo/ui/components/ui/badge'
import { Button } from '@repo/ui/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@repo/ui/components/ui/card'

import { MachineDefectCloseButton, MachineServiceButtons, OpenCapaButton, ReportDefectButton } from '@/components/machines/MachineActionButtons'
import MachineStatusBadge, { AssessmentStatusBadge, DueBadge } from '@/components/machines/MachineStatusBadge'
import MachineTabs from '@/components/machines/MachineTabs'
import SafeguardsCard from '@/components/machines/SafeguardsCard'
import { Detail } from '@/components/permits/PermitDetails'
import { formatWhen } from '@/components/permits/format'
import {
  capaSummaries,
  companyPersonnel,
  companyTimeZone,
  latestStatusChanges,
  listAssessments,
  listInspections,
  listMachineDefects,
  loadActivity,
  loadMachine,
  loadMachineSettings,
  loadSafeguards,
  locationNames,
  lotoProceduresForAssets,
  machineRights,
  machineStandingFromDb,
  rightsAt,
  userNameMap
} from '@/lib/forgeMachineAccess'
import {
  DEFECT_STATUS_LABELS,
  ENERGY_SOURCES,
  formatDate,
  INSPECTION_KIND_LABELS,
  MACHINE_GROUP_LABELS,
  MACHINE_HAZARDS,
  MACHINE_TYPES,
  machineGroup,
  periodicDue,
  reviewDue,
  todayIn
} from '@/lib/forgeMachineRules'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

export const metadata: Metadata = { title: 'Machine' }

/**
 * Port slice 21: one machine: what is wrong with it now (forge_machine_standing), its safeguards, LOTO procedures,
 * open defects, inspections, guarding risk assessments and history, with the actions the person may take here.
 */
const MachinePage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params
  const context = await requireTenantPermission('machines.view')
  const organizationId = context.activeOrganization.id
  const rights = await machineRights(organizationId, context.user.id, context.access)
  const machine = await loadMachine(organizationId, rights, id)

  if (!machine) notFound()

  const here = rightsAt(rights, machine.asset.location_id)
  const { asset } = machine
  const canCreateLoto = context.access.effective.some((item: any) => item.permissionKey === 'loto.create' && item.allowed)

  const [timeZone, locations, defects, inspections, activity, changes, settings, safeguards, standing, loto, assessments, people] = await Promise.all([
    companyTimeZone(organizationId),
    locationNames(organizationId),
    listMachineDefects({ organizationId, machineIds: [machine.id] }),
    listInspections({ organizationId, machineId: machine.id, limit: 20 }),
    loadActivity({ machineId: machine.id }),
    latestStatusChanges(organizationId, [machine.asset_id]),
    loadMachineSettings(organizationId),
    loadSafeguards(organizationId, [machine.id], { includeArchived: true }),
    machineStandingFromDb(organizationId, machine.id),
    lotoProceduresForAssets(organizationId, [machine.asset_id]),
    listAssessments({ organizationId, machineIds: [machine.id] }),
    here.manage ? companyPersonnel(organizationId) : Promise.resolve([])
  ])

  const [users, capas] = await Promise.all([
    userNameMap([...activity.map(row => row.actor_user_id), ...defects.map(row => row.resolved_by)]),
    capaSummaries(
      organizationId,
      defects.map(row => row.capa_id)
    )
  ])

  const open = defects.filter(defect => defect.status === 'open').sort((a, b) => Number(b.critical) - Number(a.critical))
  const closed = defects.filter(defect => defect.status !== 'open').slice(0, 10)
  const openCritical = open.filter(defect => defect.critical).length
  const change = changes.get(machine.asset_id)
  const outOfService = asset.status === 'out_of_service'
  const retired = Boolean(asset.retired_at) || asset.status === 'retired'
  const today = todayIn(timeZone)
  const periodic = periodicDue(machine.last_periodic_on, standing.interval_days, today, settings.expiry_notice_days)
  const review = reviewDue(machine.assessment_due_on, today, settings.expiry_notice_days)
  const lastPreUse = inspections.find(row => row.kind === 'pre_use')
  const current = safeguards.filter(guard => !guard.archived_at)
  const approved = loto.filter(row => row.status === 'approved')
  const otherLoto = loto.filter(row => row.status !== 'approved' && row.status !== 'retired')
  const draft = assessments.find(row => row.status === 'draft')
  const canAssess = (here.assess || here.manage) && !retired
  const reportable = [{ id: machine.id, name: asset.name, safeguards: current.map(guard => ({ id: guard.id, description: guard.description })) }]
  const owners = people.map(person => ({ id: person.id, name: person.name }))
  const problems = standing.problems.filter(problem => problem !== 'Out of service.')

  return (
    <div className='flex flex-col gap-6' data-machine-page={asset.name}>
      <div className='flex flex-wrap items-start justify-between gap-4'>
        <div>
          <Link href='/machines/list' className='text-primary text-sm hover:underline'>
            ← Machines
          </Link>
          <div className='mt-1 flex flex-wrap items-center gap-3'>
            <h1 className='text-textPrimary text-3xl font-bold'>{asset.name}</h1>
            <MachineStatusBadge status={asset.status} />
          </div>
          <p className='text-textSecondary mt-2' data-machine-summary>
            {asset.asset_number} · {MACHINE_TYPES[machine.machine_type] || machine.machine_type}
            {asset.manufacturer ? ` · ${asset.manufacturer}${asset.model ? ' ' + asset.model : ''}` : ''}
          </p>
        </div>
        <div className='flex flex-wrap gap-2'>
          {(here.inspect || here.manage) && !retired && !outOfService ? (
            <Button asChild>
              <Link href={`/machines/${machine.id}/inspect?kind=pre_use`} data-start-inspection>
                Start pre-use inspection
              </Link>
            </Button>
          ) : null}
          {here.manage && !retired ? (
            <Button asChild variant='outline'>
              <Link href={`/machines/${machine.id}/inspect?kind=periodic`} data-record-periodic>
                Record periodic inspection
              </Link>
            </Button>
          ) : null}
          <MachineServiceButtons machineId={machine.id} status={asset.status} canManage={here.manage} openCritical={openCritical} />
          {(here.inspect || here.manage) && !retired ? <ReportDefectButton machines={reportable} /> : null}
          {here.manage && !retired ? (
            <Button asChild variant='outline'>
              <Link href={`/machines/${machine.id}/edit`}>Edit</Link>
            </Button>
          ) : null}
          <Button asChild variant='outline'>
            <Link href={'/assets/' + asset.id} data-asset-link>
              Equipment record
            </Link>
          </Button>
        </div>
      </div>
      <MachineTabs active='machines' canManage={Boolean(rights.manage)} />

      {outOfService ? (
        <div className='border-error bg-error/10 text-error rounded-md border-2 p-4' data-out-of-service-banner>
          <p className='text-lg font-bold'>OUT OF SERVICE. Do not use this machine.</p>
          {change?.to_status === 'out_of_service' ? (
            <p className='mt-1 text-sm' data-out-of-service-reason>
              {change.reason || 'No reason given'}
              {change.notes ? `: ${change.notes}` : ''} · {change.actor_name || users.get(change.actor_user_id || '') || ''} {formatWhen(change.changed_at, timeZone)}
            </p>
          ) : null}
          {openCritical ? <p className='mt-1 text-sm'>Close the open critical defects as repaired before returning it to service.</p> : null}
        </div>
      ) : null}

      <Card data-machine-standing={problems.length ? 'problems' : 'ok'}>
        <CardHeader className='pb-2'>
          <CardTitle className='text-base'>Needs attention</CardTitle>
        </CardHeader>
        <CardContent className='text-sm'>
          {problems.length ? (
            <ul className='text-warning flex list-disc flex-col gap-1 pl-5' data-standing-problems>
              {problems.map(problem => (
                <li key={problem} data-standing-problem>
                  {problem}
                </li>
              ))}
            </ul>
          ) : (
            <p className='text-success font-semibold'>Nothing: safeguards, inspections, assessment and LOTO are in order.</p>
          )}
        </CardContent>
      </Card>

      <div className='grid gap-4 md:grid-cols-3'>
        <Card data-periodic-standing={periodic.standing}>
          <CardHeader className='pb-2'>
            <CardTitle className='text-base'>Periodic inspection</CardTitle>
          </CardHeader>
          <CardContent className='flex flex-col gap-1 text-sm'>
            <DueBadge standing={periodic.standing} dueOn={periodic.dueOn} />
            <p className='text-textSecondary' data-periodic-last>
              {machine.last_periodic_on ? `Last done ${formatDate(machine.last_periodic_on)}.` : 'No periodic inspection on record.'} Every {standing.interval_days} days.
            </p>
          </CardContent>
        </Card>
        <Card data-pre-use-standing={lastPreUse ? 'done' : 'none'}>
          <CardHeader className='pb-2'>
            <CardTitle className='text-base'>Pre-use inspection</CardTitle>
          </CardHeader>
          <CardContent className='text-sm'>
            {lastPreUse ? (
              <p>
                Last{' '}
                <Link href={'/machines/inspections/' + lastPreUse.id} className='text-primary hover:underline'>
                  {lastPreUse.result === 'pass' ? 'passed' : 'failed'} {formatWhen(lastPreUse.performed_at, timeZone)}
                </Link>{' '}
                by {lastPreUse.inspector_name}
              </p>
            ) : (
              <p className='text-textSecondary'>No pre-use inspection yet.</p>
            )}
          </CardContent>
        </Card>
        <Card data-assessment-standing={review.standing}>
          <CardHeader className='pb-2'>
            <CardTitle className='text-base'>Guarding risk assessment</CardTitle>
          </CardHeader>
          <CardContent className='flex flex-col gap-1 text-sm'>
            <DueBadge standing={review.standing} dueOn={review.dueOn} />
            <p className='text-textSecondary'>{review.dueOn ? `Review by ${formatDate(review.dueOn)}.` : 'No completed assessment.'}</p>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Machine</CardTitle>
        </CardHeader>
        <CardContent>
          <dl className='grid gap-4 md:grid-cols-3'>
            <Detail label='Type'>{MACHINE_TYPES[machine.machine_type] || machine.machine_type}</Detail>
            <Detail label='Checklist group'>{MACHINE_GROUP_LABELS[machineGroup(machine.machine_type)]}</Detail>
            <Detail label='Location'>{locations.get(asset.location_id || '') || ''}</Detail>
            <Detail label='Hazardous energy'>{machine.energy_sources.map(source => ENERGY_SOURCES[source] || source).join(', ') || 'None recorded'}</Detail>
            <Detail label='Mechanical hazards'>{machine.hazards.map(hazard => MACHINE_HAZARDS[hazard] || hazard).join(', ') || 'None recorded'}</Detail>
            <Detail label='Periodic inspection every'>{`${standing.interval_days} days`}</Detail>
            <Detail label='Manufacturer'>{asset.manufacturer || ''}</Detail>
            <Detail label='Model'>{asset.model || ''}</Detail>
            <Detail label='Serial number'>{asset.serial_number || ''}</Detail>
          </dl>
          {machine.operating_instructions ? (
            <div className='mt-4'>
              <p className='text-sm font-semibold'>Operating instructions</p>
              <p className='whitespace-pre-wrap text-sm'>{machine.operating_instructions}</p>
            </div>
          ) : null}
          {machine.notes ? <p className='mt-4 whitespace-pre-wrap text-sm'>{machine.notes}</p> : null}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Safeguards</CardTitle>
        </CardHeader>
        <CardContent>
          <SafeguardsCard machineId={machine.id} safeguards={safeguards} hazards={machine.hazards} canManage={here.manage && !retired} today={today} />
        </CardContent>
      </Card>

      <Card data-machine-loto>
        <CardHeader className='flex flex-row flex-wrap items-center justify-between gap-2'>
          <CardTitle>Lockout / Tagout</CardTitle>
          {canCreateLoto && !retired ? (
            <Button asChild size='sm' variant='outline'>
              <Link href={'/loto/create?asset=' + asset.id} data-new-loto>
                New LOTO procedure
              </Link>
            </Button>
          ) : null}
        </CardHeader>
        <CardContent className='flex flex-col gap-2 text-sm'>
          {approved.length ? (
            <ul className='flex flex-col gap-1'>
              {approved.map(row => (
                <li key={row.id} data-loto-procedure={row.procedure_number}>
                  <Link href={'/loto/' + row.id} className='text-primary font-medium hover:underline'>
                    {row.procedure_number}
                  </Link>{' '}
                  {row.title}
                  {row.next_review_date ? <span className='text-textSecondary text-xs'> · review by {formatDate(row.next_review_date)}</span> : null}
                </li>
              ))}
            </ul>
          ) : (
            <p className={machine.energy_sources.length && settings.require_loto_procedure ? 'text-error' : 'text-textSecondary'} data-loto-missing>
              {machine.energy_sources.length ? 'No approved LOTO procedure for its hazardous energy (1910.147(c)(4)).' : 'No approved LOTO procedure.'}
            </p>
          )}
          {otherLoto.length ? (
            <p className='text-textSecondary text-xs'>
              Not yet approved:{' '}
              {otherLoto.map((row, index) => (
                <span key={row.id}>
                  {index ? ', ' : ''}
                  <Link href={'/loto/' + row.id} className='hover:underline'>
                    {row.procedure_number}
                  </Link>{' '}
                  ({row.status.replace(/_/g, ' ')})
                </span>
              ))}
            </p>
          ) : null}
        </CardContent>
      </Card>

      <Card data-open-defects>
        <CardHeader>
          <CardTitle>Open defects</CardTitle>
        </CardHeader>
        <CardContent>
          {open.length ? (
            <ul className='flex flex-col gap-3 text-sm'>
              {open.map(defect => {
                const capa = defect.capa_id ? capas.get(defect.capa_id) : null

                return (
                  <li key={defect.id} id={'defect-' + defect.id} className='flex flex-wrap items-start justify-between gap-2' data-defect-row={defect.item_label}>
                    <span>
                      {defect.critical ? (
                        <Badge size='sm' variant='destructive' className='mr-2'>
                          Critical
                        </Badge>
                      ) : null}
                      <span className='font-medium'>{defect.item_label}</span>: {defect.description}
                      <span className='text-textSecondary block text-xs'>
                        {defect.reported_by_name ? defect.reported_by_name + ', ' : ''}
                        {formatWhen(defect.reported_at, timeZone)}
                      </span>
                      {defect.capa_id ? (
                        <Link href={'/corrective-actions/' + defect.capa_id} className='text-primary block text-xs hover:underline' data-defect-capa>
                          Corrective action {capa ? `${capa.action_number} (${capa.status.replace(/_/g, ' ')})` : ''}
                        </Link>
                      ) : null}
                    </span>
                    {here.manage ? (
                      <span className='flex gap-2'>
                        {!defect.capa_id ? <OpenCapaButton subject='defect' subjectId={defect.id} defaultTitle={`${asset.name}: ${defect.item_label}`} defaultSeverity={defect.critical ? 'high' : 'moderate'} people={owners} today={today} /> : null}
                        <MachineDefectCloseButton defectId={defect.id} label={defect.item_label} />
                      </span>
                    ) : null}
                  </li>
                )
              })}
            </ul>
          ) : (
            <p className='text-textSecondary text-sm'>No open defects.</p>
          )}
          {closed.length ? (
            <details className='mt-4 text-sm'>
              <summary className='cursor-pointer font-medium'>Recently closed</summary>
              <ul className='mt-2 flex flex-col gap-1' data-closed-defects>
                {closed.map(defect => (
                  <li key={defect.id} id={'defect-' + defect.id} data-closed-defect={defect.item_label}>
                    <span className='font-medium'>{defect.item_label}</span>: {DEFECT_STATUS_LABELS[defect.status] || defect.status}, {users.get(defect.resolved_by) || ''} {formatWhen(defect.resolved_at, timeZone)}
                    {defect.resolution_note ? ` (${defect.resolution_note})` : ''}
                    {defect.maintenance_id ? <span className='text-textSecondary'> · recorded as maintenance</span> : null}
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Recent inspections</CardTitle>
        </CardHeader>
        <CardContent className='overflow-x-auto p-0'>
          {inspections.length ? (
            <table className='w-full border-collapse text-sm' data-machine-inspections>
              <thead>
                <tr className='border-b text-left'>
                  <th className='px-4 py-2 font-semibold'>Date</th>
                  <th className='px-4 py-2 font-semibold'>Kind</th>
                  <th className='px-4 py-2 font-semibold'>Inspector</th>
                  <th className='px-4 py-2 font-semibold'>Result</th>
                </tr>
              </thead>
              <tbody>
                {inspections.map(row => (
                  <tr key={row.id} className='border-b last:border-0' data-inspection-row={row.kind}>
                    <td className='px-4 py-2'>
                      <Link href={'/machines/inspections/' + row.id} className='text-primary hover:underline'>
                        {row.kind === 'pre_use' ? formatWhen(row.performed_at, timeZone) : formatDate(row.inspected_on)}
                      </Link>
                    </td>
                    <td className='px-4 py-2'>{INSPECTION_KIND_LABELS[row.kind as 'pre_use' | 'periodic'] || row.kind}</td>
                    <td className='px-4 py-2'>
                      {row.inspector_name}
                      {row.source === 'qr_scan' ? <span className='text-textSecondary text-xs'> (QR scan)</span> : null}
                    </td>
                    <td className='px-4 py-2'>
                      <span className={row.result === 'fail' ? 'text-error font-semibold' : ''}>{row.result === 'pass' ? 'Passed' : 'Failed'}</span>
                      {row.took_out_of_service ? <span className='text-error text-xs'> · taken out of service</span> : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className='text-textSecondary p-4 text-sm'>No inspections yet.</p>
          )}
        </CardContent>
      </Card>

      <Card data-machine-assessments>
        <CardHeader className='flex flex-row flex-wrap items-center justify-between gap-2'>
          <CardTitle>Guarding risk assessments</CardTitle>
          {canAssess ? (
            draft ? (
              <Button asChild size='sm' variant='outline'>
                <Link href={'/machines/assessments/' + draft.id} data-open-draft>
                  Continue draft {draft.assessment_number}
                </Link>
              </Button>
            ) : (
              <Button asChild size='sm' variant='outline'>
                <Link href={`/machines/${machine.id}/assessments/new`} data-new-assessment>
                  Start risk assessment
                </Link>
              </Button>
            )
          ) : null}
        </CardHeader>
        <CardContent>
          {assessments.length ? (
            <ul className='flex flex-col gap-1 text-sm'>
              {assessments.map(row => (
                <li key={row.id} className='flex flex-wrap items-center gap-2' data-assessment-row={row.assessment_number}>
                  <Link href={'/machines/assessments/' + row.id} className='text-primary font-medium hover:underline'>
                    {row.assessment_number}
                  </Link>
                  <AssessmentStatusBadge status={row.status} />
                  <span className='text-textSecondary text-xs'>
                    {row.assessed_on ? `assessed ${formatDate(row.assessed_on)}` : 'not dated'}
                    {row.next_review_on ? ` · review by ${formatDate(row.next_review_on)}` : ''}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className='text-textSecondary text-sm'>No guarding risk assessment yet.</p>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>History</CardTitle>
        </CardHeader>
        <CardContent>
          {activity.length ? (
            <ul className='flex flex-col gap-1 text-sm' data-machine-history>
              {activity.map(row => (
                <li key={row.id}>
                  <span className='text-textSecondary'>{formatWhen(row.created_at, timeZone)}</span> · {row.actor_name || users.get(row.actor_user_id) || 'System'} · {row.message}
                </li>
              ))}
            </ul>
          ) : (
            <p className='text-textSecondary text-sm'>Nothing yet.</p>
          )}
        </CardContent>
      </Card>
    </div>
  )
}

export default MachinePage
