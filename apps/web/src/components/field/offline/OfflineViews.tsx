'use client'

import { useMemo, useState, type ReactNode } from 'react'

import { TbAlertTriangle, TbPhoneCall } from 'react-icons/tb'

import { Pictograms, SignalWordBadge } from '@/components/chemicals/ChemicalBadges'
import FieldFormFiller from '@/components/field/FieldFormFiller'
import FieldInspectionRunner from '@/components/field/FieldInspectionRunner'
import FieldReportRunner from '@/components/field/FieldReportRunner'
import { FieldAction, FieldEmpty, FieldListLink, FieldScreenHeader, FieldSection } from '@/components/field/ops/FieldBits'
import { newId, type Refreshed } from '@/lib/fieldOffline/client'
import { OFFLINE_DOMAINS, ONLINE_ONLY, type ActivePerson, type OfflineDomain } from '@/lib/fieldOffline/rules'
import type { OfflineDomainData } from '@/lib/fieldOffline/types'
import { defaultFormLocation, fieldFormPath, groupFormsByCategory } from '@/lib/forgeFieldFormsRules'
import { fieldPlace, groupProcedures, numbersForPlace, sdsAllowedHere, sdsMatches, telHref } from '@/lib/forgeFieldOpsRules'
import { fieldInspectionPath, fieldReportKind } from '@/lib/forgeFieldRules'
import { planKindLabel } from '@/lib/forgeEmergencyRules'

/**
 * Field slice F7a: the Field screens as they open without a connection, from what this phone saved. The form, the
 * inspection and the report are the same components as online; the rest are plain readings of the saved copies.
 */

export type Saved = { [D in OfflineDomain]?: { savedAt: number; data: NonNullable<OfflineDomainData[D]> } }
export type ViewProps = { person: ActivePerson; saved: Saved; refreshed: Refreshed | null }

export const today = () => {
  const now = new Date()

  return new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 10)
}

const when = (time: number) => new Date(time).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })

/** Every saved copy says how old it is. */
export const SavedAt = ({ at, omitted = 0 }: { at: number; omitted?: number }) => (
  <p className='text-textSecondary text-sm' data-testid='field-saved-at'>
    Saved copy from {when(at)}.{omitted ? ` ${omitted} more are not on this phone and need a connection.` : ''}
  </p>
)

export const NotSaved = ({ title, domain, children }: { title: string; domain: OfflineDomain; children?: ReactNode }) => (
  <div className='flex flex-col gap-4' data-testid='field-not-saved'>
    <FieldScreenHeader title={title} back={{ href: '/field', label: 'Home' }} />
    <FieldEmpty>
      {children || `This is not saved on this phone, or the saved copy is too old to use (${OFFLINE_DOMAINS[domain].maxAgeMs > 86_400_000 ? '7 days' : '24 hours'}). Connect to open it.`}
    </FieldEmpty>
  </div>
)

const Lines = ({ lines }: { lines: string[] }) => (
  <ul className='bg-backgroundPaper border-divider text-textPrimary flex list-disc flex-col gap-1 rounded-lg border p-4 ps-8 text-base'>
    {lines.map((line, index) => (
      <li key={index}>{line}</li>
    ))}
  </ul>
)

export const List = ({ children }: { children: ReactNode }) => <ul className='flex flex-col gap-2'>{children}</ul>

