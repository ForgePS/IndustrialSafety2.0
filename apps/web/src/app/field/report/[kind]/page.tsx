import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'

import FieldReportRunner from '@/components/field/FieldReportRunner'
import { fieldPage } from '@/lib/forgeField'
import { loadFieldReportForm } from '@/lib/forgeFieldReports'
import { fieldReportKind } from '@/lib/forgeFieldRules'

export const metadata: Metadata = { title: 'Report' }

/** Field slice F3: one report type (incident, near miss, security, hazard, observation) as a guided form. */
const FieldReportKindPage = async ({ params }: { params: Promise<{ kind: string }> }) => {
  const session = await fieldPage()
  const { kind: slug } = await params
  const kind = fieldReportKind(slug)

  if (!kind) notFound()

  const loaded = await loadFieldReportForm(session, kind)

  if (!loaded) redirect('/field/report')

  return (
    <div className='flex flex-col gap-4' data-field-report={kind.slug}>
      <div>
        <Link href='/field/report' className='text-primary text-sm font-semibold'>
          Report
        </Link>
        <h1 className='text-textPrimary text-2xl font-extrabold'>{kind.label}</h1>
        <p className='text-textSecondary text-sm'>{kind.intro}</p>
      </div>
      <FieldReportRunner
        kind={kind}
        organizationId={session.organizationId}
        userId={session.userId}
        fields={loaded.form.fields}
        locations={loaded.locations}
        divisions={loaded.divisions}
        personnel={loaded.personnel}
        locationId={session.locationId || (session.locations.length === 1 ? session.locations[0].id : null)}
      />
      {kind.module === 'incident' ? (
        <p className='text-textSecondary text-xs'>Medical refusals and drug and alcohol testing use the full incident form on the full site.</p>
      ) : null}
    </div>
  )
}

export default FieldReportKindPage
