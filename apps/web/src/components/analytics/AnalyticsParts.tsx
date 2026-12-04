import Link from 'next/link'

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@repo/ui/components/ui/card'
import { cn } from '@repo/ui/lib/utils'

import type { ScoreRow } from '@/lib/forgeAnalytics'
import { monthLabel } from '@/lib/forgeDashboardRules'

/**
 * Port slice 27: pieces of the Analytics pages. Server components (no state), so they print and render without
 * JavaScript. Each chart carries its numbers as text too: a visually hidden table for screen readers, and the count on
 * each bar.
 */

export const GRADE_TONE: Record<string, string> = {
  A: 'text-success',
  B: 'text-success',
  C: 'text-warning',
  D: 'text-warning',
  F: 'text-destructive'
}

const BAR_TONE = {
  primary: 'bg-primary',
  danger: 'bg-destructive',
  warning: 'bg-warning',
  success: 'bg-success'
} as const

export type BarTone = keyof typeof BAR_TONE

/** Monthly counts as vertical bars, zero months included. */
export const MonthBars = ({ title, description, series, tone = 'primary', testId }: { title: string; description?: string; series: { month: string; count: number }[]; tone?: BarTone; testId?: string }) => {
  const max = Math.max(1, ...series.map(item => item.count))
  const total = series.reduce((sum, item) => sum + item.count, 0)

  return (
    <Card className='break-inside-avoid' data-testid={testId}>
      <CardHeader className='pb-2'>
        <CardTitle className='text-base'>{title}</CardTitle>
        <CardDescription>{description || `${total} in ${series.length} months`}</CardDescription>
      </CardHeader>
      <CardContent>
        <div className='flex h-36 items-end gap-1' aria-hidden='true'>
          {series.map(item => (
            <div key={item.month} className='flex h-full min-w-0 flex-1 flex-col items-center justify-end gap-1'>
              <span className='text-textSecondary text-[10px] leading-none'>{item.count || ''}</span>
              <div className={cn('w-full max-w-8 rounded-t', BAR_TONE[tone], item.count ? '' : 'opacity-0')} style={{ height: `${(item.count / max) * 100}%`, minHeight: item.count ? 2 : 0 }} />
            </div>
          ))}
        </div>
        <div className='mt-1 flex gap-1' aria-hidden='true'>
          {series.map(item => (
            <span key={item.month} className='text-textSecondary min-w-0 flex-1 truncate text-center text-[10px]'>
              {monthLabel(item.month)}
            </span>
          ))}
        </div>
        <table className='sr-only'>
          <caption>{title}</caption>
          <thead>
            <tr>
              <th scope='col'>Month</th>
              <th scope='col'>Count</th>
            </tr>
          </thead>
          <tbody>
            {series.map(item => (
              <tr key={item.month}>
                <th scope='row'>{item.month}</th>
                <td>{item.count}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </CardContent>
    </Card>
  )
}

/** Counts as labelled horizontal bars, largest first; each row links on when it has a link. */
export const BarList = ({ title, description, items, empty = 'Nothing in this period.', testId }: { title: string; description?: string; items: { label: string; count: number; href?: string }[]; empty?: string; testId?: string }) => {
  const max = Math.max(1, ...items.map(item => item.count))

  return (
    <Card className='break-inside-avoid' data-testid={testId}>
      <CardHeader className='pb-2'>
        <CardTitle className='text-base'>{title}</CardTitle>
        {description ? <CardDescription>{description}</CardDescription> : null}
      </CardHeader>
      <CardContent>
        {items.length ? (
          <ul className='flex flex-col gap-2'>
            {items.map(item => {
              const label = (
                <span className='flex items-center justify-between gap-2 text-sm'>
                  <span className='text-textPrimary min-w-0 truncate'>{item.label}</span>
                  <span className='text-textPrimary font-medium tabular-nums'>{item.count}</span>
                </span>
              )

              return (
                <li key={item.label} data-bar={item.label}>
                  {item.href ? (
                    <Link href={item.href} className='hover:text-primary block'>
                      {label}
                    </Link>
                  ) : (
                    label
                  )}
                  <div className='bg-muted mt-1 h-1.5 rounded'>
                    <div className='bg-primary h-1.5 rounded' style={{ width: `${(item.count / max) * 100}%` }} />
                  </div>
                </li>
              )
            })}
          </ul>
        ) : (
          <p className='text-textSecondary text-sm'>{empty}</p>
        )}
      </CardContent>
    </Card>
  )
}

/** Department or location scores, lowest first (1.0's Department Scores table). */
export const ScoreTable = ({ title, description, rows, testId }: { title: string; description?: string; rows: ScoreRow[]; testId?: string }) => (
  <Card className='break-inside-avoid' data-testid={testId}>
    <CardHeader className='pb-2'>
      <CardTitle className='text-base'>{title}</CardTitle>
      {description ? <CardDescription>{description}</CardDescription> : null}
    </CardHeader>
    <CardContent>
      {rows.length ? (
        <div className='overflow-x-auto'>
          <table className='w-full min-w-[640px] text-sm'>
            <thead>
              <tr className='text-textSecondary border-b text-left text-xs'>
                <th scope='col' className='py-2 pr-3 font-medium'>
                  Name
                </th>
                <th scope='col' className='px-2 py-2 text-right font-medium'>
                  People
                </th>
                <th scope='col' className='px-2 py-2 text-right font-medium'>
                  Incidents (open)
                </th>
                <th scope='col' className='px-2 py-2 text-right font-medium'>
                  Inspections
                </th>
                <th scope='col' className='px-2 py-2 text-right font-medium'>
                  Training
                </th>
                <th scope='col' className='px-2 py-2 text-right font-medium'>
                  Unsafe / positive
                </th>
                <th scope='col' className='px-2 py-2 text-right font-medium'>
                  Observation points
                </th>
                <th scope='col' className='py-2 pl-2 text-right font-medium'>
                  Score
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map(row => (
                <tr key={row.key} className='border-b last:border-0' data-score-row={row.label}>
                  <th scope='row' className='text-textPrimary py-2 pr-3 text-left font-medium'>
                    {row.label}
                  </th>
                  <td className='px-2 py-2 text-right tabular-nums'>{row.people ?? '—'}</td>
                  <td className='px-2 py-2 text-right tabular-nums'>
                    {row.incidents} ({row.openIncidents})
                  </td>
                  <td className='px-2 py-2 text-right tabular-nums'>{row.inspections}</td>
                  <td className='px-2 py-2 text-right tabular-nums'>{row.training}</td>
                  <td className='px-2 py-2 text-right tabular-nums'>
                    {row.unsafe} / {row.positive}
                  </td>
                  <td className='px-2 py-2 text-right tabular-nums'>{row.deduction || row.credit ? `−${row.deduction} +${row.credit}` : '—'}</td>
                  <td className='py-2 pl-2 text-right font-semibold tabular-nums'>
                    {row.score} <span className={GRADE_TONE[row.grade]}>{row.grade}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className='text-textSecondary text-sm'>Nothing recorded in this period.</p>
      )}
    </CardContent>
  </Card>
)

export const StatTile = ({ label, value, detail, href, tone, testId }: { label: string; value: string; detail?: string; href?: string; tone?: 'danger' | 'warning' | 'success'; testId?: string }) => {
  const body = (
    <Card className={cn('h-full break-inside-avoid transition-colors', href ? 'group-hover:border-primary' : '')}>
      <CardHeader className='pb-1'>
        <CardDescription>{label}</CardDescription>
      </CardHeader>
      <CardContent>
        <div className={cn('text-3xl font-bold tabular-nums', tone === 'danger' ? 'text-destructive' : tone === 'warning' ? 'text-warning' : tone === 'success' ? 'text-success' : 'text-textPrimary')}>{value}</div>
        {detail ? <div className='text-textSecondary mt-1 text-xs'>{detail}</div> : null}
      </CardContent>
    </Card>
  )

  return href ? (
    <Link href={href} className='group' data-kpi={testId} aria-label={`${label}: ${value}${detail ? `, ${detail}` : ''}`}>
      {body}
    </Link>
  ) : (
    <div data-kpi={testId}>{body}</div>
  )
}
