import type { ReactNode } from 'react'

import Link from 'next/link'
import { Card } from '@repo/ui/components/ui/card'

import type { HrRights, StaffRight } from '@/lib/forgeHr'

/** Slice 49: the look every Human Resources page shares: header, tabs, tiles, panels, people and status pills. */

export type Tone = 'violet' | 'blue' | 'green' | 'amber' | 'red' | 'slate'

const PILL: Record<Tone, string> = {
  violet: 'bg-primary/15 text-primary',
  blue: 'bg-sky-100 text-sky-800 dark:bg-sky-900/40 dark:text-sky-200',
  green: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200',
  amber: 'bg-amber-100 text-amber-900 dark:bg-amber-900/40 dark:text-amber-200',
  red: 'bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-200',
  slate: 'bg-neutral/15 text-textSecondary'
}

export const toneClass = (tone: string) => PILL[tone as Tone] || PILL.slate

export const Pill = ({ tone = 'slate', children }: { tone?: Tone | string; children: ReactNode }) => (
  <span
    className={
      'inline-flex items-center whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-medium ' + toneClass(tone)
    }
  >
    {children}
  </span>
)

const TABS: { key: string; label: string; href: string; needs: StaffRight[] }[] = [
  { key: 'home', label: 'Overview', href: '/hr', needs: ['view'] },
  { key: 'people', label: 'People', href: '/hr/people', needs: ['view'] },
  { key: 'hiring', label: 'Hiring', href: '/hr/hiring', needs: ['hiring'] },
  { key: 'onboarding', label: 'Onboarding', href: '/hr/onboarding', needs: ['view', 'manage'] },
  { key: 'time-off', label: 'Time off', href: '/hr/time-off', needs: ['timeOff'] },
  { key: 'attendance', label: 'Attendance', href: '/hr/attendance', needs: ['timeOff'] },
  { key: 'reviews', label: 'Reviews', href: '/hr/reviews', needs: ['performance'] },
  { key: 'cases', label: 'Cases', href: '/hr/cases', needs: ['cases'] },
  { key: 'pay', label: 'Pay & benefits', href: '/hr/pay', needs: ['payView'] },
  { key: 'payroll', label: 'Payroll', href: '/hr/payroll', needs: ['payView'] },
  { key: 'reports', label: 'Reports', href: '/hr/reports', needs: ['view'] },
  { key: 'settings', label: 'Settings', href: '/hr/settings', needs: ['manage', 'timeOff', 'performance'] }
]

const TabBar = ({
  label,
  tabs,
  active
}: {
  label: string
  tabs: { key: string; label: string; href: string; count?: number }[]
  active: string
}) => (
  <nav aria-label={label} className='-mx-1 overflow-x-auto border-b px-1 print:hidden'>
    <div className='flex w-max gap-1'>
      {tabs.map(tab => (
        <Link
          key={tab.key}
          href={tab.href}
          aria-current={active === tab.key ? 'page' : undefined}
          className={
            '-mb-px flex items-center gap-2 whitespace-nowrap border-b-2 px-3 py-2.5 text-sm font-medium transition-colors ' +
            (active === tab.key
              ? 'border-primary text-primary'
              : 'text-textSecondary hover:text-textPrimary border-transparent')
          }
        >
          {tab.label}
          {tab.count ? (
            <span className='bg-primary/15 text-primary rounded-full px-1.5 text-xs'>{tab.count}</span>
          ) : null}
        </Link>
      ))}
    </div>
  </nav>
)

export const HrTabs = ({ rights, active }: { rights: HrRights; active: string }) => (
  <TabBar label='Human Resources' tabs={TABS.filter(tab => tab.needs.some(need => rights[need]))} active={active} />
)

export const SubTabs = TabBar

