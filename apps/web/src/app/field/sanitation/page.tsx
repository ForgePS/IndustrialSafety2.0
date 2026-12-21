import type { Metadata } from 'next'
import Link from 'next/link'

import { FieldAction, FieldEmpty, FieldListLink, FieldNotAllowed, FieldScreenHeader, FieldSection } from '@/components/field/ops/FieldBits'
import { fieldPage } from '@/lib/forgeField'
import { atFieldLocation, dueByToday } from '@/lib/forgeFieldOpsRules'
import { listInspections, locationNames, sanitationRights, viewGrant } from '@/lib/forgeSanitation'
import { listTasks } from '@/lib/forgeSanitationCleaning'
import { listPestDevices, listSpills, SPILL_FILTERS } from '@/lib/forgeSanitationField'
import { DEVICE_TYPES, deviceDue, SPILL_STATUS_LABELS, TASK_STATUS_LABELS } from '@/lib/forgeSanitationRules'

export const metadata: Metadata = { title: 'Sanitation' }

const one = (value: unknown) => (typeof value === 'string' ? value : '')

/**
 * Field slice F6: Sanitation for the chosen location. Cleaning due today or overdue (sanitation.clean), pest devices
 * due a check and sanitation inspections in progress (sanitation.inspect), open spills, and reporting a spill or a
 * concern (anyone with a sanitation permission). Slice 30's own reads and rights; area and pest-device QR codes open
 * their scan pages inside the Field app (F2).
 */
const FieldSanitation = async ({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) => {
  const session = await fieldPage()

  if (!session.view.moduleRoutes.has('/sanitation') || !session.view.permissions.has('sanitation.view')) {
    return <FieldNotAllowed title='Sanitation'>You don&apos;t have access to sanitation.</FieldNotAllowed>
  }

  const { organizationId } = session
  const rights = await sanitationRights(organizationId, session.userId, session.access)
  const reportGrant = viewGrant({ ...rights, view: null })
  const done = one((await searchParams).done)
  const now = new Date()

  const [tasks, devices, inspections, spills, names] = await Promise.all([
    listTasks({ organizationId, grant: rights.clean, filter: 'to_do', limit: 300 }),
    listPestDevices(organizationId, rights.inspect),
    listInspections({ organizationId, grant: rights.inspect, status: 'in_progress', limit: 50 }),
    listSpills(organizationId, viewGrant(rights), SPILL_FILTERS.open.statuses, 50),
    locationNames(organizationId)
  ])

  const here = <T extends { location_id?: string | null }>(rows: T[]) => rows.filter(row => atFieldLocation(row, session.locationId))
  const cleaning = here(tasks).filter(task => dueByToday(task.due_at, session.todayIso))
  const pestsDue = here(devices).filter(device => deviceDue(device, now))
  const openInspections = here(inspections)
  const openSpills = here(spills)
  const where = (locationId: string | null | undefined) => (session.locationId ? null : locationId ? names.get(locationId) : null)

  return (
    <div className='flex flex-col gap-6'>
      <FieldScreenHeader title='Sanitation' />

      {done === 'spill' || done === 'concern' || done === 'pest' ? (
        <p role='status' className='rounded-lg border-2 border-green-600 bg-green-50 p-3 text-sm font-semibold dark:bg-green-950/30' data-testid='field-sanitation-done'>
          {done === 'spill' ? 'Spill reported. Managers at the location have been told.' : done === 'concern' ? 'Concern reported. The sanitation team will follow it up.' : 'Pest check recorded.'}
        </p>
      ) : null}

      {reportGrant ? (
        <div className='grid grid-cols-2 gap-3'>
          <FieldAction href='/field/sanitation/spill' label='Report a spill' primary data-field-sanitation-action='spill' />
          <FieldAction href='/field/sanitation/concern' label='Report a concern' description='Pests, dust, condensation, a dirty area' data-field-sanitation-action='concern' />
        </div>
      ) : null}

      {rights.clean ? (
        <FieldSection title='Cleaning due today' testId='field-sanitation-cleaning'>
          {cleaning.length ? (
            <ul className='flex flex-col gap-2'>
              {cleaning.map(task => (
                <li key={task.id}>
                  <FieldListLink
                    href={`/sanitation/tasks/${task.id}`}
                    tone={task.status === 'reclean_required' || String(task.due_at).slice(0, 10) < session.todayIso ? 'warning' : 'default'}
                    title={task.title}
                    detail={[task.task_number, TASK_STATUS_LABELS[task.status as keyof typeof TASK_STATUS_LABELS] || task.status, `Due ${new Date(task.due_at).toLocaleString()}`, task.requires_loto ? 'LOTO required' : null, where(task.location_id)]
                      .filter(Boolean)
                      .join(' · ')}
                    data-field-cleaning={task.task_number}
                  />
                </li>
              ))}
            </ul>
          ) : (
            <FieldEmpty>No cleaning due today.</FieldEmpty>
          )}
        </FieldSection>
      ) : null}

      {rights.inspect ? (
        <FieldSection title='Pest checks due' testId='field-sanitation-pests'>
          {pestsDue.length ? (
            <ul className='flex flex-col gap-2'>
              {pestsDue.map(device => (
                <li key={device.id}>
                  <FieldListLink
                    href={`/field/sanitation/pests/${device.id}`}
                    title={device.device_number}
                    detail={[DEVICE_TYPES[device.device_type as keyof typeof DEVICE_TYPES], device.placement, where(device.location_id)].filter(Boolean).join(' · ')}
                    data-field-pest-device={device.device_number}
                  />
                </li>
              ))}
            </ul>
          ) : (
            <FieldEmpty>No pest checks due.</FieldEmpty>
          )}
        </FieldSection>
      ) : null}

      {rights.inspect ? (
        <FieldSection title='Inspections in progress' testId='field-sanitation-inspections' action={<Link href='/sanitation/inspections/new' className='text-primary inline-flex min-h-11 items-center text-sm font-semibold'>Start one</Link>}>
          {openInspections.length ? (
            <ul className='flex flex-col gap-2'>
              {openInspections.map((inspection: any) => (
                <li key={inspection.id}>
                  <FieldListLink
                    href={`/sanitation/inspections/${inspection.id}`}
                    title={inspection.title || inspection.template_name || 'Inspection'}
                    detail={[inspection.inspection_number, where(inspection.location_id)].filter(Boolean).join(' · ')}
                  />
                </li>
              ))}
            </ul>
          ) : (
            <FieldEmpty>No sanitation inspections in progress.</FieldEmpty>
          )}
        </FieldSection>
      ) : null}

      <FieldSection title='Open spills' testId='field-sanitation-spills'>
        {openSpills.length ? (
          <ul className='flex flex-col gap-2'>
            {openSpills.map(spill => (
              <li key={spill.id}>
                <FieldListLink
                  href={`/sanitation/spills/${spill.id}`}
                  tone={spill.status === 'reported' ? 'warning' : 'default'}
                  title={`${spill.spill_number}: ${spill.product}`}
                  detail={[SPILL_STATUS_LABELS[spill.status as keyof typeof SPILL_STATUS_LABELS] || spill.status, spill.exact_location, spill.slip_fall_hazard ? 'Slip hazard' : null, where(spill.location_id)].filter(Boolean).join(' · ')}
                  data-field-spill={spill.spill_number}
                />
              </li>
            ))}
          </ul>
        ) : (
          <FieldEmpty>No open spills.</FieldEmpty>
        )}
      </FieldSection>
    </div>
  )
}

export default FieldSanitation
