import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@repo/ui/components/ui/card'

import { Detail } from '@/components/permits/PermitDetails'
import { formatWhen } from '@/components/permits/format'
import { ArchiveLineButton, OpenCapaButton } from '@/components/manufacturing/MfgActionButtons'
import { DueBadge, LineStatusBadge, MfgTabs, RiskBadge, StartupResultBadge, StopStatusBadge } from '@/components/manufacturing/MfgBadges'
import MfgQrCard from '@/components/manufacturing/MfgQrCard'
import { rightsAt } from '@/lib/forgeManufacturingAccess'
import {
  CONTROL_LEVEL_LABELS,
  daysSinceInjury,
  dueState,
  ENERGY_CONTROL_LABELS,
  formatDate,
  HAZARD_CATEGORY_LABELS,
  LIFT_BAND_LABELS,
  liftBand,
  LINE_TYPE_LABELS,
  NOISE_BAND_LABELS,
  noiseBand,
  noisePermittedHours,
  riskBand,
  sortControls,
  STOP_CATEGORY_LABELS,
  todayIn,
  weakControlsOnly
} from '@/lib/forgeManufacturingRules'
import type { ControlLevel, EnergyControl, HazardCategory, LineType, StopCategory } from '@/lib/forgeManufacturingRules'
import {
  capaSummaries,
  companyDepartments,
  companyPersonnel,
  companyTimeZone,
  lineCourses,
  lineJsas,
  lineMachines,
  listChangeovers,
  listHazards,
  listStartupChecks,
  listStops,
  loadActivity,
  loadLine,
  loadMfgSettings,
  locationNames,
  lotoForAssets,
  machineProfiles,
  mfgPage,
  userNameMap
} from '@/lib/forgeManufacturingServer'

export const metadata: Metadata = { title: 'Production line' }

/**
 * Port slice 25: one production line: its status and any safety hold, its machines in order with their LOTO procedures
 * and machine safety profiles, the training its crew needs and its JSAs, the hazards with their controls, recent
 * startup checks, safety stops and changeovers, its QR sticker and its activity.
 */