export const OfflineHome = ({ person, saved }: ViewProps) => {
  const first = person.personName.trim().split(/\s+/)[0]

  return (
    <div className='flex flex-col gap-6' data-testid='field-offline-home'>
      <FieldScreenHeader title={first && !first.includes('@') ? `Hi, ${first}` : 'Hi'} description='You are working without a connection. This is what you can do on this phone.' />
      <div className='grid grid-cols-2 gap-3 sm:grid-cols-3'>
        {saved.forms ? <FieldAction href='/field/forms' label='Forms' description='Fill out; sent later' primary data-offline-action='forms' /> : null}
        {saved.inspections ? <FieldAction href='/field/inspections' label='Inspections' description='Continue yours' data-offline-action='inspections' /> : null}
        {saved.reports ? <FieldAction href='/field/report' label='Report' description='Hazard or observation' data-offline-action='report' /> : null}
        {saved.fleet ? <FieldAction href='/field/fleet' label='Fleet / DVIR' description='Inspect; sent later' data-offline-action='fleet' /> : null}
        {saved.forklifts ? <FieldAction href='/field/forklifts' label='Forklifts' description='Check; sent later' data-offline-action='forklifts' /> : null}
        <FieldAction href='/field/report/equipment' label='Equipment problem' description='Report; sent later' data-offline-action='problem' />
        {saved.supplies ? <FieldAction href='/field/supplies/request' label='Request supplies' description='Sent later' data-offline-action='supplies' /> : null}
        <FieldAction href='/field/emergency' label='Emergency' description='Numbers and procedures' data-offline-action='emergency' />
        {saved.sds ? <FieldAction href='/field/sds' label='SDS / chemicals' data-offline-action='sds' /> : null}
        {saved.loto ? <FieldAction href='/field/loto' label='LOTO procedures' description='To read' data-offline-action='loto' /> : null}
        <FieldAction href='/field/unsent' label='Unsent work' data-offline-action='unsent' />
      </div>
      <FieldSection title='Needs a connection'>
        <p className='text-textSecondary text-sm'>
          Lockouts, permits, gas tests, incident reports, and taking equipment out of service or returning it. They are checked live, so they can’t be sent later. If something is unsafe, stop using it, tag it out by hand and tell your supervisor.
        </p>
      </FieldSection>
    </div>
  )
}

export const OfflineForms = ({ saved }: ViewProps) => {
  const forms = saved.forms

  if (!forms) return <NotSaved title='Forms' domain='forms' />

  return (
    <div className='flex flex-col gap-6'>
      <FieldScreenHeader title='Forms' back={{ href: '/field', label: 'Home' }}>
        <SavedAt at={forms.savedAt} omitted={forms.data.omitted} />
      </FieldScreenHeader>
      {forms.data.assigned.length ? (
        <FieldSection title='Assigned to me'>
          <List>
            {forms.data.assigned.map(item => (
              <li key={item.assignmentId}>
                <FieldListLink
                  href={fieldFormPath(item.templateId, item.assignmentId)}
                  title={item.title}
                  detail={[item.dueDate ? `Due ${item.dueDate}` : null, item.draftStarted ? 'You have a saved draft of this; it needs a connection' : null].filter(Boolean).join(' · ')}
                />
              </li>
            ))}
          </List>
        </FieldSection>
      ) : null}
      {groupFormsByCategory(forms.data.forms).map(group => (
        <FieldSection key={group.category} title={group.category}>
          <List>
            {group.forms.map(form => (
              <li key={form.id}>
                <FieldListLink href={fieldFormPath(form.id)} title={form.title} detail={form.description} data-offline-form={form.title} />
              </li>
            ))}
          </List>
        </FieldSection>
      ))}
      {forms.data.forms.length ? null : <FieldEmpty>No forms to fill out.</FieldEmpty>}
    </div>
  )
}

export const OfflineForm = ({ person, saved, refreshed, id }: ViewProps & { id: string }) => {
  const form = saved.forms?.data.forms.find(entry => entry.id === id)
  const [submissionId] = useState(newId)

  if (!saved.forms || !form) return <NotSaved title='Form' domain='forms' />

  const { locations, divisions, signerName, assigned } = saved.forms.data
  const assignmentId = new URLSearchParams(window.location.search).get('assignment')

  return (
    <div className='flex flex-col gap-4'>
      <div>
        <FieldScreenHeader title={form.title} back={{ href: '/field/forms', label: 'Forms' }} description={`Version ${form.version}`}>
          <SavedAt at={saved.forms.savedAt} />
        </FieldScreenHeader>
      </div>
      <FieldFormFiller
        organizationId={person.organizationId}
        userId={person.userId}
        templateId={form.id}
        templateVersionId={form.versionId}
        title={form.title}
        submissionId={submissionId}
        isNew
        schema={form.schema}
        initialAnswers={{}}
        rowVersion={null}
        serverUpdatedAt={null}
        locations={locations}
        divisions={divisions}
        initialLocationId={defaultFormLocation(refreshed?.locationId || null, locations)}
        initialDivisionId={null}
        defaultSignerName={signerName}
        assignmentId={assigned.some(item => item.assignmentId === assignmentId) ? assignmentId : null}
      />
    </div>
  )
}

