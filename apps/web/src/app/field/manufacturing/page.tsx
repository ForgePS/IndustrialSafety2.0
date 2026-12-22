import type { Metadata } from 'next'

import { FieldEmpty, FieldListLink, FieldNotAllowed, FieldScreenHeader, FieldSection } from '@/components/field/ops/FieldBits'
import { findParam, ModuleFind } from '@/components/field/modules/ModuleBits'
import { fieldPage } from '@/lib/forgeField'
import { byTone, matchesWords, statusTone } from '@/lib/forgeFieldModuleRules'
import { fieldMfgRights, placeName } from '@/lib/forgeFieldModules'
import { viewGrant } from '@/lib/forgeManufacturingAccess'
import { LINE_STATUS_LABELS, startupMissing, todayIn } from '@/lib/forgeManufacturingRules'
import type { LineStatus } from '@/lib/forgeManufacturingRules'
import { companyTimeZone, listLines, loadMfgSettings } from '@/lib/forgeManufacturingServer'

export const metadata: Metadata = { title: 'Production lines' }

/** Field slice F8a: production lines at the chosen location, held ones first, and whether today's startup check is done. */
const FieldManufacturing = async ({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) => {
  const session = await fieldPage()
  const rights = await fieldMfgRights(session)

  if (!rights) return <FieldNotAllowed title='Production lines'>You don&apos;t have access to production lines.</FieldNotAllowed>
  const { organizationId, locationId } = session
  const query = findParam((await searchParams).q)

  const [lines, settings, timeZone] = await Promise.all([listLines({ organizationId, grant: viewGrant(rights), locationId }), loadMfgSettings(organizationId), companyTimeZone(organizationId)])
  const today = todayIn(timeZone)
  const shown = lines.filter(line => matchesWords(query, line.line_number, line.name))

  return (
    <div className='flex flex-col gap-6'>
      <FieldScreenHeader title='Production lines' description='Do the startup check before the line runs. Stop the line for anything unsafe, then report it here.' />
      {lines.length > 6 ? <ModuleFind query={query} label='Line name or number' /> : null}
      <FieldSection title='Lines' testId='field-lines'>
        {shown.length ? (
          <ul className='flex flex-col gap-2'>
            {byTone(shown, line => statusTone(line.status)).map(line => (
              <li key={line.id}>
                <FieldListLink
                  href={`/field/manufacturing/${line.id}`}
                  title={line.name}
                  detail={[
                    line.status === 'safety_hold' ? 'SAFETY HOLD — DO NOT RUN' : LINE_STATUS_LABELS[line.status as LineStatus] || line.status,
                    line.line_number,
                    placeName(session, line.location_id),
                    line.last_startup_on === today ? 'Startup check done today' : startupMissing(line, today, settings) ? 'No startup check today' : null
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                  tone={statusTone(line.status)}
                  data-field-line={line.line_number}
                  data-status={line.status}
                />
              </li>
            ))}
          </ul>
        ) : (
          <FieldEmpty>{query ? 'No lines match.' : session.locationId ? 'No production lines at this location.' : 'No production lines.'}</FieldEmpty>
        )}
      </FieldSection>
    </div>
  )
}

export default FieldManufacturing
