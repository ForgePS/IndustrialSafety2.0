import { Badge } from '@repo/ui/components/ui/badge'

import type { DueStanding } from '@/lib/forgeChemicalRules'
import {
  CHEMICAL_STATUS_LABELS,
  chemicalStatusTone,
  CONTAINER_STATUS_LABELS,
  DUE_LABELS,
  EXPOSURE_RESULT_LABELS,
  exposureResult,
  formatDate,
  PICTOGRAMS,
  SIGNAL_WORDS
} from '@/lib/forgeChemicalRules'

/** Port slice 22: status, signal word, GHS pictogram and NFPA 704 marks for chemicals. No copyrighted artwork: plain shapes with the GHS code. */

export const ChemicalStatusBadge = ({ status }: { status: string }) => (
  <Badge size='sm' variant={status === 'approved' ? 'tonalSuccess' : chemicalStatusTone(status)} data-chemical-status={status}>
    {CHEMICAL_STATUS_LABELS[status] || status}
  </Badge>
)

export const ContainerStatusBadge = ({ status }: { status: string }) => (
  <Badge size='sm' variant={status === 'in_use' ? 'tonalSuccess' : 'outline'} data-container-status={status}>
    {CONTAINER_STATUS_LABELS[status] || status}
  </Badge>
)

export const SignalWordBadge = ({ word }: { word: string }) =>
  word === 'none' ? (
    <span className='text-textSecondary text-xs' data-signal-word='none'>
      No signal word
    </span>
  ) : (
    <Badge size='sm' variant={word === 'danger' ? 'destructive' : 'secondary'} className='font-bold uppercase' data-signal-word={word}>
      {SIGNAL_WORDS[word] || word}
    </Badge>
  )

const dueVariant = (standing: DueStanding) => (standing === 'current' ? 'tonalSuccess' : standing === 'due_soon' ? 'secondary' : standing === 'overdue' ? 'destructive' : 'outline')

export const DueBadge = ({ standing, dueOn, label }: { standing: DueStanding; dueOn: string | null; label?: string }) => (
  <Badge size='sm' variant={dueVariant(standing)} data-due-standing={standing}>
    {label ? label + ': ' : ''}
    {DUE_LABELS[standing]}
    {dueOn ? ` · due ${formatDate(dueOn)}` : ''}
  </Badge>
)

export const ExposureBadge = ({ result, limit }: { result: number; limit: number }) => {
  const kind = exposureResult(result, limit)

  return (
    <Badge size='sm' variant={kind === 'over_limit' ? 'destructive' : kind === 'action_level' ? 'secondary' : 'tonalSuccess'} data-exposure-result={kind}>
      {EXPOSURE_RESULT_LABELS[kind]}
    </Badge>
  )
}

/** A GHS pictogram as a red-bordered diamond with its code, labeled with the symbol name. */
export const Pictogram = ({ pictogram, size = 44, showLabel = true }: { pictogram: string; size?: number; showLabel?: boolean }) => {
  const info = PICTOGRAMS[pictogram]

  if (!info) return null

  return (
    <span className='inline-flex flex-col items-center gap-0.5 text-center' data-pictogram={pictogram} title={`${info.code}: ${info.label}`}>
      <svg width={size} height={size} viewBox='0 0 100 100' role='img' aria-label={`${info.code} ${info.label}`}>
        <polygon points='50,4 96,50 50,96 4,50' fill='#fff' stroke='#dc2626' strokeWidth='8' strokeLinejoin='miter' />
        <text x='50' y='57' textAnchor='middle' fontSize='20' fontWeight='700' fill='#111827' fontFamily='Arial, Helvetica, sans-serif'>
          {info.code}
        </text>
      </svg>
      {showLabel ? <span className='max-w-20 text-[10px] leading-tight'>{info.label}</span> : null}
    </span>
  )
}

export const Pictograms = ({ pictograms, size, showLabel }: { pictograms: string[]; size?: number; showLabel?: boolean }) =>
  pictograms.length ? (
    <span className='flex flex-wrap gap-2' data-pictograms>
      {pictograms.map(pictogram => (
        <Pictogram key={pictogram} pictogram={pictogram} size={size} showLabel={showLabel} />
      ))}
    </span>
  ) : (
    <span className='text-textSecondary text-xs'>No pictograms</span>
  )

/** NFPA 704 diamond: health (blue, left), flammability (red, top), instability (yellow, right), special (white, bottom). */
export const NfpaDiamond = ({
  health,
  flammability,
  instability,
  special,
  size = 96
}: {
  health: number | null
  flammability: number | null
  instability: number | null
  special: string | null
  size?: number
}) => {
  if (health === null && flammability === null && instability === null) return <span className='text-textSecondary text-xs'>Not rated</span>

  const cell = (x: number, y: number, fill: string, value: string, textFill = '#111827') => (
    <g>
      <polygon points={`${x},${y - 25} ${x + 25},${y} ${x},${y + 25} ${x - 25},${y}`} fill={fill} stroke='#111827' strokeWidth='1.5' />
      <text x={x} y={y + (value.length > 1 ? 5 : 8)} textAnchor='middle' fontSize={value.length > 1 ? 14 : 22} fontWeight='700' fill={textFill} fontFamily='Arial, Helvetica, sans-serif'>
        {value}
      </text>
    </g>
  )

  return (
    <svg
      width={size}
      height={size}
      viewBox='0 0 100 100'
      role='img'
      aria-label={`NFPA 704: health ${health ?? '-'}, flammability ${flammability ?? '-'}, instability ${instability ?? '-'}${special ? ', special ' + special : ''}`}
      data-nfpa={`${health ?? ''}-${flammability ?? ''}-${instability ?? ''}-${special ?? ''}`}
    >
      {cell(50, 25, '#dc2626', String(flammability ?? ''), '#fff')}
      {cell(25, 50, '#2563eb', String(health ?? ''), '#fff')}
      {cell(75, 50, '#facc15', String(instability ?? ''))}
      {cell(50, 75, '#ffffff', special || '')}
    </svg>
  )
}