export const OfflineInspections = ({ saved }: ViewProps) => {
  const inspections = saved.inspections

  if (!inspections) return <NotSaved title='Inspections' domain='inspections' />

  return (
    <div className='flex flex-col gap-4'>
      <FieldScreenHeader title='Inspections' back={{ href: '/field', label: 'Home' }}>
        <SavedAt at={inspections.savedAt} omitted={inspections.data.omitted} />
      </FieldScreenHeader>
      {inspections.data.inspections.length ? (
        <List>
          {inspections.data.inspections.map(item => (
            <li key={item.id}>
              <FieldListLink href={fieldInspectionPath(item.id)} title={item.title} detail={[item.number, item.locationName, item.date].filter(Boolean).join(' · ')} data-offline-inspection={item.number} />
            </li>
          ))}
        </List>
      ) : (
        <FieldEmpty>No open inspections are saved on this phone.</FieldEmpty>
      )}
      <p className='text-textSecondary text-sm'>Starting a new inspection needs a connection.</p>
    </div>
  )
}

export const OfflineInspection = ({ person, saved, id }: ViewProps & { id: string }) => {
  const inspection = saved.inspections?.data.inspections.find(entry => entry.id === id)

  if (!saved.inspections || !inspection) return <NotSaved title='Inspection' domain='inspections' />

  return (
    <div className='flex flex-col gap-5' data-field-inspection={inspection.number}>
      <FieldScreenHeader title={inspection.title} back={{ href: '/field/inspections', label: 'Inspections' }} description={[inspection.number, inspection.locationName, inspection.date].filter(Boolean).join(' · ')}>
        <SavedAt at={saved.inspections.savedAt} />
        {inspection.returnReason ? (
          <p className='mt-2 rounded-lg bg-amber-50 p-3 text-sm text-amber-900'>
            <span className='font-bold'>Returned for changes:</span> {inspection.returnReason}
          </p>
        ) : null}
      </FieldScreenHeader>
      <FieldInspectionRunner
        organizationId={person.organizationId}
        userId={person.userId}
        title={`${inspection.title} ${inspection.number}`}
        inspectionId={inspection.id}
        items={inspection.items}
        photos={inspection.photos}
        canUploadPhotos={inspection.canUploadPhotos}
        canComplete={inspection.canComplete}
        needsSignature={inspection.needsSignature}
        onDone={() => window.location.reload()}
      />
    </div>
  )
}

export const OfflineReports = ({ saved }: ViewProps) => (
  <div className='flex flex-col gap-4'>
    <FieldScreenHeader title='Report' back={{ href: '/field', label: 'Home' }} description='These are kept on this phone and sent when you’re back online.' />
    <List>
      {(saved.reports ? ['hazard', 'observation'] : []).map(slug => (
        <li key={slug}>
          <FieldListLink href={`/field/report/${slug}`} title={fieldReportKind(slug)!.label} detail={fieldReportKind(slug)!.intro} />
        </li>
      ))}
      <li>
        <FieldListLink href='/field/report/equipment' title='Equipment problem' detail='Something is broken or unsafe. Scan its QR code or pick it from the list.' data-offline-report='equipment' />
      </li>
    </List>
    <FieldEmpty>{ONLINE_ONLY.incident}</FieldEmpty>
  </div>
)

export const OfflineReport = ({ person, saved, refreshed, slug }: ViewProps & { slug: string }) => {
  const kind = useMemo(() => fieldReportKind(slug), [slug])
  const reports = saved.reports

  if (!kind || !reports) return <NotSaved title={kind?.label || 'Report'} domain='reports' />

  return (
    <div className='flex flex-col gap-4' data-field-report={kind.slug}>
      <FieldScreenHeader title={kind.label} back={{ href: '/field/report', label: 'Report' }} description={kind.intro} />
      <FieldReportRunner
        kind={kind}
        organizationId={person.organizationId}
        userId={person.userId}
        fields={reports.data.form.fields}
        locations={reports.data.locations}
        divisions={reports.data.divisions}
        personnel={reports.data.personnel}
        locationId={fieldPlace(refreshed?.locationId || null, refreshed?.locations || [])}
      />
    </div>
  )
}

