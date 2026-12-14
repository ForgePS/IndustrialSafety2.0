import type { Metadata } from 'next'
import Link from 'next/link'
import type { IconType } from 'react-icons'
import {
  TbAlertTriangle,
  TbArrowsExchange,
  TbCalendarX,
  TbChecklist,
  TbClipboardCheck,
  TbClockExclamation,
  TbFileCertificate,
  TbLock,
  TbMicroscope,
  TbPlus,
  TbRefresh
} from 'react-icons/tb'
import { Button } from '@repo/ui/components/ui/button'

import { FoodHeader, Pill, RecordLink, Section, Table, Td, fmtTime } from '@/components/food-safety/ui'
import { covers, foodOverview, foodPage } from '@/lib/forgeFoodSafety'
import { describeLimits, frequencyLabel } from '@/lib/forgeFoodSafetyRules'

export const metadata: Metadata = { title: 'Food Safety' }

const DUE_LABEL: Record<string, string> = {
  never: 'Never recorded',
  ok: 'On schedule',
  due_soon: 'Due now',
  overdue: 'Overdue'
}

type Tile = { label: string; value: number; href: string; icon: IconType; tone?: 'danger' | 'warning' | 'muted' }

const TONE = {
  danger: { tile: 'border-l-destructive', value: 'text-destructive', icon: 'bg-destructive/10 text-destructive' },
  warning: { tile: 'border-l-warning', value: 'text-warning', icon: 'bg-warning/10 text-warning' },
  muted: { tile: 'border-l-border', value: 'text-textDisabled', icon: 'bg-textSecondary/10 text-textSecondary' }
}

const TileGroup = ({ title, tiles }: { title: string; tiles: Tile[] }) => (
  <section className='flex flex-col gap-2'>
    <h2 className='text-textSecondary text-xs font-semibold uppercase tracking-wide'>{title}</h2>
    <div className='grid gap-3 sm:grid-cols-2 lg:grid-cols-4'>
      {tiles.map(tile => {
        const tone = TONE[tile.tone || 'muted']
        const Icon = tile.icon

        return (
          <Link
            key={tile.label}
            href={tile.href}
            data-kpi={tile.label}
            data-tone={tile.tone}
            className={
              'bg-card hover:bg-primary/5 flex items-center gap-3 rounded-lg border border-l-4 p-4 shadow-sm transition-colors ' +
              tone.tile
            }
          >
            <span className={'flex size-10 shrink-0 items-center justify-center rounded-full text-xl ' + tone.icon}>
              <Icon aria-hidden />
            </span>
            <span className='flex min-w-0 flex-col'>
              <span className={'text-2xl font-bold leading-tight ' + tone.value}>{tile.value}</span>
              <span className='text-textSecondary text-sm'>{tile.label}</span>
            </span>
          </Link>
        )
      })}
    </div>
  </section>
)

/** Slice 16: Food Safety overview. Every number is counted from the records in the person's scope. */
const FoodSafetyPage = async () => {
  const { organizationId, rights, timeZone } = await foodPage()
  const overview = await foodOverview(organizationId, rights)

  // Same tones as the home dashboard's attention tiles: red when something needs action now,
  // amber when it is waiting on someone's review, muted when there is nothing to do.
  const act: Tile[] = [
    { label: 'Monitoring overdue', value: overview.monitoringOverdue, href: '/food-safety/monitoring', icon: TbClockExclamation },
    { label: 'Open deviations', value: overview.openDeviations, href: '/food-safety/deviations', icon: TbAlertTriangle },
    { label: 'Lots on hold', value: overview.lotsOnHold, href: '/food-safety/lots?status=on_hold', icon: TbLock },
    {
      label: 'Records past review deadline',
      value: overview.overdueReview,
      href: '/food-safety/monitoring#review',
      icon: TbCalendarX
    },
    { label: 'Program tasks overdue', value: overview.tasksOverdue, href: '/food-safety/programs', icon: TbChecklist },
    {
      label: 'Environmental positives (30 days)',
      value: overview.empPositive,
      href: '/food-safety/programs',
      icon: TbMicroscope
    },
    { label: 'Plans due for reanalysis', value: overview.reanalysisDue, href: '/food-safety/plans', icon: TbRefresh }
  ].map(tile => ({ ...tile, tone: tile.value > 0 ? 'danger' : 'muted' }))

  const waiting: Tile[] = [
    {
      label: 'Records awaiting review',
      value: overview.unreviewed,
      href: '/food-safety/monitoring#review',
      icon: TbClipboardCheck
    },
    { label: 'Plans awaiting approval', value: overview.plansInReview, href: '/food-safety/plans', icon: TbFileCertificate },
    {
      label: 'Changes awaiting review',
      value: overview.changesPending,
      href: '/food-safety/changes?status=submitted',
      icon: TbArrowsExchange
    }
  ].map(tile => ({ ...tile, tone: tile.value > 0 ? 'warning' : 'muted' }))

  // Monitoring shows its record form only for controls on approved plans in the person's record scope;
  // offer the shortcut only when that form will be there.
  const canRecord = overview.board.some((row: any) => covers(rights.record, row.plan?.location_id))

  const attention = overview.board
    .filter((row: any) => row.due !== 'ok')
    .sort((a: any, b: any) => (a.due === 'overdue' ? -1 : 1) - (b.due === 'overdue' ? -1 : 1))

  return (
    <div className='flex flex-col gap-6'>
      <FoodHeader
        title='Food Safety'
        description='Food safety plans under FSMA preventive controls with HACCP critical control points, monitoring and deviations, verification, lot traceability and recalls, prerequisite programs, suppliers and change control.'
        current='overview'
        rights={rights}
        actions={
          canRecord ? (
            <Button asChild>
              <Link href='/food-safety/monitoring#record'>
                <TbPlus aria-hidden />
                Record a reading
              </Link>
            </Button>
          ) : null
        }
      />
      <div className='flex flex-col gap-4' data-food-kpis>
        <TileGroup title='Act now' tiles={act} />
        <TileGroup title='Awaiting review' tiles={waiting} />
      </div>
      <Section title='Controls needing a reading' name='attention'>
        {attention.length ? (
          <Table
            head={['Control', 'Plan', 'Location', 'Limits', 'Frequency', 'Last reading', 'Status']}
            name='attention'
          >
            {attention.slice(0, 25).map((row: any) => (
              <tr key={row.id} className='border-b last:border-0' data-control={row.code}>
                <Td>
                  <strong>{row.code}</strong> {row.name}
                </Td>
                <Td>
                  <RecordLink href={'/food-safety/plans/' + row.plan_id}>{row.plan?.plan_number}</RecordLink>
                </Td>
                <Td>{row.plan?.locations?.name}</Td>
                <Td>{describeLimits(row)}</Td>
                <Td>{frequencyLabel(row.frequency_minutes)}</Td>
                <Td>{fmtTime(row.last?.recorded_at, timeZone)}</Td>
                <Td>
                  <Pill status={row.due} label={DUE_LABEL[row.due]} />
                </Td>
              </tr>
            ))}
          </Table>
        ) : (
          <p className='text-textSecondary text-sm'>
            {overview.board.length
              ? 'Every control is on schedule.'
              : 'No approved food safety plan yet. Start with a plan.'}
          </p>
        )}
      </Section>
    </div>
  )
}

export default FoodSafetyPage
