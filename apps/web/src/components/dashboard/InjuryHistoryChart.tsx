'use client'

import { useMemo, useState, type PointerEvent } from 'react'

import Link from 'next/link'

import { CardDescription, CardTitle } from '@repo/ui/components/ui/card'
import { cn } from '@repo/ui/lib/utils'

import type { InjuryHistorySeries, InjuryHistoryYear } from '@/lib/forgeDashboardRules'

/** Injury History graph (port of 1.0 InjuryHistoryCard): month by month, one smooth line per year. */

const SERIES: Array<{ key: InjuryHistorySeries; label: string }> = [
  { key: 'injuries', label: 'Injuries' },
  { key: 'lostTimeCases', label: 'Lost-time cases' }
]

const RANGES = [3, 5, 10] as const

type Range = (typeof RANGES)[number]

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']

const WIDTH = 640
const HEIGHT = 240
const PAD = { top: 14, right: 16, bottom: 28, left: 36 }
const PLOT_W = WIDTH - PAD.left - PAD.right
const PLOT_H = HEIGHT - PAD.top - PAD.bottom
const BASELINE = PAD.top + PLOT_H

/** This year navy, last year amber, older years grey context (1.0's is-current / is-previous / is-older), stepped for the dark surface. */
const COLOR_VARS =
  '[--history-current:#1f3a5f] [--history-previous:#f5a400] [--history-older:#a1acb8] ' +
  'dark:[--history-current:#8fb3ea] dark:[--history-previous:#e0a100] dark:[--history-older:#6f7a86]'

type Tier = 'current' | 'previous' | 'older'

const TIER: Record<Tier, { color: string; width: number; opacity: number }> = {
  current: { color: 'var(--history-current)', width: 3, opacity: 1 },
  previous: { color: 'var(--history-previous)', width: 2.25, opacity: 1 },
  older: { color: 'var(--history-older)', width: 1.5, opacity: 0.7 }
}

const tierOf = (year: number, currentYear: number): Tier => (year === currentYear ? 'current' : year === currentYear - 1 ? 'previous' : 'older')

/** Monotone cubic (Fritsch–Carlson): smooth, and never overshoots the data, so zero months stay on the baseline. */
const monotonePath = (points: Array<{ x: number; y: number }>) => {
  const n = points.length

  if (!n) return ''
  if (n < 3) return points.map((point, index) => `${index ? 'L' : 'M'} ${point.x} ${point.y}`).join(' ')

  const dx: number[] = []
  const slope: number[] = []

  for (let i = 0; i < n - 1; i++) {
    dx.push(points[i + 1].x - points[i].x)
    slope.push((points[i + 1].y - points[i].y) / dx[i])
  }

  const m = [slope[0]]

  for (let i = 1; i < n - 1; i++) {
    const a = slope[i - 1]
    const b = slope[i]

    m.push(a * b <= 0 ? 0 : (3 * (dx[i - 1] + dx[i])) / ((2 * dx[i] + dx[i - 1]) / a + (dx[i] + 2 * dx[i - 1]) / b))
  }

  m.push(slope[n - 2])

  let d = `M ${points[0].x} ${points[0].y}`

  for (let i = 0; i < n - 1; i++) {
    const p = points[i]
    const q = points[i + 1]
    const h = dx[i] / 3

    d += ` C ${p.x + h} ${p.y + m[i] * h} ${q.x - h} ${q.y - m[i + 1] * h} ${q.x} ${q.y}`
  }

  return d
}

