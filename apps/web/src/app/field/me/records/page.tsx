import type { Metadata } from 'next'
import Link from 'next/link'

import { FieldEmpty, FieldListLink, FieldListRow, FieldScreenHeader } from '@/components/field/ops/FieldBits'
import { fieldPage } from '@/lib/forgeField'
import { loadMyRecords } from '@/lib/forgeFieldOps'
import { RECORD_KIND_LABELS, statusWords } from '@/lib/forgeFieldOpsRules'
import type { RecordKind } from '@/lib/forgeFieldOpsRules'

export const metadata: Metadata = { title: 'My records' }

const isKind = (value: unknown): value is RecordKind => typeof value === 'string' && value in RECORD_KIND_LABELS

/**
 * Field slice F6: what the person has done themselves, newest first: inspections, reports filed under their own name,
 * form submissions, JSA and document acknowledgments, DVIRs, forklift checks, spills and sanitation concerns.
 * Printing stays on the full site.
 */
const FieldMyRecords = async ({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) => {
  const session = await fieldPage()
  const kind = (await searchParams).kind
  const { records, failed } = await loadMyRecords(session)
  const kinds = [...new Set(records.map(record => record.kind))]
  const shown = isKind(kind) ? records.filter(record => record.kind === kind) : records

  return (
    <div className='flex flex-col gap-4'>
      <FieldScreenHeader title='My records' back={{ href: '/field/me', label: 'Me' }} description='What you have filed, signed and acknowledged.' />
      {kinds.length > 1 ? (
        <nav aria-label='Record type' className='-mx-1 flex gap-2 overflow-x-auto px-1 pb-1'>
          {[null, ...kinds].map(item => {
            const current = (item || null) === (isKind(kind) ? kind : null)

            return (
              <Link
                key={item || 'all'}
                href={item ? `/field/me/records?kind=${item}` : '/field/me/records'}
                aria-current={current ? 'page' : undefined}
                className={'flex min-h-11 shrink-0 items-center rounded-full border px-4 text-sm font-semibold ' + (current ? 'bg-primary border-transparent text-white' : 'border-divider text-textPrimary')}
              >
                {item ? RECORD_KIND_LABELS[item] : 'All'}
              </Link>
            )
          })}
        </nav>
      ) : null}
      {shown.length ? (
        <ul className='flex flex-col gap-2' data-testid='field-records'>
          {shown.map(record => {
            const props = {
              title: record.title,
              detail: [RECORD_KIND_LABELS[record.kind], record.number, statusWords(record.status), new Date(record.at).toLocaleDateString()].filter(Boolean).join(' · '),
              'data-field-record': record.kind,
              'data-field-record-number': record.number || undefined
            }

            return <li key={`${record.kind}:${record.id}`}>{record.href ? <FieldListLink href={record.href} {...props} /> : <FieldListRow {...props} />}</li>
          })}
        </ul>
      ) : (
        <FieldEmpty>Nothing yet. Inspections, reports, forms and sign-offs you do will show here.</FieldEmpty>
      )}
      {failed.length ? (
        <p role='status' className='text-textSecondary text-xs'>
          Some records couldn&apos;t be loaded ({failed.join(', ')}).
        </p>
      ) : null}
    </div>
  )
}

export default FieldMyRecords
