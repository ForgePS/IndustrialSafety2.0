// A long <select> (thousands of documents at a real company) is unusable on its own. Pickers put a filter box above
// it and render only the options that match, at most OPTION_FILTER_LIMIT of them, keeping the current choice.

export const OPTION_FILTER_LIMIT = 200

/** The options whose name contains every word of `query` (case-insensitive), at most `limit`, plus `keepId`. */
export const filterOptions = <T extends { id: string; name: string }>(items: readonly T[], query: string, keepId?: string | null, limit = OPTION_FILTER_LIMIT) => {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  const matches = words.length ? items.filter(item => words.every(word => item.name.toLowerCase().includes(word))) : [...items]
  const shown = matches.slice(0, limit)
  const kept = keepId && !shown.some(item => item.id === keepId) ? items.find(item => item.id === keepId) : undefined

  return { shown: kept ? [kept, ...shown] : shown, total: matches.length, hidden: Math.max(0, matches.length - shown.length) }
}

/** "Showing 200 of 8,123. Type to narrow." when options are hidden; '' otherwise. */
export const filterNote = ({ total, hidden }: { total: number; hidden: number }) =>
  hidden ? `Showing ${(total - hidden).toLocaleString('en-US')} of ${total.toLocaleString('en-US')}. Type to narrow.` : ''
