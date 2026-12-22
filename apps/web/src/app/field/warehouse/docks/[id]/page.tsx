import type { Metadata } from 'next'
import { notFound } from 'next/navigation'

import { FieldAction, FieldEmpty, FieldSection } from '@/components/field/ops/FieldBits'
import { ModuleHeader, ModuleResult, oneParam } from '@/components/field/modules/ModuleBits'
import { FieldReleaseTrailer } from '@/components/field/modules/ModuleForms'
import { fieldPage } from '@/lib/forgeField'
import { statusTone } from '@/lib/forgeFieldModuleRules'
import { fieldDock } from '@/lib/forgeFieldModules'
import { companyTimeZone, listDockChecks, loadDockCheck } from '@/lib/forgeWarehouseAccess'
import { DOCK_OPERATION_LABELS, DOCK_STATUS_LABELS } from '@/lib/forgeWarehouseRules'
import type { DockOperation } from '@/lib/forgeWarehouseRules'

export const metadata: Metadata = { title: 'Dock door' }

/** Field slice F8a: one dock door: the trailers checked in at it, releasing them, and a new dock check. */
const FieldDockPage = async ({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) => {
  const session = await fieldPage()
  const { organizationId, userId } = session
  const found = await fieldDock(session, (await params).id)

  if (!found) notFound()
  const { dock, here } = found

  const [trailers, done, timeZone] = await Promise.all([
    listDockChecks({ organizationId, dockIds: [dock.id], atDock: true }),
    loadDockCheck(organizationId, oneParam((await searchParams).done)),
    companyTimeZone(organizationId)
  ])

  const out = dock.status === 'out_of_service'
  const result = done && done.dock_id === dock.id && done.checked_by_user_id === userId && !done.released_at ? done : null

  return (
    <div className='flex flex-col gap-6'>
      <ModuleHeader
        back={{ href: '/field/warehouse', label: 'Warehouse' }}
        title={`Door ${dock.door_number}`}
        detail='Dock door'
        status={dock.status}
        statusLabel={out ? 'OUT OF SERVICE — DO NOT USE' : DOCK_STATUS_LABELS[dock.status] || dock.status}
        tone={statusTone(dock.status)}
        reason={out ? 'Don’t work trailers here.' : null}
      />
      {result ? (
        <ModuleResult tone={result.result === 'safe' ? 'good' : 'bad'} title={result.result === 'safe' ? `Trailer ${result.trailer_number}: safe` : `Trailer ${result.trailer_number}: NOT SAFE`} result={result.result}>
          {result.result === 'safe' ? 'OK to load or unload.' : 'Do not enter the trailer until the problems are fixed and it is checked again.'}
        </ModuleResult>
      ) : null}
      {here.inspect && !out ? <FieldAction href={`/field/warehouse/docks/${dock.id}/check`} label='Dock check' description='Before a trailer is loaded or unloaded.' primary data-field-check='dock' /> : null}
      <FieldSection title='Trailers at this door' testId='field-dock-trailers'>
        {trailers.length ? (
          <ul className='flex flex-col gap-2'>
            {trailers.map(check => (
              <li
                key={check.id}
                className={'bg-backgroundPaper flex flex-col gap-3 rounded-lg border p-3 ' + (check.result === 'unsafe' ? 'border-red-600' : 'border-divider')}
                data-field-trailer={check.trailer_number}
                data-result={check.result}
              >
                <div>
                  <p className='text-textPrimary font-bold'>
                    {check.trailer_number}: {check.result === 'unsafe' ? 'NOT SAFE' : 'safe'}
                  </p>
                  <p className='text-textSecondary text-sm'>
                    {[DOCK_OPERATION_LABELS[check.operation as DockOperation], check.carrier, new Date(check.checked_at).toLocaleString('en-US', { timeZone, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                  {check.problems.length ? (
                    <ul className='text-error mt-1 list-disc pl-5 text-sm'>
                      {check.problems.map(problem => (
                        <li key={problem}>{problem}</li>
                      ))}
                    </ul>
                  ) : null}
                </div>
                {here.inspect ? <FieldReleaseTrailer checkId={check.id} trailer={check.trailer_number} /> : null}
              </li>
            ))}
          </ul>
        ) : (
          <FieldEmpty>No trailer is checked in at this door.</FieldEmpty>
        )}
      </FieldSection>
    </div>
  )
}

export default FieldDockPage
