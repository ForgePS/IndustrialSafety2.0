import type { ReactNode } from 'react'

import Link from 'next/link'
import { TbChevronLeft, TbChevronRight } from 'react-icons/tb'

/** Field slice F6: the heading of a Field screen, with a back link when it sits under another screen. */
export const FieldScreenHeader = ({ title, description, back, children }: { title: string; description?: ReactNode; back?: { href: string; label: string }; children?: ReactNode }) => (
  <div className='flex flex-col gap-1'>
    {back ? (
      <Link href={back.href} className='text-textSecondary -ml-1 inline-flex min-h-11 items-center gap-1 self-start text-sm font-semibold'>
        <TbChevronLeft aria-hidden className='text-lg' />
        {back.label}
      </Link>
    ) : null}
    <h1 className='text-textPrimary text-2xl font-extrabold'>{title}</h1>
    {description ? <p className='text-textSecondary text-sm'>{description}</p> : null}
    {children}
  </div>
)

/** A titled block of a Field screen. */
export const FieldSection = ({ title, children, testId, action }: { title: string; children: ReactNode; testId?: string; action?: ReactNode }) => (
  <section className='flex flex-col gap-3' data-testid={testId}>
    <div className='flex items-center justify-between gap-3'>
      <h2 className='text-textPrimary text-lg font-bold'>{title}</h2>
      {action}
    </div>
    {children}
  </section>
)

/** One row of a Field list: a large touch target that opens the record. */
export const FieldListLink = ({
  href,
  title,
  detail,
  badge,
  tone = 'default',
  ...rest
}: {
  href: string
  title: ReactNode
  detail?: ReactNode
  badge?: ReactNode
  tone?: 'default' | 'danger' | 'warning'
} & Record<`data-${string}`, string | number | boolean | undefined>) => (
  <Link
    href={href}
    className={
      'flex min-h-16 items-center gap-3 rounded-lg border p-3 ' +
      (tone === 'danger' ? 'border-red-600 bg-red-50 dark:bg-red-950/30' : tone === 'warning' ? 'border-amber-500 bg-amber-50 dark:bg-amber-950/30' : 'bg-backgroundPaper border-divider hover:border-primary')
    }
    {...rest}
  >
    <div className='min-w-0 flex-1'>
      <p className='text-textPrimary font-bold leading-tight'>{title}</p>
      {detail ? <p className='text-textSecondary mt-0.5 text-sm'>{detail}</p> : null}
    </div>
    {badge}
    <TbChevronRight className='text-textSecondary shrink-0 text-xl' aria-hidden />
  </Link>
)

/** A plain row, for records the person can see listed but not open. */
export const FieldListRow = ({ title, detail, badge, ...rest }: { title: ReactNode; detail?: ReactNode; badge?: ReactNode } & Record<`data-${string}`, string | number | boolean | undefined>) => (
  <div className='bg-backgroundPaper border-divider flex min-h-16 items-center gap-3 rounded-lg border p-3' {...rest}>
    <div className='min-w-0 flex-1'>
      <p className='text-textPrimary font-bold leading-tight'>{title}</p>
      {detail ? <p className='text-textSecondary mt-0.5 text-sm'>{detail}</p> : null}
    </div>
    {badge}
  </div>
)

/** A big action button for a Field screen. */
export const FieldAction = ({ href, label, description, primary = false, ...rest }: { href: string; label: string; description?: string; primary?: boolean } & Record<`data-${string}`, string | undefined>) => (
  <Link
    href={href}
    className={
      'flex min-h-16 flex-col justify-center rounded-lg border p-3 ' +
      (primary ? 'bg-primary border-transparent text-white' : 'bg-backgroundPaper border-divider text-textPrimary hover:border-primary')
    }
    {...rest}
  >
    <span className='font-bold leading-tight'>{label}</span>
    {description ? <span className={'mt-0.5 text-xs ' + (primary ? 'opacity-90' : 'text-textSecondary')}>{description}</span> : null}
  </Link>
)

export const FieldEmpty = ({ children }: { children: ReactNode }) => (
  <p className='bg-backgroundPaper border-divider text-textSecondary rounded-lg border p-4 text-sm'>{children}</p>
)

/** Shown in place of a screen the person may not use, with the reason. */
export const FieldNotAllowed = ({ title, children }: { title: string; children: ReactNode }) => (
  <div className='flex flex-col gap-4' data-testid='field-not-allowed'>
    <FieldScreenHeader title={title} back={{ href: '/field', label: 'Home' }} />
    <FieldEmpty>{children}</FieldEmpty>
  </div>
)
