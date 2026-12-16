import {
  DRUG_ALCOHOL_CONSENT_INTRO,
  DRUG_ALCOHOL_CONSENT_OPTIONS,
  DRUG_ALCOHOL_CONSENT_TITLE,
  DRUG_ALCOHOL_REASON_OPTIONS,
  DRUG_ALCOHOL_SUBSTANCE_OPTIONS,
  DRUG_ALCOHOL_TEST_STATUS_OPTIONS,
  formatDrugAlcoholDateTime
} from '@/lib/forgeDrugAlcoholConsentRules'
import type { DrugAlcoholConsent } from '@/lib/forgeDrugAlcoholConsentRules'
import { Box, Choices, Heading, Line, Signature } from './IncidentPrintParts'

/**
 * One employee's printed Drug & Alcohol Consent and Test: the whole form as signed, with every reason and
 * acknowledgment as a checked or empty box, the signatures, and the test's collection status. Used by the consent
 * printout (/incidents/[id]/drug-alcohol/print) and the incident report printout (/incidents/[id]/print).
 */
const DrugAlcoholConsentSheet = ({
  consent,
  companyName,
  logo,
  reference,
  footer
}: {
  consent: DrugAlcoholConsent
  companyName: string
  logo: string | null
  reference: Array<[string, string]>
  footer: string
}) => (
  <article className='flex flex-col gap-5' data-testid='drug-alcohol-print-consent' data-consent-id={consent.id}>
    <header className='flex flex-wrap items-center justify-between gap-3 border-b-2 pb-3'>
      <div className='flex items-center gap-3'>
        {logo ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={logo} alt={`${companyName} logo`} className='max-h-16 max-w-48 object-contain' data-testid='drug-alcohol-print-logo' />
        ) : null}
        <div className='font-semibold'>{companyName}</div>
      </div>
      <h1 className='text-end text-xl font-bold'>{DRUG_ALCOHOL_CONSENT_TITLE}</h1>
    </header>

    <dl className='grid grid-cols-[140px_minmax(0,1fr)] gap-x-3 gap-y-1'>
      <Line label='Employee' value={consent.employeeName} />
      {reference.map(([label, value]) => (
        <Line key={label} label={label} value={value} />
      ))}
    </dl>

    <section>
      <Heading>Reason for testing</Heading>
      <p className='mb-2 flex items-center gap-2'>
        <Box checked={consent.testingRequired} />
        <span>Drug and/or alcohol testing required for this employee</span>
      </p>
      <Choices options={DRUG_ALCOHOL_REASON_OPTIONS} checked={id => consent.reason === id} testId='drug-alcohol-print-reasons' />
      {consent.reason === 'other' && consent.reasonOther ? <p className='mt-1'>Other reason: {consent.reasonOther}</p> : null}
    </section>

    <section className='flex flex-col gap-2' data-testid='drug-alcohol-print-intro'>
      {DRUG_ALCOHOL_CONSENT_INTRO.map(paragraph => (
        <p key={paragraph.slice(0, 40)}>{paragraph}</p>
      ))}
    </section>

    <section>
      <Heading>Employee consent acknowledgments</Heading>
      <ul className='flex flex-col gap-1' data-testid='drug-alcohol-print-acknowledgments'>
        {DRUG_ALCOHOL_CONSENT_OPTIONS.map(option => (
          <li key={option.id} className='flex items-start gap-2' data-checked={consent.consent[option.id] ? 'yes' : 'no'}>
            <Box checked={consent.consent[option.id]} />
            <span>{option.label}</span>
          </li>
        ))}
      </ul>
    </section>

    <section className='flex flex-col gap-3'>
      <Heading>Signatures</Heading>
      <Signature label='Employee signature' image={consent.employeeSignature} signedAt={consent.employeeSignedAt} />
      <p>
        <span className='font-semibold'>Witness name:</span> {consent.witnessName || '—'}
      </p>
      <Signature label='Witness signature' image={consent.witnessSignature} signedAt={consent.witnessSignedAt} />
    </section>

    <section className='flex flex-col gap-3'>
      <Heading>Test details</Heading>
      <div>
        <div className='mb-1 font-semibold'>Substances</div>
        <Choices options={DRUG_ALCOHOL_SUBSTANCE_OPTIONS} checked={id => (consent.substances as string[]).includes(id)} />
      </div>
      <div>
        <div className='mb-1 font-semibold'>Test status</div>
        <Choices options={DRUG_ALCOHOL_TEST_STATUS_OPTIONS} checked={id => consent.testStatus === id} testId='drug-alcohol-print-status' />
      </div>
      <dl className='grid grid-cols-[160px_minmax(0,1fr)] gap-x-3 gap-y-1'>
        <Line label='Collection site' value={consent.collectionSite} />
        <Line label='Ordered / scheduled' value={formatDrugAlcoholDateTime(consent.orderedAt)} />
        <Line label='Collection completed' value={formatDrugAlcoholDateTime(consent.completedAt)} />
        <Line label='Result / MRO notes' value={consent.resultNotes} />
      </dl>
    </section>

    <section>
      <Heading>Additional comments</Heading>
      {consent.additionalComments ? <p className='whitespace-pre-wrap'>{consent.additionalComments}</p> : <p className='text-textSecondary italic'>None.</p>}
    </section>

    <div className='text-textSecondary flex justify-between border-t pt-2 text-xs'>
      <span>{footer}</span>
      <span>Generated {new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' })}</span>
    </div>
  </article>
)

export default DrugAlcoholConsentSheet
