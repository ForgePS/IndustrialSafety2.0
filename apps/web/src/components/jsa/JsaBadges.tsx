import { Badge } from '@repo/ui/components/ui/badge'

import { RISK_BAND_CLASSES, type RiskBandKey } from '@/lib/forgeJsaRiskRules'
import { statusLabel } from '@/lib/forgeJsaWorkflowRules'

const STATUS_TONE: Record<string, string> = {
  draft: 'bg-slate-100 text-slate-800',
  changes_requested: 'bg-amber-100 text-amber-900',
  site_validation: 'bg-sky-100 text-sky-900',
  supervisor_review: 'bg-sky-100 text-sky-900',
  safety_manager_review: 'bg-indigo-100 text-indigo-900',
  approved: 'bg-emerald-100 text-emerald-900',
  active: 'bg-emerald-600 text-white',
  suspended: 'bg-red-600 text-white',
  rejected: 'bg-red-100 text-red-900',
  superseded: 'bg-slate-200 text-slate-700',
  retired: 'bg-slate-200 text-slate-700',
  archived: 'bg-slate-200 text-slate-700'
}

export const JsaStatusBadge = ({ status }: { status: string }) => (
  <Badge className={STATUS_TONE[status] || 'bg-slate-100 text-slate-800'} variant='outline'>
    {statusLabel(status)}
  </Badge>
)

export const RiskBadge = ({ band, score }: { band: string | null | undefined; score?: number | null }) => {
  if (!band) return <Badge variant='outline' className='border-dashed text-slate-600'>Not assessed</Badge>
  const label = band[0].toUpperCase() + band.slice(1)

  
return (
    <Badge variant='outline' className={RISK_BAND_CLASSES[band as RiskBandKey] || ''}>
      {score ? score + ' ' : ''}
      {label}
    </Badge>
  )
}

export const FieldUseBanner = ({ banner }: { banner: string | null }) =>
  banner ? (
    <div role='alert' className='rounded-md border-2 border-red-600 bg-red-50 px-4 py-3 text-center text-sm font-bold uppercase tracking-wide text-red-700'>
      {banner}
    </div>
  ) : null
