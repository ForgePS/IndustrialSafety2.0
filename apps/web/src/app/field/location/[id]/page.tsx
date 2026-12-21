import type { ReactNode } from 'react'

import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { TbChevronRight } from 'react-icons/tb'

import FieldUseLocationButton from '@/components/field/FieldUseLocationButton'
import { fieldPage } from '@/lib/forgeField'
import { loadFieldLocation } from '@/lib/forgeFieldPlaces'
import { fieldEquipmentPath } from '@/lib/forgeFieldRules'
import { PERMIT_TYPE_INFO, isPermitType, type PermitType } from '@/lib/forgePermitRules'
import { isUuid } from '@/lib/forgeScanRules'

export const metadata: Metadata = { title: 'Location' }

const SHOW = 8

const day = (value: string | null | undefined) =>
  value ? new Date(value).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }) : ''

type Row = { id: string; href: string; title: string; detail?: string | null; badge?: string | null; urgent?: boolean }

/** One section of the page; left out when its module isn't available to the person (rows null). */
const Section = ({ title, rows, empty, more, testId }: { title: string; rows: Row[] | null; empty: string; more?: { href: string; label: string }; testId: string }) => {
  if (!rows) return null

  return (
    <section className='flex flex-col gap-2' data-testid={testId} data-count={rows.length}>
      <h2 className='text-textPrimary text-lg font-bold'>
        {title} <span className='text-textSecondary text-base font-semibold'>({rows.length})</span>
      </h2>
      {rows.length ? (
        <ul className='bg-backgroundPaper divide-divider border-divider divide-y overflow-hidden rounded-lg border'>
          {rows.slice(0, SHOW).map(row => (
            <li key={row.id}>
              <Link href={row.href} className='hover:bg-actionHover flex min-h-14 items-center gap-3 px-4 py-3'>
                <div className='min-w-0 flex-1'>
                  <p className='text-textPrimary truncate font-semibold'>{row.title}</p>
                  {row.detail ? <p className='text-textSecondary truncate text-sm'>{row.detail}</p> : null}
                </div>
                {row.badge ? (
                  <span className={'shrink-0 rounded px-2 py-0.5 text-xs font-bold ' + (row.urgent ? 'bg-red-600 text-white' : 'bg-slate-200 text-slate-800')}>{row.badge}</span>
                ) : null}
                <TbChevronRight className='text-textSecondary shrink-0 text-xl' aria-hidden />
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <p className='text-textSecondary text-sm'>{empty}</p>
      )}
      {rows.length > SHOW && more ? (
        <Link href={more.href} className='text-primary min-h-11 py-2 text-sm font-semibold'>
          {more.label}
        </Link>
      ) : null}
    </section>
  )
}

const Stat = ({ label, value, urgent, href }: { label: string; value: number; urgent?: boolean; href: string }): ReactNode => (
  <Link href={href} className={'flex flex-col rounded-lg border p-3 ' + (urgent && value ? 'border-red-600 bg-red-50 text-red-800' : 'bg-backgroundPaper border-divider')}>
    <span className='text-2xl font-extrabold'>{value}</span>
    <span className='text-sm font-semibold'>{label}</span>
  </Link>
)

/**
 * Field slice F2: a location's overview, reached from a location QR or the location picker. What is open there now:
 * active permits and lockouts, open inspections and corrective actions, equipment out of service, and what was
 * reported in the last week. Each list is the person's own view of that module.
 */
const FieldLocationPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const session = await fieldPage()
  const { id } = await params

  if (!isUuid(id)) notFound()

  const data = await loadFieldLocation(session, id)

  if (!data) notFound()

  const permits: Row[] | null =
    data.permits?.map(permit => {
      const info = isPermitType(permit.permit_type) ? PERMIT_TYPE_INFO[permit.permit_type as PermitType] : null

      return {
      id: permit.id,
      href: info ? `/permits/${info.slug}/${permit.id}` : '/permits',
      title: permit.title || permit.permit_number,
      detail: [permit.permit_number, info?.short, permit.work_area, `until ${day(permit.valid_until)}`].filter(Boolean).join(' · '),
      badge: permit.status === 'suspended' ? 'Suspended' : new Date(permit.valid_until) <= new Date() ? 'Expired' : null,
      urgent: permit.status === 'suspended' || new Date(permit.valid_until) <= new Date()
      }
    }) || null

  const lockouts: Row[] | null =
    data.lockouts?.map((lockout: any) => ({
      id: lockout.id,
      href: `/loto/lockouts/${lockout.id}`,
      title: lockout.forge_assets?.name || 'Lockout',
      detail: [lockout.forge_assets?.asset_number, lockout.forge_loto_procedures?.procedure_number, `${(lockout.forge_loto_application_locks || []).filter((lock: any) => !lock.removed_at).length} locks on`].filter(Boolean).join(' · '),
      badge: lockout.status === 'verified' ? 'Verified' : 'Locked out',
      urgent: true
    })) || null

  const outOfService: Row[] | null =
    data.equipment?.outOfService.map((asset: any) => ({
      id: asset.id,
      href: fieldEquipmentPath(asset.id),
      title: asset.name,
      detail: [asset.asset_number, asset.asset_type].filter(Boolean).join(' · '),
      badge: 'Out of service',
      urgent: true
    })) || null

  const inspections: Row[] | null =
    data.inspections?.map((inspection: any) => ({
      id: inspection.id,
      href: `/inspections/${inspection.id}`,
      title: inspection.template_name_snapshot || inspection.forge_inspection_templates?.name || 'Inspection',
      detail: [inspection.inspection_number, day(inspection.inspection_date)].filter(Boolean).join(' · '),
      badge: inspection.status === 'returned' ? 'Returned' : inspection.status === 'in_progress' ? 'In progress' : null
    })) || null

  const today = session.todayIso

  const actions: Row[] | null =
    data.actions?.map((action: any) => {
      const overdue = Boolean(action.due_at) && String(action.due_at).slice(0, 10) < today

      return {
        id: action.id,
        href: `/corrective-actions/${action.id}`,
        title: action.title,
        detail: [action.action_number, action.due_at ? `due ${day(action.due_at)}` : null].filter(Boolean).join(' · '),
        badge: overdue ? 'Overdue' : null,
        urgent: overdue
      }
    }) || null

  const reported: Row[] | null =
    data.incidents || data.observations
      ? [
          ...(data.incidents || []).map((incident: any) => ({
            id: incident.id,
            href: `/incidents/${incident.id}`,
            title: incident.summary || incident.incident_number,
            detail: ['Incident', incident.incident_number, day(incident.occurred_at)].filter(Boolean).join(' · '),
            at: String(incident.occurred_at || incident.created_at)
          })),
          ...(data.observations || []).map((observation: any) => ({
            id: observation.id,
            href: `/observations/${observation.id}`,
            title: observation.title || observation.observation_number,
            detail: ['Observation', observation.observation_number, day(observation.occurred_at)].filter(Boolean).join(' · '),
            at: String(observation.occurred_at || observation.created_at)
          }))
        ].sort((a, b) => b.at.localeCompare(a.at))
      : null

  return (
    <div className='flex flex-col gap-6' data-field-location={data.location.id}>
      <header className='flex flex-col gap-3'>
        <div>
          <p className='text-textSecondary text-xs font-semibold uppercase tracking-wide'>Location</p>
          <h1 className='text-textPrimary text-2xl font-extrabold'>{data.location.name}</h1>
        </div>
        {session.locations.length > 1 && session.locationId !== data.location.id ? <FieldUseLocationButton locationId={data.location.id} /> : null}
      </header>

      <div className='grid grid-cols-2 gap-3 sm:grid-cols-4'>
        {lockouts ? <Stat label='Lockouts' value={lockouts.length} urgent href='#field-location-lockouts' /> : null}
        {permits ? <Stat label='Active permits' value={permits.length} href='#field-location-permits' /> : null}
        {outOfService ? <Stat label='Out of service' value={outOfService.length} urgent href='#field-location-equipment' /> : null}
        {actions ? <Stat label='Open actions' value={actions.length} href='#field-location-actions' /> : null}
      </div>

      <div id='field-location-lockouts'>
        <Section title='Locked out now' rows={lockouts} empty='Nothing is locked out here.' more={{ href: '/loto/lockouts', label: 'All lockouts' }} testId='field-location-lockouts' />
      </div>
      <div id='field-location-permits'>
        <Section title='Active permits' rows={permits} empty='No active permits here.' more={{ href: '/permits', label: 'All permits' }} testId='field-location-permits' />
      </div>
      <div id='field-location-equipment'>
        <Section
          title='Equipment out of service'
          rows={outOfService}
          empty={data.equipment ? `All ${data.equipment.total} pieces of equipment here are in service.` : ''}
          more={{ href: '/field/equipment?status=out_of_service', label: 'All out of service' }}
          testId='field-location-equipment'
        />
        {data.equipment ? (
          <Link href='/field/equipment' className='text-primary mt-1 inline-block min-h-11 py-2 text-sm font-semibold'>
            All equipment
          </Link>
        ) : null}
      </div>
      <Section title='Open inspections' rows={inspections} empty='No open inspections here.' more={{ href: '/inspections', label: 'All inspections' }} testId='field-location-inspections' />
      <div id='field-location-actions'>
        <Section title='Open corrective actions' rows={actions} empty='No open corrective actions here.' more={{ href: '/corrective-actions', label: 'All corrective actions' }} testId='field-location-actions' />
      </div>
      <Section title={`Reported in the last ${data.recentDays} days`} rows={reported} empty='Nothing reported here this week.' testId='field-location-reported' />

      <Link href='/field/report' className='bg-primary flex min-h-12 items-center justify-center rounded-lg px-4 font-bold text-white'>
        Report something
      </Link>
    </div>
  )
}

export default FieldLocationPage
