import type { ReactNode } from 'react'

import { formatDrugAlcoholDateTime } from '@/lib/forgeDrugAlcoholConsentRules'

/** Pieces shared by the incident printouts (drug & alcohol consent forms, reasonable suspicion observation). */
export const Heading = ({ children }: { children: ReactNode }) => (
  <h2 className='mb-2 border-b pb-1 text-sm font-bold uppercase tracking-wide'>{children}</h2>
)

export const Box = ({ checked }: { checked: boolean }) => (
  <span aria-hidden className='inline-flex h-4 w-4 shrink-0 items-center justify-center border border-gray-700 text-xs leading-none'>
    {checked ? '✓' : ''}
  </span>
)

export const Choices = ({ options, checked, testId }: { options: ReadonlyArray<{ id: string; label: string }>; checked: (id: string) => boolean; testId?: string }) => (
  <ul className='flex flex-wrap gap-x-5 gap-y-1' data-testid={testId}>
    {options.map(option => (
      <li key={option.id} className='flex items-center gap-2'>
        <Box checked={checked(option.id)} />
        <span>{option.label}</span>
      </li>
    ))}
  </ul>
)

export const Signature = ({ label, image, signedAt }: { label: string; image: string; signedAt: string }) => (
  <div className='flex flex-col gap-1'>
    <div className='flex h-20 items-end border-b'>
      {image ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={image} alt={label} className='h-20 max-w-full object-contain' />
      ) : null}
    </div>
    <div className='flex justify-between text-xs'>
      <span>{label}</span>
      <span>Date / time: {signedAt ? formatDrugAlcoholDateTime(signedAt) : '__________'}</span>
    </div>
  </div>
)

export const Line = ({ label, value }: { label: string; value: string }) => (
  <div className='contents'>
    <dt className='font-semibold'>{label}</dt>
    <dd className='whitespace-pre-wrap'>{value || '—'}</dd>
  </div>
)