const LinePage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params
  const page = await mfgPage()
  const { organizationId } = page
  const line = await loadLine(organizationId, id)

  if (!line) notFound()
  const here = rightsAt(page.rights, line.location_id)

  if (!here.view) notFound()

  const [machines, courses, jsas, hazards, checks, stops, changeovers, activity, settings, timeZone, locations, departments, people] = await Promise.all([
    lineMachines(organizationId, [line.id]),
    lineCourses(organizationId, line.id),
    lineJsas(organizationId, line.id),
    listHazards({ organizationId, lineIds: [line.id], includeClosed: true }),
    listStartupChecks({ organizationId, lineIds: [line.id], limit: 20 }),
    listStops({ organizationId, lineIds: [line.id] }),
    listChangeovers(organizationId, line.id, 20),
    loadActivity(organizationId, line.id, 50),
    loadMfgSettings(organizationId),
    companyTimeZone(organizationId),
    locationNames(organizationId),
    companyDepartments(organizationId),
    here.manage ? companyPersonnel(organizationId) : Promise.resolve([])
  ])

  const assetIds = machines.map(item => item.asset_id)

  const [loto, profiles, capas, names] = await Promise.all([
    lotoForAssets(organizationId, assetIds),
    machineProfiles(organizationId, assetIds),
    capaSummaries(organizationId, [...hazards.map(item => item.capa_id), ...checks.map(item => item.capa_id), ...stops.map(item => item.capa_id)]),
    userNameMap([line.supervisor_user_id, ...checks.map(item => item.checked_by_user_id), ...changeovers.map(item => item.completed_by_user_id), ...activity.map(item => item.actor_user_id)])
  ])

  const today = todayIn(timeZone)
  const archived = line.status === 'archived'
  const openHazards = hazards.filter(item => item.status !== 'closed')
  const closedHazards = hazards.filter(item => item.status === 'closed')
  const injuryDays = daysSinceInjury(stops, today)
  const lotoById = new Map(loto.map(item => [item.id, item]))
  const machineName = new Map(machines.map(item => [item.asset_id, item.asset ? `${item.asset.asset_number} ${item.asset.name}` : 'Machine']))
  const department = departments.find(item => item.id === line.department_id)

  const capaLink = (capaId: string | null) => {
    const capa = capaId ? capas.get(capaId) : null

    return capa ? (
      <Link href={'/corrective-actions/' + capa.id} className='text-primary text-xs hover:underline'>
        {capa.action_number} ({capa.status.replace(/_/g, ' ')})
      </Link>
    ) : null
  }

  return (
    <div className='flex flex-col gap-6'>
      <MfgTabs active='lines' canManage={page.canSettings} />
      <div className='flex flex-wrap items-start justify-between gap-3'>
        <div>
          <p className='text-textSecondary text-sm'>
            <Link href='/manufacturing/lines' className='hover:underline'>
              Production lines
            </Link>{' '}
            / {line.line_number}
          </p>
          <h1 className='text-textPrimary mt-1 flex flex-wrap items-center gap-3 text-3xl font-bold' data-line-heading={line.line_number}>
            {line.name} <LineStatusBadge status={line.status} />
          </h1>
          <p className='text-textSecondary mt-1'>
            {LINE_TYPE_LABELS[line.line_type as LineType] || line.line_type} · {locations.get(line.location_id) || ''}
            {department ? ` · ${department.name}` : ''}
          </p>
        </div>
        <div className='flex flex-wrap gap-2'>
          {!archived && here.operate ? (
            <Button asChild>
              <Link href={`/manufacturing/lines/${line.id}/startup`} data-line-startup>
                Startup check
              </Link>
            </Button>
          ) : null}
          {!archived && here.report ? (
            <Button asChild variant='destructive'>
              <Link href={`/manufacturing/lines/${line.id}/stop`} data-line-stop>
                Report safety stop
              </Link>
            </Button>
          ) : null}
          {!archived && here.operate ? (
            <Button asChild variant='outline'>
              <Link href={`/manufacturing/lines/${line.id}/changeover`} data-line-changeover>
                Changeover
              </Link>
            </Button>
          ) : null}
          <Button asChild variant='outline'>
            <Link href={`/manufacturing/lines/${line.id}/print`} data-line-print>
              Safety sheet
            </Link>
          </Button>
          {!archived && here.manage ? (
            <Button asChild variant='outline'>
              <Link href={`/manufacturing/lines/${line.id}/edit`} data-line-edit>
                Edit
              </Link>
            </Button>
          ) : null}
          {!archived && here.manage ? <ArchiveLineButton lineId={line.id} /> : null}
        </div>
      </div>

      {line.status === 'safety_hold' ? (
        <p className='border-error text-error rounded-md border p-4 text-sm font-medium' data-line-hold>
          SAFETY HOLD{line.held_at ? ` since ${formatWhen(line.held_at, timeZone)}` : ''}: {line.hold_reason || 'Do not run the line.'}
        </p>
      ) : null}
      {archived && line.archived_note ? <p className='text-textSecondary text-sm'>Retired: {line.archived_note}</p> : null}

      <Card>
        <CardContent className='pt-6'>
          <dl className='grid gap-4 sm:grid-cols-2 lg:grid-cols-4'>
            <Detail label='Shifts per day'>{line.shifts}</Detail>
            <Detail label='Supervisor'>{line.supervisor_user_id ? names.get(line.supervisor_user_id) : ''}</Detail>
            <Detail label='Last startup check'>{line.last_startup_on ? formatDate(line.last_startup_on) : 'None yet'}</Detail>
            <Detail label='Since the last injury'>
              <span data-line-injury-days={injuryDays ?? 'none'}>{injuryDays === null ? 'No injury stop recorded' : `${injuryDays} day${injuryDays === 1 ? '' : 's'}`}</span>
            </Detail>
            <Detail label='Products'>{line.products}</Detail>
            <Detail label='Notes'>{line.notes}</Detail>
          </dl>
        </CardContent>
      </Card>

      <Card data-line-section='machines'>
        <CardHeader>
          <CardTitle className='text-lg'>Machines, in line order ({machines.length})</CardTitle>
        </CardHeader>
        <CardContent>
          {machines.length ? (
            <ol className='flex flex-col gap-2 text-sm'>
              {machines.map((item, index) => {
                const procedures = loto.filter(procedure => procedure.asset_id === item.asset_id)

                return (
                  <li key={item.asset_id} className='flex flex-col gap-1 border-b pb-2 last:border-b-0' data-detail-machine={item.asset?.asset_number || item.asset_id}>
                    <span>
                      {index + 1}.{' '}
                      <Link href={'/assets/' + item.asset_id} className='text-primary font-medium hover:underline'>
                        {machineName.get(item.asset_id)}
                      </Link>
                      {item.station ? <span className='text-textSecondary'> · station {item.station}</span> : null}
                      {item.asset?.status === 'out_of_service' ? <span className='text-error'> · out of service</span> : null}
                    </span>
                    <span className='text-textSecondary flex flex-wrap gap-x-4 gap-y-1 text-xs'>
                      {procedures.length ? (
                        procedures.map(procedure => (
                          <Link key={procedure.id} href={'/loto/' + procedure.id} className='text-primary hover:underline' data-detail-loto={procedure.procedure_number}>
                            LOTO {procedure.procedure_number} {procedure.title} ({procedure.status})
                          </Link>
                        ))
                      ) : (
                        <span>No LOTO procedure</span>
                      )}
                      {profiles.get(item.asset_id) ? (
                        <Link href={'/machines/' + profiles.get(item.asset_id)} className='text-primary hover:underline'>
                          Machine safety profile
                        </Link>
                      ) : null}
                    </span>
                  </li>
                )
              })}
            </ol>
          ) : (
            <p className='text-textSecondary text-sm'>No machines on this line yet.</p>
          )}
        </CardContent>
      </Card>

      <div className='grid gap-6 lg:grid-cols-2'>
        <Card data-line-section='courses'>
          <CardHeader>
            <CardTitle className='text-lg'>Training the crew needs</CardTitle>
          </CardHeader>
          <CardContent>
            {courses.length ? (
              <ul className='list-disc pl-5 text-sm'>
                {courses.map(course => (
                  <li key={course.id}>
                    {course.code ? `${course.code} ` : ''}
                    {course.title}
                  </li>
                ))}
              </ul>
            ) : (
              <p className='text-textSecondary text-sm'>No required training set.</p>
            )}
          </CardContent>
        </Card>
        <Card data-line-section='jsas'>
          <CardHeader>
            <CardTitle className='text-lg'>Job safety analyses</CardTitle>
          </CardHeader>
          <CardContent>
            {jsas.length ? (
              <ul className='list-disc pl-5 text-sm'>
                {jsas.map(jsa => (
                  <li key={jsa.id}>
                    <Link href={'/jsas/' + jsa.id} className='text-primary hover:underline'>
                      {jsa.number} {jsa.title}
                    </Link>
                  </li>
                ))}
              </ul>
            ) : (
              <p className='text-textSecondary text-sm'>No JSAs linked.</p>
            )}
          </CardContent>
        </Card>
      </div>

      <Card data-line-section='hazards'>
        <CardHeader>
          <CardTitle className='flex flex-wrap items-center justify-between gap-2 text-lg'>
            Hazards ({openHazards.length} open)
            {!archived && here.manage ? (
              <Button asChild size='sm'>
                <Link href={`/manufacturing/lines/${line.id}/hazards/new`} data-add-hazard>
                  Add hazard
                </Link>
              </Button>
            ) : null}
          </CardTitle>
        </CardHeader>
        <CardContent className='flex flex-col gap-3'>
          {openHazards.length ? null : <p className='text-textSecondary text-sm'>No open hazards recorded.</p>}
          {[...openHazards, ...closedHazards].map(hazard => {
            const band = riskBand(hazard.severity, hazard.likelihood)
            const residual = riskBand(hazard.residual_severity, hazard.residual_likelihood)
            const noise = noiseBand(hazard.noise_twa_dba)
            const lift = liftBand(hazard.lift_index)
            const closed = hazard.status === 'closed'

            return (
              <div key={hazard.id} id={'hazard-' + hazard.id} className={'flex flex-col gap-2 rounded-md border p-3 text-sm' + (closed ? ' opacity-70' : '')} data-hazard-row={hazard.hazard_number} data-hazard-status={hazard.status}>
                <div className='flex flex-wrap items-center justify-between gap-2'>
                  <span className='flex flex-wrap items-center gap-2'>
                    <span className='font-semibold'>{hazard.hazard_number}</span>
                    <span>{HAZARD_CATEGORY_LABELS[hazard.category as HazardCategory] || hazard.category}</span>
                    <RiskBadge band={band} />
                    {residual ? <RiskBadge band={residual} label={`After controls: ${residual}`} /> : null}
                    {weakControlsOnly(hazard.controls, band) && !closed ? (
                      <span className='text-error text-xs font-semibold' data-hazard-weak>
                        Only procedures or PPE
                      </span>
                    ) : null}
                    {closed ? <span className='text-textSecondary text-xs'>Closed</span> : null}
                  </span>
                  <span className='flex flex-wrap items-center gap-2'>
                    {!closed ? <DueBadge state={dueState(hazard.review_due_on, today, settings.reminder_days)} dueOn={hazard.review_due_on} label='Review' /> : null}
                    {capaLink(hazard.capa_id)}
                    {!closed && !archived && here.manage ? (
                      <Link href={`/manufacturing/hazards/${hazard.id}/edit`} className='text-primary text-xs hover:underline' data-hazard-edit>
                        Review or edit
                      </Link>
                    ) : null}
                    {!closed && !archived && here.manage && !hazard.capa_id ? (
                      <OpenCapaButton
                        kind='hazard'
                        subjectId={hazard.id}
                        defaultTitle={`Control ${HAZARD_CATEGORY_LABELS[hazard.category as HazardCategory]?.toLowerCase() || 'the hazard'} on ${line.line_number}`}
                        defaultSeverity={band === 'critical' || band === 'high' ? 'high' : 'moderate'}
                        people={people}
                        today={today}
                      />
                    ) : null}
                  </span>
                </div>
                <p>
                  {hazard.description}
                  {hazard.station ? <span className='text-textSecondary'> · station {hazard.station}</span> : null}
                  {hazard.asset_id ? <span className='text-textSecondary'> · {machineName.get(hazard.asset_id) || 'machine'}</span> : null}
                </p>
                {hazard.controls.length ? (
                  <ul className='text-textSecondary list-disc pl-5 text-xs'>
                    {sortControls(hazard.controls).map((control, index) => (
                      <li key={index}>
                        <span className='font-medium'>{CONTROL_LEVEL_LABELS[control.level as ControlLevel] || control.level}:</span> {control.text}
                      </li>
                    ))}
                  </ul>
                ) : null}
                {noise ? (
                  <p className='text-xs' data-detail-noise={noise}>
                    Noise {hazard.noise_twa_dba} dBA 8-hour TWA: {NOISE_BAND_LABELS[noise]}, {Math.round(noisePermittedHours(Number(hazard.noise_twa_dba)) * 10) / 10} h permitted
                  </p>
                ) : null}
                {lift && hazard.lift_rwl_lb !== null ? (
                  <p className='text-xs' data-detail-lift={lift}>
                    Lift {hazard.lift_load_lb} lb: recommended weight limit {hazard.lift_rwl_lb} lb, lifting index {hazard.lift_index} ({LIFT_BAND_LABELS[lift]})
                  </p>
                ) : null}
                {closed && hazard.closed_note ? <p className='text-textSecondary text-xs'>Closed: {hazard.closed_note}</p> : null}
              </div>
            )
          })}
        </CardContent>
      </Card>

      <Card data-line-section='startup'>
        <CardHeader>
          <CardTitle className='text-lg'>Recent startup checks</CardTitle>
        </CardHeader>
        <CardContent>
          {checks.length ? (
            <ul className='flex flex-col gap-2 text-sm'>
              {checks.map(check => (
                <li key={check.id} id={'check-' + check.id} className='flex flex-col gap-1 border-b pb-2 last:border-b-0' data-check-row={check.check_number} data-check-result={check.result}>
                  <span className='flex flex-wrap items-center justify-between gap-2'>
                    <span className='flex flex-wrap items-center gap-2'>
                      <StartupResultBadge result={check.result} />
                      <span className='font-medium'>{check.check_number}</span>
                      <span className='text-textSecondary'>
                        {formatDate(check.check_date)} · shift {check.shift} · {check.crew_personnel_ids.length} crew
                        {check.checked_by_user_id ? ` · ${names.get(check.checked_by_user_id) || ''}` : ''}
                      </span>
                    </span>
                    <span className='flex flex-wrap items-center gap-2'>
                      {capaLink(check.capa_id)}
                      {check.result !== 'pass' && !check.capa_id && !archived && here.manage ? (
                        <OpenCapaButton kind='startup_check' subjectId={check.id} defaultTitle={`Fix startup check problems on ${line.line_number}`} people={people} today={today} />
                      ) : null}
                    </span>
                  </span>
                  {check.problems.length ? (
                    <ul className={(check.result === 'hold' ? 'text-error' : 'text-warning') + ' list-disc pl-5 text-xs'}>
                      {check.problems.map(problem => (
                        <li key={problem}>{problem}</li>
                      ))}
                    </ul>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : (
            <p className='text-textSecondary text-sm'>No startup checks yet.</p>
          )}
        </CardContent>
      </Card>

      <Card data-line-section='stops'>
        <CardHeader>
          <CardTitle className='text-lg'>Safety stops ({stops.length})</CardTitle>
        </CardHeader>
        <CardContent>
          {stops.length ? (
            <ul className='flex flex-col gap-2 text-sm'>
              {stops.slice(0, 30).map(stop => (
                <li key={stop.id} className='flex flex-wrap items-baseline justify-between gap-2' data-line-stop-row={stop.stop_number}>
                  <span className='flex flex-wrap items-center gap-2'>
                    <StopStatusBadge status={stop.status} holds={stop.holds_line} />
                    <Link href={'/manufacturing/stops/' + stop.id} className='text-primary font-medium hover:underline'>
                      {stop.stop_number}
                    </Link>
                    <span>{STOP_CATEGORY_LABELS[stop.category as StopCategory] || stop.category}</span>
                    {stop.injury ? <span className='text-error text-xs font-semibold'>Injury</span> : null}
                  </span>
                  <span className='text-textSecondary text-xs'>{formatWhen(stop.occurred_at, timeZone)}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className='text-textSecondary text-sm'>No safety stops reported.</p>
          )}
        </CardContent>
      </Card>

      <Card data-line-section='changeovers'>
        <CardHeader>
          <CardTitle className='text-lg'>Recent changeovers</CardTitle>
        </CardHeader>
        <CardContent>
          {changeovers.length ? (
            <ul className='flex flex-col gap-2 text-sm'>
              {changeovers.map(item => {
                const procedure = item.loto_procedure_id ? lotoById.get(item.loto_procedure_id) : null

                return (
                  <li key={item.id} className='flex flex-col gap-1 border-b pb-2 last:border-b-0' data-changeover-row={item.changeover_number}>
                    <span>
                      <span className='font-medium'>{item.changeover_number}</span> {formatDate(item.changed_on)}: {item.from_product ? `${item.from_product} to ` : ''}
                      {item.to_product}
                      {item.completed_by_user_id ? <span className='text-textSecondary'> · {names.get(item.completed_by_user_id)}</span> : null}
                    </span>
                    <span className='text-textSecondary text-xs'>
                      {ENERGY_CONTROL_LABELS[item.energy_control as EnergyControl] || item.energy_control}
                      {procedure ? (
                        <>
                          {': '}
                          <Link href={'/loto/' + procedure.id} className='text-primary hover:underline'>
                            {procedure.procedure_number}
                          </Link>
                        </>
                      ) : null}
                      {item.alternative_protection ? `: ${item.alternative_protection}` : ''}
                      {item.first_piece_ok ? ' · first piece accepted' : ''}
                    </span>
                  </li>
                )
              })}
            </ul>
          ) : (
            <p className='text-textSecondary text-sm'>No changeovers recorded.</p>
          )}
        </CardContent>
      </Card>

      <MfgQrCard organizationId={organizationId} lineId={line.id} canCreate={!archived && here.manage && page.canCreateQr} />

      <Card data-line-section='activity'>
        <CardHeader>
          <CardTitle className='text-lg'>Activity</CardTitle>
        </CardHeader>
        <CardContent>
          {activity.length ? (
            <ul className='flex flex-col gap-1 text-sm'>
              {activity.map(item => (
                <li key={item.id} className='flex flex-wrap justify-between gap-2' data-activity={item.action}>
                  <span>{item.message}</span>
                  <span className='text-textSecondary text-xs'>
                    {item.actor_user_id ? `${names.get(item.actor_user_id) || ''} · ` : ''}
                    {formatWhen(item.created_at, timeZone)}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className='text-textSecondary text-sm'>No activity yet.</p>
          )}
        </CardContent>
      </Card>
    </div>
  )
}

export default LinePage
