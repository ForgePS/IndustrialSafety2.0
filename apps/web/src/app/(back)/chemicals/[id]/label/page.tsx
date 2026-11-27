import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'

import { NfpaDiamond, Pictogram } from '@/components/chemicals/ChemicalBadges'
import PrintButton from '@/components/common/PrintButton'
import { loadChemical } from '@/lib/forgeChemicalAccess'
import { labelContent } from '@/lib/forgeChemicalRules'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

export const metadata: Metadata = { title: 'GHS label' }

const SIZES: Record<string, { label: string; width: string; height: string; picto: number; font: string; copies: number }> = {
  small: { label: '2 × 4 in (several per sheet)', width: '4in', height: '2in', picto: 34, font: '6.5pt', copies: 4 },
  medium: { label: '4 × 6 in', width: '6in', height: '4in', picto: 52, font: '8.5pt', copies: 1 },
  large: { label: '8 × 10 in', width: '10in', height: '7.5in', picto: 80, font: '11pt', copies: 1 }
}

const PRINT_CSS = `@page { size: letter; margin: 0.4in; }
@media print {
  body * { visibility: hidden !important; }
  [data-label-sheet], [data-label-sheet] * { visibility: visible !important; }
  [data-label-sheet] { position: absolute; inset: 0 auto auto 0; }
  [data-print-hide] { display: none !important; }
}
[data-ghs-label] { border: 2px solid #111827; background: #fff; color: #111827; padding: 0.12in; box-sizing: border-box; overflow: hidden; break-inside: avoid; font-family: Arial, Helvetica, sans-serif; }
[data-ghs-label] h2 { margin: 0; font-weight: 800; line-height: 1.1; }
[data-ghs-label] ul { margin: 0; padding-left: 1.1em; }
[data-ghs-label] .signal { font-weight: 900; text-transform: uppercase; letter-spacing: 0.04em; }`

/**
 * Port slice 22: a printable GHS secondary (workplace) container label (1910.1200(f)(1), (f)(6)): product identifier,
 * signal word, pictograms, hazard and precautionary statements, supplier, and the NFPA 704 diamond when rated. The
 * pictograms are plain diamonds with the GHS code; print the official symbols on pre-printed stock if required.
 */
const ChemicalLabelPage = async ({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ size?: string }> }) => {
  const [{ id }, { size: rawSize }] = await Promise.all([params, searchParams])
  const context = await requireTenantPermission('chemicals.view')
  const chemical = await loadChemical(context.activeOrganization.id, id)

  if (!chemical) notFound()

  const sizeKey = rawSize && rawSize in SIZES ? rawSize : 'medium'
  const size = SIZES[sizeKey]
  const label = labelContent(chemical)

  const one = (index: number) => (
    <div key={index} data-ghs-label={sizeKey} style={{ width: size.width, height: size.height, fontSize: size.font }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.1in' }}>
        <div>
          <h2 style={{ fontSize: `calc(${size.font} * 1.8)` }} data-label-product>
            {label.productName}
          </h2>
          {label.signalWord ? (
            <p className='signal' style={{ fontSize: `calc(${size.font} * 1.6)`, color: label.signalWord === 'Danger' ? '#b91c1c' : '#111827', margin: '0.03in 0' }} data-label-signal>
              {label.signalWord}
            </p>
          ) : null}
        </div>
        {label.nfpa ? <NfpaDiamond health={label.nfpa.health} flammability={label.nfpa.flammability} instability={label.nfpa.instability} special={label.nfpa.special} size={size.picto * 1.2} /> : null}
      </div>
      {label.pictograms.length ? (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.05in', margin: '0.04in 0' }} data-label-pictograms>
          {label.pictograms.map(item => (
            <Pictogram key={item.key} pictogram={item.key} size={size.picto} />
          ))}
        </div>
      ) : null}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.08in' }}>
        <div data-label-hazards>
          <strong>Hazards</strong>
          {label.hazards.length ? (
            <ul>
              {label.hazards.map(line => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          ) : (
            <p style={{ margin: 0 }}>None listed.</p>
          )}
        </div>
        <div data-label-precautions>
          <strong>Precautions</strong>
          {label.precautions.length ? (
            <ul>
              {label.precautions.map(line => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          ) : (
            <p style={{ margin: 0 }}>None listed.</p>
          )}
        </div>
      </div>
      {label.ppe.length ? (
        <p style={{ margin: '0.04in 0 0' }}>
          <strong>PPE:</strong> {label.ppe.join(', ')}
        </p>
      ) : null}
      <p style={{ margin: '0.04in 0 0' }} data-label-supplier>
        <strong>Supplier:</strong> {label.supplier || '—'}
        {label.emergencyPhone ? (
          <>
            {' '}
            · <strong>Emergency:</strong> {label.emergencyPhone}
          </>
        ) : null}
      </p>
    </div>
  )

  return (
    <div className='flex flex-col gap-4'>
      <style>{PRINT_CSS}</style>
      <div className='flex flex-wrap items-center gap-3' data-print-hide>
        <Link href={'/chemicals/' + chemical.id} className='text-primary text-sm hover:underline'>
          ← {chemical.product_name}
        </Link>
        <PrintButton />
        <span className='text-sm font-medium'>Size:</span>
        {Object.entries(SIZES).map(([key, item]) => (
          <Link key={key} href={`/chemicals/${chemical.id}/label?size=${key}`} className={'text-sm ' + (key === sizeKey ? 'font-bold' : 'text-primary hover:underline')} data-label-size={key}>
            {item.label}
          </Link>
        ))}
      </div>
      {label.missing.length ? (
        <p className='border-warning text-warning rounded-md border p-3 text-sm' data-print-hide data-label-missing>
          The label is missing: {label.missing.join(', ')}. Add them to the chemical from its SDS.
        </p>
      ) : null}
      <div data-label-sheet style={{ display: 'flex', flexWrap: 'wrap', gap: '0.15in' }}>
        {Array.from({ length: size.copies }, (_, index) => one(index))}
      </div>
    </div>
  )
}

export default ChemicalLabelPage
