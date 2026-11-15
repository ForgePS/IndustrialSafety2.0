// Shared colors for risk bands from the tenant risk matrix (core keys; unknown keys fall back to neutral).
export const riskBandClass = (bandKey: string | null | undefined) => {
  switch (bandKey) {
    case 'low':
      return 'bg-emerald-100 text-emerald-900 border-emerald-300 print:bg-transparent'
    case 'moderate':
      return 'bg-amber-100 text-amber-900 border-amber-300 print:bg-transparent'
    case 'high':
      return 'bg-orange-200 text-orange-950 border-orange-400 print:bg-transparent'
    case 'critical':
      return 'bg-red-200 text-red-950 border-red-400 print:bg-transparent'
    default:
      return 'bg-muted text-textSecondary border-border print:bg-transparent'
  }
}
