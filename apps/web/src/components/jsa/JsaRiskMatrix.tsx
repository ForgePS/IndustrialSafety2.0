'use client'

import { useState } from 'react'

import { Button } from '@repo/ui/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@repo/ui/components/ui/card'

import {
  countHazardsByCell,
  JSA_LIKELIHOOD_LEVELS,
  JSA_SEVERITY_LEVELS,
  RISK_BAND_CLASSES,
  type MatrixCell,
  type RiskPhase
} from '@/lib/forgeJsaRiskRules'

import { RiskBadge } from './JsaBadges'

const PHASES: { key: RiskPhase; label: string }[] = [
  { key: 'initial', label: 'Initial' },
  { key: 'residual', label: 'Provisional residual' },
  { key: 'validated', label: 'Site-validated' }
]

/** The 5 x 5 matrix with this revision's hazards counted in their cells. Unrated hazards are listed, never placed. */
const JsaRiskMatrix = ({ hazards, grid }: { hazards: any[]; grid: MatrixCell[][] }) => {
  const [phase, setPhase] = useState<RiskPhase>('residual')
  const { counts, unrated, highest } = countHazardsByCell(hazards, phase, grid)

  return (
    <Card data-testid='jsa-risk-matrix'>
      <CardHeader>
        <CardTitle>Risk matrix</CardTitle>
        <CardDescription>Likelihood x severity. Each number is how many of this revision&apos;s hazards have that rating.</CardDescription>
      </CardHeader>
      <CardContent className='flex flex-col gap-3'>
        <div className='flex flex-wrap items-center gap-2' role='group' aria-label='Assessment shown'>
          {PHASES.map(item => (
            <Button key={item.key} type='button' size='sm' variant={phase === item.key ? 'default' : 'outline'} aria-pressed={phase === item.key} onClick={() => setPhase(item.key)}>
              {item.label}
            </Button>
          ))}
        </div>
        <div className='flex flex-wrap items-center gap-2 text-sm'>
          <span>Highest:</span>
          <RiskBadge band={highest?.band} score={highest?.score} />
          {unrated ? <span className='font-medium text-red-700'>{unrated} not assessed</span> : null}
        </div>
        <div className='overflow-x-auto'>
          <table className='w-full min-w-[30rem] table-fixed border-separate border-spacing-1 text-center text-xs'>
            <thead>
              <tr>
                <th scope='col' className='w-24 text-left font-medium'>
                  Likelihood
                </th>
                {JSA_SEVERITY_LEVELS.map(level => (
                  <th key={level.key} scope='col' className='font-medium'>
                    {level.value} {level.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {grid.map(row => (
                <tr key={row[0].likelihood}>
                  <th scope='row' className='text-left font-medium'>
                    {row[0].likelihood} {JSA_LIKELIHOOD_LEVELS[row[0].likelihood - 1].label}
                  </th>
                  {row.map(cell => {
                    const count = counts.get(cell.likelihood + 'x' + cell.severity) || 0

                    return (
                      <td
                        key={cell.severity}
                        data-cell={cell.likelihood + 'x' + cell.severity}
                        aria-label={'Score ' + cell.score + ', ' + cell.band + ': ' + count + ' hazard(s)'}
                        className={'h-12 rounded border align-middle ' + RISK_BAND_CLASSES[cell.band]}
                      >
                        <span className='block text-[10px] opacity-80'>{cell.score}</span>
                        <span className='block text-base font-bold leading-none'>{count || ''}</span>
                      </td>
                    )
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </CardContent>
    </Card>
  )
}

export default JsaRiskMatrix
