import type { ReactNode } from 'react'

import Link from 'next/link'
import { TbChevronLeft } from 'react-icons/tb'

/** Field slice F8a: the top of one crane, machine, rack, dock door or line: red with the reason when it must not be used. */
export const ModuleHeader = ({
  back,
  title,
  detail,
  status,
  statusLabel,
  tone,
  reason
}: {
  back: { href: string; label: string }
  title: string
  detail: string
  status: string
  statusLabel: string
  tone: 'default' | 'warning' | 'danger'
  reason?: string | null
}) => (
  <div className='flex flex-col gap-1'>
    <Link href={back.href} className='text-textSecondary -ml-1 inline-flex min-h-11 items-center gap-1 self-start text-sm font-semibold'>
      <TbChevronLeft aria-hidden className='text-lg' />
      {back.label}
    </Link>
    <header className={'rounded-lg p-4 text-white ' + (tone === 'danger' ? 'bg-red-600' : tone === 'warning' ? 'bg-amber-700' : 'bg-slate-800')} data-testid='field-module-header' data-status={status}>
      <p className='text-xs font-semibold uppercase tracking-wide opacity-90'>{detail}</p>
      <h1 className='text-2xl font-extrabold'>{title}</h1>
      <p className='mt-2 inline-block rounded bg-white/20 px-2 py-0.5 text-sm font-bold'>{statusLabel}</p>
      {reason ? <p className='mt-2 text-sm font-semibold'>{reason}</p> : null}
    </header>
  </div>
)

/** The result of what the person just sent, at the top of the record. */
export const ModuleResult = ({ tone, title, children, result }: { tone: 'good' | 'warning' | 'bad'; title: string; children?: ReactNode; result: string }) => (
  <div
    role='status'
    className={
      'rounded-lg border-2 p-4 ' +
      (tone === 'good' ? 'border-green-600 bg-green-50 dark:bg-green-950/30' : tone === 'warning' ? 'border-amber-500 bg-amber-50 dark:bg-amber-950/30' : 'border-red-600 bg-red-50 dark:bg-red-950/30')
    }
    data-testid='field-module-result'
    data-result={result}
  >
    <p className='text-lg font-bold'>{title}</p>
    {children ? <p className='text-sm'>{children}</p> : null}
  </div>
)

/** Shown in place of a form the record's state doesn't allow. */
export const ModuleBlocked = ({ title, children }: { title: string; children?: ReactNode }) => (
  <div className='rounded-lg border-2 border-red-600 bg-red-50 p-4 text-red-800 dark:bg-red-950/30 dark:text-red-200' data-testid='field-module-blocked'>
    <p className='text-lg font-bold'>{title}</p>
    {children ? <p className='mt-1 text-sm'>{children}</p> : null}
  </div>
)

/** The search box over a list. */
export const ModuleFind = ({ query, label }: { query: string; label: string }) => (
  <form className='flex gap-2' role='search'>
    <input type='search' name='q' defaultValue={query} placeholder={label} aria-label={label} className='bg-background border-divider min-h-12 min-w-0 flex-1 rounded-md border px-3 text-base' />
    <button type='submit' className='border-divider min-h-12 rounded-md border px-4 text-sm font-semibold'>
      Find
    </button>
  </form>
)

export const oneParam = (value: unknown) => (typeof value === 'string' ? value : '')
export const findParam = (value: unknown) => oneParam(value).trim().slice(0, 60)