export const OfflineEmergency = ({ saved, refreshed }: ViewProps) => {
  const emergency = saved.emergency
  const place = fieldPlace(refreshed?.locationId || null, refreshed?.locations || [])
  const { main, others } = numbersForPlace(emergency?.data.numbers || [], place)

  return (
    <div className='flex flex-col gap-6' data-testid='field-offline-emergency'>
      <FieldScreenHeader title='Emergency' back={{ href: '/field', label: 'Home' }} description='In a life-threatening emergency, call 911 first.'>
        {emergency ? <SavedAt at={emergency.savedAt} omitted={emergency.data.omitted} /> : null}
      </FieldScreenHeader>
      {main ? (
        <a href={telHref(main.phone)} className='flex min-h-20 items-center gap-4 rounded-lg bg-red-600 p-4 text-white' data-testid='field-plant-number'>
          <TbPhoneCall className='shrink-0 text-4xl' aria-hidden />
          <span className='min-w-0 flex-1'>
            <span className='block text-xs font-semibold uppercase tracking-wide opacity-90'>{main.label}</span>
            <span className='block text-2xl font-extrabold'>{main.phone}</span>
          </span>
          <span className='text-sm font-bold'>Call</span>
        </a>
      ) : (
        <FieldEmpty>{emergency ? 'No plant emergency number has been set up.' : 'Your plant’s emergency numbers are not saved on this phone, or the copy is too old.'}</FieldEmpty>
      )}
      {others.length ? (
        <List>
          {others.map(row => (
            <li key={row.id}>
              <a href={telHref(row.phone)} className='bg-backgroundPaper border-divider flex min-h-14 items-center gap-3 rounded-lg border px-4 py-2'>
                <TbPhoneCall className='text-primary shrink-0 text-2xl' aria-hidden />
                <span className='text-textPrimary min-w-0 flex-1 font-semibold'>{row.label}</span>
                <span className='text-textPrimary font-bold'>{row.phone}</span>
              </a>
            </li>
          ))}
        </List>
      ) : null}
      <FieldEmpty>Alerts can’t reach this phone without a connection. Follow the alarms and announcements at your site.</FieldEmpty>
      {groupProcedures(emergency?.data.procedures || [], place, today()).map(group => (
        <FieldSection key={group.key} title={group.label}>
          <List>
            {group.items.map(item => (
              <li key={item.id}>
                <FieldListLink href={`/field/emergency/${item.id}`} title={item.title} detail={[item.locations?.name || 'Company-wide', item.summary].filter(Boolean).join(' · ')} />
              </li>
            ))}
          </List>
        </FieldSection>
      ))}
    </div>
  )
}

export const OfflineProcedure = ({ saved, id }: ViewProps & { id: string }) => {
  const procedure = saved.emergency?.data.procedures.find(entry => entry.id === id)

  if (!saved.emergency || !procedure) return <NotSaved title='Emergency procedure' domain='emergency' />

  return (
    <div className='flex flex-col gap-5'>
      <FieldScreenHeader title={procedure.title} back={{ href: '/field/emergency', label: 'Emergency' }} description={[planKindLabel(procedure.kind), procedure.locations?.name || 'Company-wide'].join(' · ')}>
        <SavedAt at={saved.emergency.savedAt} />
      </FieldScreenHeader>
      {procedure.summary ? <p className='text-textPrimary whitespace-pre-wrap font-semibold'>{procedure.summary}</p> : null}
      {procedure.body ? <p className='bg-backgroundPaper border-divider text-textPrimary whitespace-pre-wrap rounded-lg border p-4'>{procedure.body}</p> : null}
      {procedure.members.length ? (
        <FieldSection title='Team'>
          <List>
            {procedure.members.map(member => (
              <li key={member.personnelId} className='bg-backgroundPaper border-divider flex min-h-14 items-center gap-3 rounded-lg border px-4 py-2'>
                <span className='min-w-0 flex-1'>
                  <span className='text-textPrimary block font-semibold'>{member.name}</span>
                  <span className='text-textSecondary block text-sm'>{[member.role, member.jobTitle].filter(Boolean).join(' · ')}</span>
                </span>
                {member.phone ? (
                  <a href={telHref(member.phone)} className='text-primary flex min-h-11 items-center gap-1 font-bold'>
                    <TbPhoneCall aria-hidden /> {member.phone}
                  </a>
                ) : null}
              </li>
            ))}
          </List>
        </FieldSection>
      ) : null}
    </div>
  )
}

const SHOWN = 60

