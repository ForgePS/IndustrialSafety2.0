import type { Metadata } from 'next'

import { FieldEmpty, FieldListLink, FieldListRow, FieldNotAllowed, FieldScreenHeader, FieldSection } from '@/components/field/ops/FieldBits'
import { fieldPage } from '@/lib/forgeField'
import { isFieldId } from '@/lib/forgeFieldOpsRules'
import { forkliftRights, latestChecks, listTrucks, loadCheck, rightsAt, viewGrant } from '@/lib/forgeForkliftAccess'
import { truckSummary } from '@/lib/forgeForkliftRules'

export const metadata: Metadata = { title: 'Forklifts' }

const one = (value: unknown) => (typeof value === 'string' ? value : '')

/**
 * Field slice F6: forklifts at the chosen location, with each truck's last pre-shift check. A truck opens its
 * pre-shift check when the person has forklifts.check there (slice 19). After a check, its result shows at the top.
 */
const FieldForklifts = async ({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) => {
  const session = await fieldPage()
  const rights = session.view.moduleRoutes.has('/forklifts') ? await forkliftRights(session.organizationId, session.userId, session.access) : null

  if (!rights || !viewGrant(rights)) return <FieldNotAllowed title='Forklifts'>You don&apos;t have access to forklifts.</FieldNotAllowed>

  const params = await searchParams
  const query = one(params.q).trim().toLowerCase().slice(0, 60)
  const doneId = one(params.done)

  const [trucks, done] = await Promise.all([
    listTrucks({ organizationId: session.organizationId, rights }),
    isFieldId(doneId) ? loadCheck(session.organizationId, doneId) : Promise.resolve(null)
  ])

  const here = trucks.filter(truck => !session.locationId || truck.asset.location_id === session.locationId)
  const shown = here.filter(truck => !query || [truck.asset.name, truck.asset.asset_number, truck.designation].filter(Boolean).join(' ').toLowerCase().includes(query))

  const latest = await latestChecks(
    session.organizationId,
    shown.map(truck => truck.id)
  )

  const result = done && done.performed_by_user_id === session.userId ? done : null
  const resultTruck = result ? trucks.find(truck => truck.id === result.forklift_id) : null

  return (
    <div className='flex flex-col gap-6'>
      <FieldScreenHeader title='Forklifts' description='Do the pre-shift check before you use a truck. A failed critical item takes it out of service.' />

      {result ? (
        <div
          className={'rounded-lg border-2 p-4 ' + (result.result === 'pass' ? 'border-green-600 bg-green-50 dark:bg-green-950/30' : 'border-red-600 bg-red-50 dark:bg-red-950/30')}
          data-testid='field-forklift-result'
          data-result={result.result}
          data-out-of-service={result.took_out_of_service ? 'true' : 'false'}
        >
          <p className='text-lg font-bold'>
            {resultTruck?.asset.name || 'Forklift'}: {result.result === 'pass' ? 'passed' : 'failed'}
          </p>
          <p className='text-sm'>
            {result.took_out_of_service ? 'The truck is now OUT OF SERVICE. Do not use it; your supervisor has been told.' : result.result === 'pass' ? 'OK to use.' : 'Defects were reported. Follow your supervisor’s direction before using it.'}
          </p>
        </div>
      ) : null}

      {here.length > 6 ? (
        <form className='flex gap-2' role='search'>
          <input
            type='search'
            name='q'
            defaultValue={query}
            placeholder='Truck name or number'
            aria-label='Find a forklift'
            className='bg-background border-divider min-h-12 min-w-0 flex-1 rounded-md border px-3 text-base'
          />
          <button type='submit' className='border-divider min-h-12 rounded-md border px-4 text-sm font-semibold'>
            Find
          </button>
        </form>
      ) : null}

      <FieldSection title='Trucks' testId='field-forklift-trucks'>
        {shown.length ? (
          <ul className='flex flex-col gap-2'>
            {shown.map(truck => {
              const last = latest.get(truck.id)
              const out = truck.asset.status === 'out_of_service'
              const canCheck = rightsAt(rights, truck.asset.location_id).check && !out

              const detail = [
                truck.asset.asset_number,
                truckSummary(truck),
                out ? 'OUT OF SERVICE' : null,
                last ? `Last check ${new Date(last.performed_at).toLocaleDateString()} · ${last.result === 'pass' ? 'passed' : 'failed'}` : 'No check in 14 days'
              ]
                .filter(Boolean)
                .join(' · ')

              return (
                <li key={truck.id}>
                  {canCheck ? (
                    <FieldListLink href={`/field/forklifts/${truck.id}`} title={truck.asset.name} detail={detail} data-field-forklift={truck.asset.asset_number} />
                  ) : (
                    <FieldListRow title={truck.asset.name} detail={detail} data-field-forklift={truck.asset.asset_number} data-out-of-service={out ? 'true' : 'false'} />
                  )}
                </li>
              )
            })}
          </ul>
        ) : (
          <FieldEmpty>{query ? 'No trucks match.' : session.locationId ? 'No forklifts at this location.' : 'No forklifts.'}</FieldEmpty>
        )}
      </FieldSection>
    </div>
  )
}

export default FieldForklifts
