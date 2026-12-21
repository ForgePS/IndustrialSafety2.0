import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { Badge } from '@repo/ui/components/ui/badge'
import { Button } from '@repo/ui/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@repo/ui/components/ui/card'

import { AddSdsButton, ConfirmSdsButton, DiscontinueChemicalButton, OpenExposureCapaButton, ReviewChemicalButton } from '@/components/chemicals/ChemicalActionButtons'
import { ChemicalStatusBadge, DueBadge, ExposureBadge, NfpaDiamond, Pictograms, SignalWordBadge } from '@/components/chemicals/ChemicalBadges'
import ChemicalTabs from '@/components/chemicals/ChemicalTabs'
import { Detail } from '@/components/permits/PermitDetails'
import { formatWhen } from '@/components/permits/format'
import {
  capaSummaries,
  chemicalRights,
  chemicalStandingFromDb,
  companyLocations,
  companyPersonnel,
  companyTimeZone,
  companyWide,
  covers,
  eitherGrant,
  listContainers,
  listExposures,
  loadActivity,
  loadChemical,
  loadChemicalSettings,
  loadComponents,
  listedEhs,
  loadSds,
  locationNames,
  locationsIn,
  personnelNames,
  sdsDocumentChoices,
  sdsSourceLabel,
  trainingCourseChoices,
  trainingGapsFromDb,
  userNameMap,
  viewGrant
} from '@/lib/forgeChemicalAccess'
import {
  densityLbPerGal,
  dueStanding,
  EXPOSURE_UNITS,
  formatDate,
  HAZARD_CLASSES,
  LIMIT_TYPES,
  NFPA_SPECIALS,
  percentOfLimit,
  PHYSICAL_STATES,
  PPE_OPTIONS,
  STORAGE_GROUP_LABELS,
  STORAGE_TYPES,
  tier2Threshold,
  todayIn,
  totalQuantity
} from '@/lib/forgeChemicalRules'
import { appPath } from '@/lib/appPath'
import type { StorageGroup } from '@/lib/forgeChemicalRules'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

export const metadata: Metadata = { title: 'Chemical' }

const LANGUAGES: Record<string, string> = { en: 'English', es: 'Spanish', fr: 'French' }

const lines = (value: string | null) => (value || '').split(/\r?\n/).map(line => line.trim()).filter(Boolean)

/**
 * Port slice 22: one chemical: what is wrong with it now (forge_chemical_standing), approval, GHS hazards, NFPA 704,
 * PPE, ingredients, safety data sheets, containers by location, exposure samples and history, with the actions the
 * person may take.
 */
const ChemicalPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params
  const context = await requireTenantPermission('chemicals.view')
  const organizationId = context.activeOrganization.id
  const rights = await chemicalRights(organizationId, context.user.id, context.access)
  const chemical = await loadChemical(organizationId, id)

  if (!chemical) notFound()

  const monitor = eitherGrant(rights.approve, rights.manage)
  const canSds = Boolean(rights.inventory || rights.approve || rights.manage) || (chemical.status === 'requested' && chemical.requested_by === context.user.id && Boolean(rights.request))
  const ownRequest = chemical.status === 'requested' && chemical.requested_by === context.user.id && Boolean(rights.request)
  const closed = chemical.status === 'rejected' || chemical.status === 'discontinued'

  const [timeZone, settings, components, sdsRows, containers, standing, activity, locations, allLocations, exposures, documents] = await Promise.all([
    companyTimeZone(organizationId),
    loadChemicalSettings(organizationId),
    loadComponents(organizationId, chemical.id),
    loadSds(organizationId, [chemical.id]),
    listContainers({ organizationId, grant: viewGrant(rights), chemicalIds: [chemical.id] }),
    chemicalStandingFromDb(organizationId, chemical.id),
    loadActivity(organizationId, chemical.id),
    locationNames(organizationId),
    companyLocations(organizationId),
    monitor ? listExposures({ organizationId, grant: monitor, chemicalId: chemical.id }) : Promise.resolve([]),
    canSds && !closed ? sdsDocumentChoices(organizationId) : Promise.resolve([])
  ])

  // Training gaps name people: shown to those who keep the inventory, approve or manage at that location.
  const keeper = eitherGrant(rights.inventory, rights.approve, rights.manage)

  const [users, capas, people, sampled, courses, gaps, ehsListed] = await Promise.all([
    userNameMap([chemical.requested_by, chemical.reviewed_by, ...activity.map(row => row.actor_user_id), ...sdsRows.map(row => row.uploaded_by)]),
    capaSummaries(organizationId, exposures.map(row => row.capa_id)),
    monitor && exposures.some(row => !row.capa_id) ? companyPersonnel(organizationId) : Promise.resolve([]),
    personnelNames(organizationId, exposures.map(row => row.personnel_id)),
    chemical.required_course_ids.length ? trainingCourseChoices(organizationId) : Promise.resolve([]),
    chemical.required_course_ids.length && keeper ? trainingGapsFromDb(organizationId, { chemicalId: chemical.id }) : Promise.resolve([]),
    listedEhs(components.map(row => row.cas_number))
  ])

  const visibleGaps = gaps.filter(gap => covers(keeper, gap.location_id))
  const gapsByLocation = new Map<string, typeof visibleGaps>()

  for (const gap of visibleGaps) gapsByLocation.set(gap.location_name, [...(gapsByLocation.get(gap.location_name) || []), gap])
  const courseTitle = new Map(courses.map(course => [course.id, course.title]))
  const ehs = chemical.ehs || ehsListed.length > 0
  const tpq = Math.min(...[chemical.ehs_tpq_lb, ...ehsListed.map(row => row.tpq_lb)].filter((value): value is number => typeof value === 'number' && value > 0))
  const density = densityLbPerGal(chemical.density_lb_per_gal, chemical.specific_gravity)

  const today = todayIn(timeZone)
  const current = sdsRows.filter(row => row.is_current)
  const currentEn = current.find(row => row.language === 'en') || null
  const history = sdsRows.filter(row => !row.is_current)
  const review = dueStanding(chemical.sds_review_due_on, today, settings.expiry_notice_days)
  const canInventory = Boolean(rights.inventory || rights.manage)
  const stockable = chemical.status === 'approved' || chemical.status === 'restricted' || (chemical.status === 'requested' && !settings.require_approval)
  const approveLocations = locationsIn(rights.approve, allLocations)

  const byLocation = new Map<string, typeof containers>()

  for (const container of containers) byLocation.set(container.location_id, [...(byLocation.get(container.location_id) || []), container])

  return (
    <div className='flex flex-col gap-6' data-chemical-page={chemical.product_name}>
      <div className='flex flex-wrap items-start justify-between gap-4'>
        <div>
          <Link href='/chemicals/list' className='text-primary text-sm hover:underline'>
            ← Chemicals
          </Link>
          <div className='mt-1 flex flex-wrap items-center gap-3'>
            <h1 className='text-textPrimary text-3xl font-bold'>{chemical.product_name}</h1>
            <ChemicalStatusBadge status={chemical.status} />
            <SignalWordBadge word={chemical.signal_word} />
          </div>
          <p className='text-textSecondary mt-2' data-chemical-summary>
            {chemical.chemical_number} · {PHYSICAL_STATES[chemical.physical_state] || chemical.physical_state}
            {chemical.manufacturer ? ` · ${chemical.manufacturer}` : ''}
            {chemical.product_code ? ` · ${chemical.product_code}` : ''}
          </p>
        </div>
        <div className='flex flex-wrap gap-2' data-chemical-actions>
          {rights.approve && !closed ? (
            <ReviewChemicalButton
              chemicalId={chemical.id}
              status={chemical.status}
              hasCurrentSds={current.length > 0}
              settings={settings}
              locations={companyWide(rights.approve) ? allLocations : approveLocations}
              companyWide={companyWide(rights.approve)}
              initialConditions={chemical.conditions || ''}
              initialLocations={chemical.allowed_location_ids}
            />
          ) : null}
          {canInventory && stockable ? (
            <Button asChild variant='outline'>
              <Link href={'/chemicals/inventory/new?chemical=' + chemical.id} data-add-container>
                Add container
              </Link>
            </Button>
          ) : null}
          <Button asChild variant='outline'>
            <Link href={`/chemicals/${chemical.id}/label`} data-print-label>
              Print label
            </Link>
          </Button>
          {(companyWide(rights.manage) || ownRequest) && chemical.status !== 'discontinued' ? (
            <Button asChild variant='outline'>
              <Link href={`/chemicals/${chemical.id}/edit`} data-edit-chemical>
                Edit
              </Link>
            </Button>
          ) : null}
          {companyWide(rights.manage) && !closed ? <DiscontinueChemicalButton chemicalId={chemical.id} /> : null}
        </div>
      </div>
      <ChemicalTabs active='catalog' canManage={Boolean(rights.manage)} canMonitor={Boolean(monitor)} />

      <Card data-chemical-standing={standing.problems.length ? 'problems' : 'ok'}>
        <CardHeader className='pb-2'>
          <CardTitle className='text-base'>Needs attention</CardTitle>
        </CardHeader>
        <CardContent className='text-sm'>
          {standing.problems.length ? (
            <ul className='text-warning flex list-disc flex-col gap-1 pl-5' data-standing-problems>
              {standing.problems.map(problem => (
                <li key={problem} data-standing-problem>
                  {problem}
                </li>
              ))}
            </ul>
          ) : (
            <p className='text-success font-semibold'>Nothing: approval, safety data sheet and containers are in order.</p>
          )}
        </CardContent>
      </Card>

      <div className='grid gap-4 lg:grid-cols-3'>
        <Card className='lg:col-span-2' data-chemical-ghs>
          <CardHeader className='pb-2'>
            <CardTitle className='text-base'>GHS hazards</CardTitle>
          </CardHeader>
          <CardContent className='flex flex-col gap-3 text-sm'>
            <Pictograms pictograms={chemical.pictograms} />
            <dl className='grid gap-3 md:grid-cols-2'>
              <Detail label='Hazard classes'>{chemical.hazard_classes.map(item => HAZARD_CLASSES[item] || item).join(', ')}</Detail>
              <Detail label='Stored as'>{chemical.storage_groups.map(group => STORAGE_GROUP_LABELS[group as StorageGroup] || group).join(', ')}</Detail>
              {chemical.flammable_category ? (
                <Detail label='Flammable liquid'>
                  Category {chemical.flammable_category}
                  {chemical.flash_point_f !== null ? `, flash point ${chemical.flash_point_f} °F` : ''}
                </Detail>
              ) : null}
              {chemical.corrosive_kind ? <Detail label='Corrosive'>{chemical.corrosive_kind === 'acid' ? 'Acid' : 'Base'}</Detail> : null}
            </dl>
            <div className='grid gap-3 md:grid-cols-2'>
              <div data-hazard-statements>
                <p className='text-textSecondary text-xs font-medium uppercase'>Hazard statements</p>
                {lines(chemical.hazard_statements).length ? (
                  <ul className='list-disc pl-5'>
                    {lines(chemical.hazard_statements).map(line => (
                      <li key={line}>{line}</li>
                    ))}
                  </ul>
                ) : (
                  <p>—</p>
                )}
              </div>
              <div data-precautionary-statements>
                <p className='text-textSecondary text-xs font-medium uppercase'>Precautionary statements</p>
                {lines(chemical.precautionary_statements).length ? (
                  <ul className='list-disc pl-5'>
                    {lines(chemical.precautionary_statements).map(line => (
                      <li key={line}>{line}</li>
                    ))}
                  </ul>
                ) : (
                  <p>—</p>
                )}
              </div>
            </div>
            <dl>
              <Detail label='First aid'>{chemical.first_aid}</Detail>
            </dl>
          </CardContent>
        </Card>
        <Card data-chemical-nfpa>
          <CardHeader className='pb-2'>
            <CardTitle className='text-base'>NFPA 704 and PPE</CardTitle>
          </CardHeader>
          <CardContent className='flex flex-col gap-3 text-sm'>
            <NfpaDiamond health={chemical.nfpa_health} flammability={chemical.nfpa_flammability} instability={chemical.nfpa_instability} special={chemical.nfpa_special} />
            {chemical.nfpa_special ? <p className='text-textSecondary text-xs'>{NFPA_SPECIALS[chemical.nfpa_special]}</p> : null}
            <dl className='flex flex-col gap-2'>
              <Detail label='PPE'>{chemical.ppe_required.map(item => PPE_OPTIONS[item] || item).join(', ')}</Detail>
              {chemical.glove_type ? <Detail label='Gloves'>{chemical.glove_type}</Detail> : null}
              {chemical.respirator_type ? <Detail label='Respirator'>{chemical.respirator_type}</Detail> : null}
              <Detail label='Supplier'>{[chemical.manufacturer, chemical.manufacturer_phone].filter(Boolean).join(' · ')}</Detail>
              <Detail label='Emergency phone'>{chemical.emergency_phone}</Detail>
              {chemical.intended_use ? <Detail label='Used for'>{chemical.intended_use}</Detail> : null}
            </dl>
          </CardContent>
        </Card>
      </div>

      <Card data-chemical-approval>
        <CardHeader className='pb-2'>
          <CardTitle className='text-base'>Approval</CardTitle>
        </CardHeader>
        <CardContent>
          <dl className='grid gap-3 text-sm md:grid-cols-3'>
            <Detail label='Status'>
              <ChemicalStatusBadge status={chemical.status} />
            </Detail>
            <Detail label='Requested'>
              {[users.get(chemical.requested_by || ''), chemical.requested_at ? formatWhen(chemical.requested_at, timeZone) : null].filter(Boolean).join(', ')}
            </Detail>
            <Detail label='Reason'>{chemical.request_reason}</Detail>
            <Detail label='Reviewed'>{chemical.reviewed_at ? [users.get(chemical.reviewed_by || ''), formatWhen(chemical.reviewed_at, timeZone)].filter(Boolean).join(', ') : ''}</Detail>
            <Detail label={chemical.status === 'rejected' ? 'Why rejected' : chemical.status === 'discontinued' ? 'Why discontinued' : 'Review note'}>{chemical.review_note}</Detail>
            {chemical.status === 'restricted' ? (
              <>
                <Detail label='Conditions of use'>
                  <span data-chemical-conditions>{chemical.conditions}</span>
                </Detail>
                <Detail label='Approved locations'>
                  <span data-chemical-allowed-locations>{chemical.allowed_location_ids.length ? chemical.allowed_location_ids.map(item => locations.get(item) || 'Unknown').join(', ') : 'Every location'}</span>
                </Detail>
              </>
            ) : null}
          </dl>
        </CardContent>
      </Card>

      <Card data-chemical-components>
        <CardHeader className='pb-2'>
          <CardTitle className='text-base'>Ingredients and exposure limits</CardTitle>
        </CardHeader>
        <CardContent className='overflow-x-auto'>
          {components.length ? (
            <table className='w-full border-collapse text-sm'>
              <thead>
                <tr className='border-b text-left'>
                  <th className='py-1 pr-3 font-semibold'>Ingredient</th>
                  <th className='py-1 pr-3 font-semibold'>CAS</th>
                  <th className='py-1 pr-3 font-semibold'>%</th>
                  <th className='py-1 pr-3 font-semibold'>OSHA PEL</th>
                  <th className='py-1 pr-3 font-semibold'>ACGIH TLV</th>
                </tr>
              </thead>
              <tbody>
                {components.map(row => (
                  <tr key={row.id} className='border-b last:border-0' data-component={row.name}>
                    <td className='py-1 pr-3'>
                      {row.name}
                      {row.carcinogen ? (
                        <Badge size='sm' variant='destructive' className='ml-2'>
                          Carcinogen
                        </Badge>
                      ) : null}
                    </td>
                    <td className='py-1 pr-3'>{row.cas_number || '—'}</td>
                    <td className='py-1 pr-3'>
                      {row.percent_min === null && row.percent_max === null ? '—' : row.percent_min === row.percent_max ? row.percent_min : `${row.percent_min ?? 0}-${row.percent_max ?? '?'}`}
                    </td>
                    <td className='py-1 pr-3'>{row.osha_pel || '—'}</td>
                    <td className='py-1 pr-3'>{row.acgih_tlv || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className='text-textSecondary text-sm'>No ingredients listed.</p>
          )}
        </CardContent>
      </Card>

      <Card data-sds-card>
        <CardHeader className='flex flex-row flex-wrap items-center justify-between gap-2 pb-2'>
          <CardTitle className='text-base'>Safety data sheet</CardTitle>
          <div className='flex flex-wrap gap-2'>
            {canSds && !closed ? <AddSdsButton chemicalId={chemical.id} documents={documents} currentRevision={currentEn?.revision_date || null} today={today} label={current.length ? 'Add SDS revision' : 'Add SDS'} /> : null}
            {current.length && (rights.inventory || rights.approve || rights.manage) && !closed ? <ConfirmSdsButton chemicalId={chemical.id} /> : null}
          </div>
        </CardHeader>
        <CardContent className='flex flex-col gap-3 text-sm'>
          {current.length ? (
            <ul className='flex flex-col gap-2' data-sds-current>
              {current.map(row => (
                <li key={row.id} className='flex flex-wrap items-center justify-between gap-2 rounded-md border p-2' data-sds-row={row.id}>
                  <span>
                    <a href={appPath('/chemicals/sds/' + row.id)} target='_blank' rel='noreferrer' className='text-primary font-medium hover:underline' data-sds-open>
                      SDS revised {formatDate(row.revision_date)}
                    </a>{' '}
                    <span className='text-textSecondary text-xs'>
                      {LANGUAGES[row.language] || row.language} · {sdsSourceLabel(row)}
                      {row.notes ? ` · ${row.notes}` : ''}
                    </span>
                  </span>
                  {review.standing !== 'none' ? <DueBadge standing={review.standing} dueOn={chemical.sds_review_due_on} label='Review' /> : null}
                </li>
              ))}
            </ul>
          ) : (
            <p className='text-error' data-sds-missing>
              No safety data sheet on file.
            </p>
          )}
          {chemical.sds_reviewed_on ? <p className='text-textSecondary text-xs'>Last checked {formatDate(chemical.sds_reviewed_on)}.</p> : null}
          {history.length ? (
            <details data-sds-history>
              <summary className='cursor-pointer text-xs font-medium'>Earlier revisions ({history.length})</summary>
              <ul className='mt-2 flex flex-col gap-1 text-xs'>
                {history.map(row => (
                  <li key={row.id}>
                    <a href={appPath('/chemicals/sds/' + row.id)} target='_blank' rel='noreferrer' className='text-primary hover:underline'>
                      Revised {formatDate(row.revision_date)}
                    </a>{' '}
                    <span className='text-textSecondary'>
                      {LANGUAGES[row.language] || row.language} · {sdsSourceLabel(row)} · superseded {row.superseded_at ? formatWhen(row.superseded_at, timeZone) : ''}
                    </span>
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
        </CardContent>
      </Card>

      <Card data-chemical-containers>
        <CardHeader className='pb-2'>
          <CardTitle className='text-base'>Containers in use ({containers.length})</CardTitle>
        </CardHeader>
        <CardContent className='flex flex-col gap-3 text-sm'>
          {byLocation.size ? (
            [...byLocation.entries()].map(([locationId, rows]) => (
              <div key={locationId}>
                <p className='font-semibold'>
                  {locations.get(locationId) || 'Location'}
                  {chemical.status === 'restricted' && chemical.allowed_location_ids.length && !chemical.allowed_location_ids.includes(locationId) ? (
                    <span className='text-error ml-2 text-xs'>Not approved for this location</span>
                  ) : null}
                </p>
                <ul className='flex flex-col gap-1'>
                  {rows.map(container => (
                    <li key={container.id} className='flex flex-wrap items-baseline justify-between gap-2' data-container-row={container.area}>
                      <Link href={'/chemicals/inventory/' + container.id} className='text-primary hover:underline'>
                        {container.area}
                      </Link>
                      <span className='text-textSecondary text-xs'>
                        {container.container_count} × {totalQuantity(1, container.size, container.unit)} · {STORAGE_TYPES[container.storage_type] || container.storage_type}
                        {container.expires_on ? ` · expires ${formatDate(container.expires_on)}` : ''}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            ))
          ) : (
            <p className='text-textSecondary'>No containers in use{rights.manage || rights.inventory ? '' : ' at your locations'}.</p>
          )}
        </CardContent>
      </Card>

      <div className='grid gap-4 lg:grid-cols-2'>
        <Card data-chemical-tier2-fields>
          <CardHeader className='pb-2'>
            <CardTitle className='text-base'>Tier II reporting</CardTitle>
          </CardHeader>
          <CardContent className='flex flex-col gap-1 text-sm'>
            <p>
              Density: {density ? `${Math.round(density * 1000) / 1000} lb/gal` : 'not given (volumes are left out of Tier II amounts)'}
              {chemical.specific_gravity && !chemical.density_lb_per_gal ? ` (specific gravity ${chemical.specific_gravity})` : ''}
            </p>
            <p data-chemical-ehs={ehs ? 'yes' : 'no'}>
              {ehs
                ? `Extremely hazardous substance${ehsListed.length ? ` (${ehsListed.map(row => `${row.name}, CAS ${row.cas_number}`).join('; ')})` : ''}. Tier II threshold ${tier2Threshold(true, Number.isFinite(tpq) ? tpq : null).toLocaleString('en-US')} lb.`
                : 'Not an extremely hazardous substance. Tier II threshold 10,000 lb.'}
            </p>
          </CardContent>
        </Card>
        {chemical.required_course_ids.length ? (
          <Card data-chemical-training>
            <CardHeader className='pb-2'>
              <CardTitle className='text-base'>Required training</CardTitle>
            </CardHeader>
            <CardContent className='flex flex-col gap-2 text-sm'>
              <p data-required-training>{chemical.required_course_ids.map(id => courseTitle.get(id) || 'A removed course').join(', ')}</p>
              {keeper ? (
                visibleGaps.length ? (
                  <div className='flex flex-col gap-2' data-training-gaps>
                    {[...gapsByLocation.entries()].map(([locationName, rows]) => (
                      <div key={locationName}>
                        <p className='font-semibold'>{locationName}</p>
                        <ul className='flex list-disc flex-col gap-0.5 pl-5'>
                          {rows.map(gap => (
                            <li key={gap.personnel_id + gap.course_id} data-training-gap={gap.person_name}>
                              <Link href={'/personnel/' + gap.personnel_id} className='text-primary hover:underline'>
                                {gap.person_name}
                              </Link>{' '}
                              {gap.stage === 'expired' ? 'has an expired' : 'has no'} {gap.course_title}
                            </li>
                          ))}
                        </ul>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className='text-textSecondary' data-training-gaps='none'>
                    Everyone at the locations where it is in use has this training.
                  </p>
                )
              ) : null}
            </CardContent>
          </Card>
        ) : null}
      </div>

      {monitor ? (
        <Card data-chemical-exposures>
          <CardHeader className='flex flex-row flex-wrap items-center justify-between gap-2 pb-2'>
            <CardTitle className='text-base'>Exposure monitoring ({exposures.length})</CardTitle>
            <Button asChild size='sm' variant='outline'>
              <Link href={'/chemicals/exposures?chemical=' + chemical.id}>Record a sample</Link>
            </Button>
          </CardHeader>
          <CardContent className='overflow-x-auto text-sm'>
            {exposures.length ? (
              <table className='w-full border-collapse'>
                <tbody>
                  {exposures.map(row => {
                    const capa = row.capa_id ? capas.get(row.capa_id) : null

                    return (
                      <tr key={row.id} id={'exposure-' + row.id} className='border-b align-top last:border-0' data-exposure-row={row.id}>
                        <td className='py-1 pr-3'>{formatDate(row.sampled_on)}</td>
                        <td className='py-1 pr-3'>
                          {row.component_name || 'Product'} · {sampled.get(row.personnel_id || '') || 'Area sample'}
                        </td>
                        <td className='py-1 pr-3'>
                          {row.result} / {row.limit_value} {EXPOSURE_UNITS[row.unit] || row.unit} {LIMIT_TYPES[row.limit_type] || row.limit_type} ({percentOfLimit(row.result, row.limit_value)}%)
                        </td>
                        <td className='py-1 pr-3'>
                          <ExposureBadge result={row.result} limit={row.limit_value} />
                        </td>
                        <td className='py-1'>
                          {capa ? (
                            <Link href={'/corrective-actions/' + capa.id} className='text-primary text-xs hover:underline' data-exposure-capa>
                              {capa.action_number} ({capa.status.replace(/_/g, ' ')})
                            </Link>
                          ) : row.action_level && covers(monitor, row.location_id) ? (
                            <OpenExposureCapaButton
                              exposureId={row.id}
                              defaultTitle={`Reduce exposure to ${row.component_name || chemical.product_name}`}
                              people={people.map(person => ({ id: person.id, name: person.name }))}
                              today={today}
                            />
                          ) : null}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            ) : (
              <p className='text-textSecondary'>No samples recorded.</p>
            )}
          </CardContent>
        </Card>
      ) : null}

      <Card data-chemical-activity>
        <CardHeader className='pb-2'>
          <CardTitle className='text-base'>History</CardTitle>
        </CardHeader>
        <CardContent className='text-sm'>
          {activity.length ? (
            <ul className='flex flex-col gap-1'>
              {activity.map(row => (
                <li key={row.id} className='flex flex-wrap justify-between gap-2' data-activity={row.action}>
                  <span>{row.message}</span>
                  <span className='text-textSecondary text-xs'>
                    {users.get(row.actor_user_id || '') || ''} {formatWhen(row.created_at, timeZone)}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className='text-textSecondary'>No history yet.</p>
          )}
        </CardContent>
      </Card>
    </div>
  )
}

export default ChemicalPage
