import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { TbFileText, TbPhoneCall } from 'react-icons/tb'

import { Pictograms, SignalWordBadge } from '@/components/chemicals/ChemicalBadges'
import { FieldEmpty, FieldScreenHeader, FieldSection } from '@/components/field/ops/FieldBits'
import { chemicalRights, currentSdsByChemical, loadChemical, viewGrant } from '@/lib/forgeChemicalAccess'
import { labelContent } from '@/lib/forgeChemicalRules'
import { appPath } from '@/lib/appPath'
import { fieldPage } from '@/lib/forgeField'
import { FIELD_SDS_STATUSES, firstAidLines, isFieldId, sdsAllowedHere, telHref } from '@/lib/forgeFieldOpsRules'

export const metadata: Metadata = { title: 'Safety data sheet' }

const Lines = ({ lines, testId }: { lines: string[]; testId: string }) => (
  <ul className='bg-backgroundPaper border-divider text-textPrimary flex list-disc flex-col gap-1 rounded-lg border p-4 ps-8 text-base' data-testid={testId}>
    {lines.map((line, index) => (
      <li key={index}>{line}</li>
    ))}
  </ul>
)

/**
 * Field slice F6: what someone needs from an SDS on one screen: hazards (signal word, pictograms, hazard statements),
 * PPE, first aid, and the emergency number, with the full sheet a tap away.
 */
const FieldSdsDetail = async ({ params }: { params: Promise<{ id: string }> }) => {
  const session = await fieldPage()
  const { id } = await params

  if (!isFieldId(id) || !session.view.moduleRoutes.has('/chemicals')) notFound()
  const rights = await chemicalRights(session.organizationId, session.userId, session.access)

  if (!viewGrant(rights)) notFound()
  const chemical = await loadChemical(session.organizationId, id)

  if (!chemical || !FIELD_SDS_STATUSES.includes(chemical.status)) notFound()

  const sds = (await currentSdsByChemical(session.organizationId, [chemical.id])).get(chemical.id) || null
  const label = labelContent(chemical)
  const firstAid = firstAidLines(chemical.first_aid)
  const here = sdsAllowedHere(chemical, session.locationId)
  const ppe = [...label.ppe, chemical.glove_type ? `Gloves: ${chemical.glove_type}` : null, chemical.respirator_type ? `Respirator: ${chemical.respirator_type}` : null].filter(Boolean) as string[]

  return (
    <div className='flex flex-col gap-6' data-testid='field-sds-detail'>
      <FieldScreenHeader title={chemical.product_name} back={{ href: '/field/sds', label: 'SDS' }} description={[chemical.manufacturer, chemical.chemical_number].filter(Boolean).join(' · ')} />

      {here === false ? (
        <p className='rounded-lg border-2 border-amber-500 bg-amber-50 p-3 text-sm font-semibold dark:bg-amber-950/30' data-testid='field-sds-restricted'>
          Restricted: not approved for use at this location.{chemical.conditions ? ` ${chemical.conditions}` : ''}
        </p>
      ) : chemical.status === 'restricted' && chemical.conditions ? (
        <p className='rounded-lg border-2 border-amber-500 bg-amber-50 p-3 text-sm font-semibold dark:bg-amber-950/30'>Restricted use: {chemical.conditions}</p>
      ) : null}

      <div className='flex flex-col gap-3'>
        {sds ? (
          <a
            href={appPath(`/chemicals/sds/${sds.id}`)}
            target='_blank'
            rel='noopener noreferrer'
            className='bg-primary flex min-h-14 items-center justify-center gap-2 rounded-lg px-4 font-bold text-white'
            data-testid='field-sds-open'
          >
            <TbFileText className='text-2xl' aria-hidden />
            Open the full safety data sheet
          </a>
        ) : (
          <FieldEmpty>No safety data sheet is on file for this chemical. Tell your supervisor before using it.</FieldEmpty>
        )}
        {label.emergencyPhone ? (
          <a href={telHref(label.emergencyPhone)} className='flex min-h-14 items-center gap-3 rounded-lg bg-red-600 px-4 text-white' data-testid='field-sds-emergency'>
            <TbPhoneCall className='text-2xl' aria-hidden />
            <span className='flex-1 font-semibold'>Chemical emergency</span>
            <span className='font-extrabold'>{label.emergencyPhone}</span>
          </a>
        ) : null}
      </div>

      <FieldSection title='Hazards' testId='field-sds-hazards'>
        <div className='flex flex-wrap items-center gap-3'>
          <SignalWordBadge word={chemical.signal_word} />
          <Pictograms pictograms={chemical.pictograms} size={48} showLabel />
        </div>
        {label.hazards.length ? <Lines lines={label.hazards} testId='field-sds-hazard-lines' /> : <FieldEmpty>No hazard statements recorded.</FieldEmpty>}
        {label.nfpa ? (
          <p className='text-textSecondary text-sm'>
            NFPA: health {label.nfpa.health}, flammability {label.nfpa.flammability}, instability {label.nfpa.instability}
            {label.nfpa.special ? `, ${label.nfpa.special}` : ''}
          </p>
        ) : null}
      </FieldSection>

      <FieldSection title='PPE' testId='field-sds-ppe'>
        {ppe.length ? <Lines lines={ppe} testId='field-sds-ppe-lines' /> : <FieldEmpty>No PPE recorded. Check the full SDS, section 8.</FieldEmpty>}
      </FieldSection>

      <FieldSection title='First aid' testId='field-sds-first-aid'>
        {firstAid.length ? <Lines lines={firstAid} testId='field-sds-first-aid-lines' /> : <FieldEmpty>No first aid recorded. Check the full SDS, section 4.</FieldEmpty>}
      </FieldSection>

      {label.precautions.length ? (
        <FieldSection title='Precautions'>
          <Lines lines={label.precautions} testId='field-sds-precautions' />
        </FieldSection>
      ) : null}
    </div>
  )
}

export default FieldSdsDetail