export const HrHeader = ({
  eyebrow,
  back,
  title,
  description,
  children
}: {
  eyebrow?: string
  back?: { href: string; label: string }
  title: ReactNode
  description?: ReactNode
  children?: ReactNode
}) => (
  <div className='flex flex-wrap items-end justify-between gap-4'>
    <div className='min-w-0'>
      {back ? (
        <Link href={back.href} className='text-primary text-sm font-medium hover:underline'>
          ← {back.label}
        </Link>
      ) : eyebrow ? (
        <p className='text-primary text-sm font-semibold uppercase tracking-wide'>{eyebrow}</p>
      ) : null}
      <h1 className='text-textPrimary mt-1 text-3xl font-bold'>{title}</h1>
      {description ? <div className='text-textSecondary mt-2 max-w-3xl'>{description}</div> : null}
    </div>
    {children ? <div className='flex flex-wrap items-center gap-2 print:hidden'>{children}</div> : null}
  </div>
)

const STAT: Record<Tone, string> = {
  violet: 'text-primary',
  blue: 'text-sky-700 dark:text-sky-300',
  green: 'text-emerald-700 dark:text-emerald-300',
  amber: 'text-amber-700 dark:text-amber-300',
  red: 'text-destructive',
  slate: 'text-textPrimary'
}

export const Stat = ({
  label,
  value,
  detail,
  tone = 'slate',
  icon,
  href
}: {
  label: string
  value: ReactNode
  detail?: ReactNode
  tone?: Tone
  icon?: ReactNode
  href?: string
}) => {
  const body = (
    <Card
      className={'flex h-full items-start gap-4 p-5 ' + (href ? 'transition-shadow hover:shadow-lg' : '')}
      data-stat={label}
    >
      {icon ? (
        <span className={'flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-2xl ' + PILL[tone]}>
          {icon}
        </span>
      ) : null}
      <span className='min-w-0'>
        <span className='text-textSecondary block text-sm'>{label}</span>
        <span className={'mt-1 block text-2xl font-bold ' + STAT[tone]}>{value}</span>
        {detail ? <span className='text-textSecondary mt-0.5 block text-xs'>{detail}</span> : null}
      </span>
    </Card>
  )

  return href ? (
    <Link href={href} className='focus-visible:outline-primary block rounded-lg'>
      {body}
    </Link>
  ) : (
    body
  )
}

export const StatRow = ({ children }: { children: ReactNode }) => (
  <div className='grid gap-4 sm:grid-cols-2 xl:grid-cols-4'>{children}</div>
)

export const Panel = ({
  title,
  description,
  action,
  children,
  flush = false,
  id
}: {
  title: ReactNode
  description?: ReactNode
  action?: ReactNode
  children: ReactNode

  /** Content runs edge to edge (tables and row lists). */
  flush?: boolean
  id?: string
}) => (
  <Card className='overflow-hidden' id={id} data-panel={typeof title === 'string' ? title : undefined}>
    <div className='flex flex-wrap items-start justify-between gap-3 p-5 pb-4'>
      <div className='min-w-0'>
        <h2 className='text-lg font-semibold'>{title}</h2>
        {description ? <p className='text-textSecondary mt-1 max-w-3xl text-sm'>{description}</p> : null}
      </div>
      {action ? <div className='flex flex-wrap gap-2'>{action}</div> : null}
    </div>
    <div className={flush ? 'border-t' : 'px-5 pb-5'}>{children}</div>
  </Card>
)

