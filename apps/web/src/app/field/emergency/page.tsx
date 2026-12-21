import type { Metadata } from 'next'
import { TbAlertTriangle, TbPhoneCall } from 'react-icons/tb'

import { FieldEmpty, FieldListLink, FieldScreenHeader, FieldSection } from '@/components/field/ops/FieldBits'
import { fieldPage } from '@/lib/forgeField'
import { listPlans } from '@/lib/forgeEmergency'
import { listEmergencyNumbers } from '@/lib/forgeEmergencyNumbers'
import { alertTypeLabel } from '@/lib/forgeEmergencyRules'
import { myActiveAlerts } from '@/lib/forgeFieldOps'
import { fieldPlace, groupProcedures, numbersForPlace, telHref } from '@/lib/forgeFieldOpsRules'

export const metadata: Metadata = { title: 'Emergency' }

const RESPONSE: Record<string, string> = { safe: "You said you're safe", need_help: 'You asked for help' }

/**
 * Field slice F6: Emergency. The plant emergency number with a call button, the active alerts sent to the person
 * (answer them here), then the procedures by type for the chosen location (slice 14 plans, scenarios, teams, drills).
 * Numbers and alerts show to everyone; procedures need emergency_management.view.
 */
const FieldEmergency = async () => {
  const session = await fieldPage()
  const canViewPlans = session.view.permissions.has('emergency_management.view') && session.view.moduleRoutes.has('/emergency')

  const [numbers, alerts, plans] = await Promise.all([
    listEmergencyNumbers(session.organizationId).catch(() => []),
    myActiveAlerts(session.organizationId, session.userId).catch(() => []),
    canViewPlans ? listPlans({ organizationId: session.organizationId, userId: session.userId, access: session.access }).catch(() => []) : Promise.resolve([])
  ])

  const { main, others } = numbersForPlace(numbers, fieldPlace(session.locationId, session.locations))
  const groups = groupProcedures(plans as any[], fieldPlace(session.locationId, session.locations), session.todayIso)

  return (
    <div className='flex flex-col gap-6'>
      <FieldScreenHeader title='Emergency' description='In a life-threatening emergency, call 911 first.' />

      <section aria-label='Emergency numbers' className='flex flex-col gap-2' data-testid='field-emergency-numbers'>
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
          <FieldEmpty>No plant emergency number has been set up yet. Ask your safety team to add one under Emergency Plans → Emergency numbers.</FieldEmpty>
        )}
        {others.length ? (
          <ul className='flex flex-col gap-2'>
            {others.map(row => (
              <li key={row.id}>
                <a href={telHref(row.phone)} className='bg-backgroundPaper border-divider flex min-h-14 items-center gap-3 rounded-lg border px-4 py-2' data-emergency-number={row.label}>
                  <TbPhoneCall className='text-primary shrink-0 text-2xl' aria-hidden />
                  <span className='text-textPrimary min-w-0 flex-1 font-semibold'>{row.label}</span>
                  <span className='text-textPrimary font-bold'>{row.phone}</span>
                </a>
              </li>
            ))}
          </ul>
        ) : null}
      </section>

      <FieldSection title='Active alerts' testId='field-emergency-alerts'>
        {alerts.length ? (
          <ul className='flex flex-col gap-2'>
            {alerts.map(alert => (
              <li key={alert.id}>
                <FieldListLink
                  href={`/field/emergency/alerts/${alert.id}`}
                  tone={alert.requires_response && !alert.myStatus ? 'danger' : 'warning'}
                  title={
                    <span className='flex items-center gap-2'>
                      <TbAlertTriangle aria-hidden className='shrink-0 text-red-600' />
                      {alert.is_drill ? 'Drill: ' : ''}
                      {alert.headline}
                    </span>
                  }
                  detail={[alertTypeLabel(alert.alert_type), alert.myStatus ? RESPONSE[alert.myStatus] : alert.requires_response ? 'Respond now' : null].filter(Boolean).join(' · ')}
                  data-field-alert={alert.alert_number}
                />
              </li>
            ))}
          </ul>
        ) : (
          <FieldEmpty>No active alerts.</FieldEmpty>
        )}
      </FieldSection>

      {canViewPlans ? (
        groups.length ? (
          groups.map(group => (
            <FieldSection key={group.key} title={group.label} testId={`field-procedures-${group.key}`}>
              <ul className='flex flex-col gap-2'>
                {group.items.map(item => (
                  <li key={item.id}>
                    <FieldListLink
                      href={`/field/emergency/${item.id}`}
                      title={item.title}
                      detail={[item.kind === 'drill' ? item.event_date : null, item.locations?.name || 'Company-wide', item.summary].filter(Boolean).join(' · ')}
                      data-field-procedure={item.title}
                    />
                  </li>
                ))}
              </ul>
            </FieldSection>
          ))
        ) : (
          <FieldSection title='Procedures'>
            <FieldEmpty>No emergency procedures have been published for this location.</FieldEmpty>
          </FieldSection>
        )
      ) : null}
    </div>
  )
}

export default FieldEmergency