/** Round ticks from 0 to a little above max, about four steps. */
const niceTicks = (max: number) => {
  const raw = Math.max(1, max) / 4
  const mag = 10 ** Math.floor(Math.log10(raw))
  const n = raw / mag
  const step = Math.max(1, (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * mag)
  const top = Math.max(step, Math.ceil(Math.max(1, max) / step) * step)
  const ticks: number[] = []

  for (let value = 0; value <= top; value += step) ticks.push(value)

  return ticks
}

const xAt = (month: number) => PAD.left + (month / 11) * PLOT_W

const Toggle = <T extends string | number>({ label, options, value, onChange }: { label: string; options: Array<{ key: T; label: string }>; value: T; onChange: (value: T) => void }) => (
  <div className='border-border flex overflow-hidden rounded-md border text-xs' role='group' aria-label={label}>
    {options.map(option => (
      <button
        key={option.key}
        type='button'
        aria-pressed={option.key === value}
        className={cn('border-border px-3 py-1.5 font-medium [&:not(:first-child)]:border-l', option.key === value ? 'bg-primary text-primary-foreground' : 'text-textSecondary hover:bg-primary/5')}
        onClick={() => onChange(option.key)}
      >
        {option.label}
      </button>
    ))}
  </div>
)

const InjuryHistoryChart = ({
  years,
  todayIso,
  hasOsha
}: {

  /** Oldest first, the last 10 years, every year present. */
  years: InjuryHistoryYear[]
  todayIso: string
  hasOsha: boolean
}) => {
  const currentYear = Number(todayIso.slice(0, 4))
  const currentMonth = Number(todayIso.slice(5, 7)) - 1
  const [series, setSeries] = useState<InjuryHistorySeries>('injuries')
  const [range, setRange] = useState<Range>(3)
  const [activeMonth, setActiveMonth] = useState<number | null>(null)
  const seriesLabel = SERIES.find(item => item.key === series)!.label

  const shown = useMemo(() => years.filter(year => year.year > currentYear - range && year.year <= currentYear), [years, currentYear, range])
  const monthsFor = (year: InjuryHistoryYear) => (year.year === currentYear ? year.months.slice(0, currentMonth + 1) : year.months)

  const ticks = niceTicks(Math.max(0, ...shown.flatMap(year => monthsFor(year).map(month => month[series]))))
  const top = ticks[ticks.length - 1]
  const yAt = (value: number) => BASELINE - (value / top) * PLOT_H

  // Oldest first, so the current year draws on top.
  const lines = shown.map(year => {
    const points = monthsFor(year).map((month, index) => ({ x: xAt(index), y: yAt(month[series]) }))

    return { year: year.year, tier: tierOf(year.year, currentYear), points, path: monotonePath(points) }
  })

  const newestFirst = [...shown].reverse()
  const empty = years.every(year => year.injuries === 0 && year.lostTimeCases === 0)

  const onMove = (event: PointerEvent<SVGSVGElement>) => {
    const rect = event.currentTarget.getBoundingClientRect()
    const x = ((event.clientX - rect.left) / rect.width) * WIDTH

    setActiveMonth(Math.min(11, Math.max(0, Math.round(((x - PAD.left) / PLOT_W) * 11))))
  }

  const activeX = activeMonth === null ? 0 : xAt(activeMonth)
  const tooltipRight = activeX < WIDTH / 2

  return (
    <div className={cn('flex flex-col gap-3', COLOR_VARS)} data-testid='injury-history-chart' data-series={series} data-range={range}>
      <div className='flex flex-wrap items-start justify-between gap-2'>
        <div>
          <CardTitle>Injury History</CardTitle>
          <CardDescription className='mt-1.5'>{seriesLabel} by month, one line per year</CardDescription>
        </div>
        {hasOsha ? (
          <Link href='/osha/log' className='text-primary text-sm font-semibold'>
            View OSHA log →
          </Link>
        ) : null}
      </div>

      {empty ? (
        <p className='text-textSecondary text-sm'>No injuries or OSHA cases recorded yet.</p>
      ) : (
        <>
          <div className='flex flex-wrap items-center gap-2'>
            {hasOsha ? <Toggle label='What to show' options={SERIES} value={series} onChange={setSeries} /> : null}
            <Toggle label='Years shown' options={RANGES.map(item => ({ key: item, label: `${item} yrs` }))} value={range} onChange={setRange} />
          </div>

          <ul className='flex flex-wrap items-center gap-x-4 gap-y-1 text-xs' data-testid='injury-history-legend'>
            {newestFirst.map(year => (
              <li key={year.year} className='flex items-center gap-1.5' data-history-legend={year.year}>
                <span className='size-2.5 rounded-full' style={{ background: TIER[tierOf(year.year, currentYear)].color }} aria-hidden />
                <span className='text-textPrimary'>{year.year === currentYear ? `${year.year} YTD` : year.year}</span>
                <span className='text-textSecondary'>({year[series]})</span>
              </li>
            ))}
          </ul>

          <div className='relative'>
            <svg
              viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
              className='block h-auto min-h-48 w-full cursor-crosshair touch-none'
              role='img'
              aria-label={`${seriesLabel} by month for each year: ${newestFirst.map(year => `${year.year} ${year[series]}`).join(', ')}`}
              onPointerMove={onMove}
              onPointerDown={onMove}
              onPointerLeave={() => setActiveMonth(null)}
            >
              {ticks.map(tick => (
                <g key={tick}>
                  <line
                    x1={PAD.left}
                    x2={WIDTH - PAD.right}
                    y1={yAt(tick)}
                    y2={yAt(tick)}
                    className={cn('stroke-current', tick === 0 ? 'opacity-30' : 'opacity-15')}
                    strokeDasharray={tick === 0 ? undefined : '4 4'}
                  />
                  <text x={PAD.left - 10} y={yAt(tick)} textAnchor='end' dominantBaseline='middle' className='fill-current text-[11px] opacity-50'>
                    {tick}
                  </text>
                </g>
              ))}

              {activeMonth !== null ? <line x1={activeX} x2={activeX} y1={PAD.top} y2={BASELINE} className='pointer-events-none stroke-current opacity-35' strokeDasharray='4 4' /> : null}

              {lines.map(line => {
                const style = TIER[line.tier]
                const last = line.points[line.points.length - 1]

                return (
                  <g key={line.year} data-history-line={line.year} data-history-tier={line.tier}>
                    <path d={line.path} fill='none' stroke={style.color} strokeWidth={style.width} strokeOpacity={style.opacity} strokeLinecap='round' strokeLinejoin='round' />
                    {activeMonth !== null && line.points[activeMonth] ? (
                      <circle cx={line.points[activeMonth].x} cy={line.points[activeMonth].y} r={4.5} fill={style.color} className='stroke-card' strokeWidth={2} />
                    ) : null}
                    {activeMonth === null && line.tier === 'current' && last ? <circle cx={last.x} cy={last.y} r={4.5} fill={style.color} data-history-last /> : null}
                  </g>
                )
              })}

              {MONTHS.map((label, index) => (
                <text
                  key={label}
                  x={xAt(index)}
                  y={HEIGHT - 8}
                  textAnchor={index === 0 ? 'start' : index === 11 ? 'end' : 'middle'}
                  className={cn('fill-current text-[11px]', activeMonth === index ? 'font-semibold' : 'opacity-50')}
                >
                  {label}
                </text>
              ))}
            </svg>

            {activeMonth !== null ? (
              <div
                role='tooltip'
                data-testid='injury-history-tooltip'
                className='bg-card border-border pointer-events-none absolute top-0 z-10 min-w-40 rounded-md border px-3 py-2 text-xs shadow-md'
                style={{ left: `${((activeX + (tooltipRight ? 12 : -12)) / WIDTH) * 100}%`, transform: tooltipRight ? 'none' : 'translateX(-100%)' }}
              >
                <div className='border-border mb-1 border-b pb-1 font-semibold'>
                  {MONTH_NAMES[activeMonth]} · {seriesLabel}
                </div>
                {newestFirst.map(year => {
                  const notYet = year.year === currentYear && activeMonth > currentMonth
                  const month = year.months[activeMonth]

                  return (
                    <div key={year.year} className='flex items-center gap-2'>
                      <span className='size-2 rounded-full' style={{ background: TIER[tierOf(year.year, currentYear)].color }} aria-hidden />
                      <span>{year.year}</span>
                      <span className='ml-auto font-semibold'>
                        {notYet ? '—' : month[series]}
                        {!notYet && series === 'lostTimeCases' && month.daysAway > 0 ? <span className='text-textSecondary font-normal'> ({month.daysAway} days away)</span> : null}
                      </span>
                    </div>
                  )
                })}
              </div>
            ) : null}
          </div>

          <table className='sr-only'>
            <caption>{seriesLabel} by month for each year</caption>
            <thead>
              <tr>
                <th scope='col'>Month</th>
                {shown.map(year => (
                  <th key={year.year} scope='col'>
                    {year.year}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {MONTH_NAMES.map((name, index) => (
                <tr key={name}>
                  <th scope='row'>{name}</th>
                  {shown.map(year => (
                    <td key={year.year}>{year.year === currentYear && index > currentMonth ? '' : year.months[index][series]}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </div>
  )
}

export default InjuryHistoryChart