export const OfflineSds = ({ saved, refreshed }: ViewProps) => {
  const [query, setQuery] = useState('')

  if (!saved.sds) return <NotSaved title='SDS' domain='sds' />

  const matches = saved.sds.data.chemicals.filter(chemical => !query.trim() || sdsMatches(chemical, query))

  return (
    <div className='flex flex-col gap-4'>
      <FieldScreenHeader title='SDS' back={{ href: '/field', label: 'Home' }}>
        <SavedAt at={saved.sds.savedAt} omitted={saved.sds.data.omitted} />
      </FieldScreenHeader>
      <input
        type='search'
        value={query}
        onChange={event => setQuery(event.target.value)}
        placeholder='Search chemicals'
        aria-label='Search chemicals'
        autoComplete='off'
        className='bg-background border-divider min-h-12 rounded-md border px-3 text-base'
      />
      {matches.length ? (
        <List>
          {matches.slice(0, SHOWN).map(chemical => {
            const allowed = sdsAllowedHere(chemical, refreshed?.locationId || null)

            return (
              <li key={chemical.id}>
                <FieldListLink
                  href={`/field/sds/${chemical.id}`}
                  tone={allowed === false ? 'warning' : 'default'}
                  title={chemical.product_name}
                  detail={[chemical.manufacturer, chemical.chemical_number, allowed === false ? 'Not allowed at this location' : null].filter(Boolean).join(' · ')}
                  badge={<SignalWordBadge word={chemical.signal_word} />}
                />
              </li>
            )
          })}
        </List>
      ) : (
        <FieldEmpty>No saved chemicals match.</FieldEmpty>
      )}
      {matches.length > SHOWN ? <p className='text-textSecondary text-sm'>Showing the first {SHOWN} of {matches.length}. Search to narrow it down.</p> : null}
    </div>
  )
}

export const OfflineChemical = ({ saved, refreshed, id }: ViewProps & { id: string }) => {
  const chemical = saved.sds?.data.chemicals.find(entry => entry.id === id)

  if (!saved.sds || !chemical) return <NotSaved title='Safety data sheet' domain='sds' />

  const allowed = sdsAllowedHere(chemical, refreshed?.locationId || null)

  return (
    <div className='flex flex-col gap-6'>
      <FieldScreenHeader title={chemical.product_name} back={{ href: '/field/sds', label: 'SDS' }} description={[chemical.manufacturer, chemical.chemical_number].filter(Boolean).join(' · ')}>
        <SavedAt at={saved.sds.savedAt} />
      </FieldScreenHeader>
      {allowed === false || (chemical.status === 'restricted' && chemical.conditions) ? (
        <p className='rounded-lg border-2 border-amber-500 bg-amber-50 p-3 text-sm font-semibold text-amber-950'>
          {allowed === false ? 'Restricted: not approved for use at this location.' : 'Restricted use:'} {chemical.conditions}
        </p>
      ) : null}
      {chemical.emergencyPhone ? (
        <a href={telHref(chemical.emergencyPhone)} className='flex min-h-14 items-center gap-3 rounded-lg bg-red-600 px-4 text-white'>
          <TbPhoneCall className='text-2xl' aria-hidden />
          <span className='flex-1 font-semibold'>Chemical emergency</span>
          <span className='font-extrabold'>{chemical.emergencyPhone}</span>
        </a>
      ) : null}
      <FieldEmpty>The full safety data sheet needs a connection. Your site’s printed copy has it too.</FieldEmpty>
      <FieldSection title='Hazards'>
        <div className='flex flex-wrap items-center gap-3'>
          <SignalWordBadge word={chemical.signal_word} />
          <Pictograms pictograms={chemical.pictograms} size={48} showLabel />
        </div>
        {chemical.hazards.length ? <Lines lines={chemical.hazards} /> : <FieldEmpty>No hazard statements recorded.</FieldEmpty>}
      </FieldSection>
      <FieldSection title='PPE'>{chemical.ppe.length ? <Lines lines={chemical.ppe} /> : <FieldEmpty>No PPE recorded.</FieldEmpty>}</FieldSection>
      <FieldSection title='First aid'>{chemical.firstAid.length ? <Lines lines={chemical.firstAid} /> : <FieldEmpty>No first aid recorded.</FieldEmpty>}</FieldSection>
      {chemical.precautions.length ? (
        <FieldSection title='Precautions'>
          <Lines lines={chemical.precautions} />
        </FieldSection>
      ) : null}
    </div>
  )
}