export const Empty = ({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) => (
  <div className='flex flex-col items-center gap-2 px-6 py-10 text-center'>
    <p className='font-medium'>{title}</p>
    {children ? <p className='text-textSecondary max-w-md text-sm'>{children}</p> : null}
    {action ? <div className='mt-2'>{action}</div> : null}
  </div>
)

const FACES: Tone[] = ['violet', 'blue', 'green', 'amber']

export const Face = ({ name, large = false }: { name: string; large?: boolean }) => {
  const words = name.split(/\s+/).filter(Boolean)
  const initials = ((words[0]?.[0] || '') + (words.length > 1 ? words[words.length - 1]![0] : '')).toUpperCase()
  const tone = FACES[[...name].reduce((sum, letter) => sum + letter.charCodeAt(0), 0) % FACES.length]!

  return (
    <span
      aria-hidden
      className={[
        'flex shrink-0 items-center justify-center rounded-full font-semibold',
        large ? 'h-16 w-16 text-xl' : 'h-9 w-9 text-sm',
        PILL[tone]
      ].join(' ')}
    >
      {initials}
    </span>
  )
}

/** A face, a name and a line under it; the name links when there is somewhere to go. */
export const Who = ({ name, detail, href }: { name: string; detail?: ReactNode; href?: string }) => (
  <span className='flex min-w-0 items-center gap-3'>
    <Face name={name} />
    <span className='min-w-0'>
      {href ? (
        <Link href={href} className='hover:text-primary block truncate font-medium hover:underline'>
          {name}
        </Link>
      ) : (
        <span className='block truncate font-medium'>{name}</span>
      )}
      {detail ? <span className='text-textSecondary block text-xs'>{detail}</span> : null}
    </span>
  </span>
)

/** A titled row that isn't a person: a job, a case. */
export const Subject = ({ name, detail, href }: { name: string; detail?: ReactNode; href: string }) => (
  <span className='block min-w-0'>
    <Link href={href} className='hover:text-primary font-medium hover:underline'>
      {name}
    </Link>
    {detail ? <span className='text-textSecondary block text-xs'>{detail}</span> : null}
  </span>
)

export const Rows = ({ children }: { children: ReactNode }) => <ul className='divide-y'>{children}</ul>

export const Row = ({ children, end }: { children: ReactNode; end?: ReactNode }) => (
  <li className='flex flex-wrap items-center justify-between gap-3 px-5 py-3 text-sm'>
    <div className='min-w-0 flex-1 basis-40'>{children}</div>
    {end ? <div className='flex flex-wrap items-center gap-2'>{end}</div> : null}
  </li>
)

export const Meter = ({
  percent,
  tone = 'violet',
  label
}: {
  percent: number
  tone?: 'violet' | 'amber' | 'red' | 'green'
  label: string
}) => (
  <span
    role='progressbar'
    aria-label={label}
    aria-valuenow={percent}
    aria-valuemin={0}
    aria-valuemax={100}
    className='bg-neutral/20 block h-2 w-full overflow-hidden rounded-full'
  >
    <span
      className={
        'block h-full rounded-full ' +
        { violet: 'bg-primary', amber: 'bg-amber-500', red: 'bg-destructive', green: 'bg-emerald-500' }[tone]
      }
      style={{ width: `${Math.min(100, Math.max(0, percent))}%` }}
    />
  </span>
)

export const Facts = ({ items }: { items: [string, ReactNode][] }) => (
  <dl className='grid gap-x-6 gap-y-4 text-sm sm:grid-cols-2'>
    {items.map(([label, value]) => (
      <div key={label} className='min-w-0'>
        <dt className='text-textSecondary text-xs'>{label}</dt>
        <dd className='mt-0.5 break-words font-medium'>
          {value || <span className='text-textSecondary font-normal'>Not entered</span>}
        </dd>
      </div>
    ))}
  </dl>
)

export const Notice = ({ tone = 'amber', children }: { tone?: Tone; children: ReactNode }) => (
  <div role='status' className={'rounded-lg px-4 py-3 text-sm ' + PILL[tone]}>
    {children}
  </div>
)

export const TableBox = ({ children }: { children: ReactNode }) => (
  <div className='relative overflow-x-auto'>
    <table className='[&_thead]:bg-muted/60 w-full text-left text-sm [&_tbody_tr]:border-t [&_td]:px-5 [&_td]:py-3 [&_th]:whitespace-nowrap [&_th]:px-5 [&_th]:py-3 [&_th]:font-semibold'>
      {children}
    </table>
  </div>
)