export const OfflineLoto = ({ saved }: ViewProps) =>
  saved.loto ? (
    <div className='flex flex-col gap-4'>
      <FieldScreenHeader title='LOTO procedures' back={{ href: '/field', label: 'Home' }}>
        <SavedAt at={saved.loto.savedAt} omitted={saved.loto.data.omitted} />
      </FieldScreenHeader>
      <p className='rounded-lg border-2 border-amber-500 bg-amber-50 p-3 text-sm font-semibold text-amber-950'>{ONLINE_ONLY.loto}</p>
      {saved.loto.data.procedures.length ? (
        <List>
          {saved.loto.data.procedures.map(procedure => (
            <li key={procedure.id}>
              <FieldListLink
                href={`/field/loto/${procedure.id}`}
                title={procedure.assetName || procedure.title}
                detail={[procedure.assetNumber, procedure.procedureNumber, `Rev ${procedure.revision}`, procedure.locationName].filter(Boolean).join(' · ')}
              />
            </li>
          ))}
        </List>
      ) : (
        <FieldEmpty>No approved procedures are saved on this phone.</FieldEmpty>
      )}
    </div>
  ) : (
    <NotSaved title='LOTO procedures' domain='loto' />
  )

const Detail = ({ label, value }: { label: string; value: string | null }) =>
  value ? (
    <p>
      <strong>{label}:</strong> {value}
    </p>
  ) : null

export const OfflineLotoProcedure = ({ saved, id }: ViewProps & { id: string }) => {
  const procedure = saved.loto?.data.procedures.find(entry => entry.id === id)

  if (!saved.loto || !procedure) return <NotSaved title='LOTO procedure' domain='loto' />

  return (
    <div className='flex flex-col gap-6' data-testid='field-offline-loto'>
      <FieldScreenHeader
        title={procedure.assetName || procedure.title}
        back={{ href: '/field/loto', label: 'LOTO' }}
        description={[procedure.assetNumber, procedure.procedureNumber, `Rev ${procedure.revision}`, procedure.locationName].filter(Boolean).join(' · ')}
      >
        <SavedAt at={saved.loto.savedAt} />
      </FieldScreenHeader>
      <p className='flex items-start gap-3 rounded-lg border-2 border-amber-500 bg-amber-50 p-3 text-sm font-semibold text-amber-950'>
        <TbAlertTriangle className='mt-0.5 shrink-0 text-xl' aria-hidden />
        <span>
          It may have changed since this copy, and its photos need a connection. {ONLINE_ONLY.loto}
        </span>
      </p>
      {procedure.requiredPpe || procedure.precautions.length || procedure.specialPrecautions ? (
        <FieldSection title='Before you start'>
          <Lines lines={[procedure.requiredPpe ? `PPE: ${procedure.requiredPpe}` : '', procedure.specialPrecautions || '', ...procedure.precautions].filter(Boolean)} />
        </FieldSection>
      ) : null}
      <FieldSection title={`Energy sources (${procedure.energySources.length})`}>
        <ol className='flex flex-col gap-3'>
          {procedure.energySources.map(source => (
            <li key={source.id} className='bg-backgroundPaper border-divider rounded-lg border p-3 text-sm'>
              <p className='text-textPrimary font-bold'>{[source.code, source.name, source.magnitude].filter(Boolean).join(' · ')}</p>
              <Detail label='Isolate at' value={source.isolateAt} />
              <Detail label='Device' value={source.device} />
              <Detail label='Lock with' value={source.lockWith} />
              <Detail label='Stored energy' value={source.stored} />
              <Detail label='Verify' value={source.verify} />
            </li>
          ))}
        </ol>
      </FieldSection>
      <FieldSection title='Steps'>
        <ol className='flex flex-col gap-3'>
          {procedure.steps.map((step, index) => (
            <li key={step.id} className='bg-backgroundPaper border-divider flex gap-3 rounded-lg border p-3'>
              <span className='bg-primary flex size-9 shrink-0 items-center justify-center rounded-full font-bold text-white'>{index + 1}</span>
              <div className='min-w-0 flex-1 text-sm'>
                <p className='text-textPrimary font-bold'>{step.title}</p>
                {step.instructions ? <p className='whitespace-pre-wrap'>{step.instructions}</p> : null}
                {step.warning ? <p className='mt-1 rounded bg-red-50 p-2 font-semibold text-red-800'>{step.warning}</p> : null}
                <Detail label='Check' value={step.check} />
              </div>
            </li>
          ))}
        </ol>
      </FieldSection>
      {[
        { title: 'Shutdown sequence', lines: procedure.shutdown },
        { title: 'Restore sequence', lines: procedure.restore },
        { title: 'Before return to service', lines: procedure.restorationChecks }
      ].map(part =>
        part.lines.length ? (
          <FieldSection key={part.title} title={part.title}>
            <Lines lines={part.lines} />
          </FieldSection>
        ) : null
      )}
    </div>
  )
}
