/**
 * Rules for the company customization list (Company Settings): what an item shows now, what a person has changed but
 * not saved, what gets sent to be saved, and moving an item up or down.
 */

export type ExperienceOverride = {
  label: string | null
  description: string | null
  hidden: boolean | null
  sort_order: number | null
}

export type ExperienceItem = {
  id: string
  element_key: string
  element_type: string
  name: string
  default_label: string | null
  default_description: string | null
  category: string
  sort_order: number
  tenant_edit_mode: 'none' | 'content' | 'presentation' | 'full'
  can_hide: boolean
  can_rename: boolean
  can_reorder: boolean
  override: ExperienceOverride | null
}

/** What the company may change. */
export type CompanyPermissions = Pick<ExperienceItem, 'tenant_edit_mode' | 'can_hide' | 'can_rename' | 'can_reorder'>

/** What Creator set for one company, on its override row. Null leaves Forge's own rule in place. */
export type CreatorPermissions = {
  tenant_edit_mode_override: CompanyPermissions['tenant_edit_mode'] | null
  can_hide_override: boolean | null
  can_rename_override: boolean | null
  can_reorder_override: boolean | null
}

/** What one company may change: Creator's setting for that company, or else the item's own. */
export const companyPermissions = (
  element: CompanyPermissions,
  override: Partial<CreatorPermissions> | null | undefined
): CompanyPermissions => ({
  tenant_edit_mode: override?.tenant_edit_mode_override ?? element.tenant_edit_mode,
  can_hide: override?.can_hide_override ?? element.can_hide,
  can_rename: override?.can_rename_override ?? element.can_rename,
  can_reorder: override?.can_reorder_override ?? element.can_reorder
})

/** What the fields hold. The order stays as typed until it is saved. */
export type ExperienceDraft = { label: string; description: string; hidden: boolean; order: string }

export type ExperienceSaveInput = {
  elementId: string
  label?: string
  description?: string
  hidden: boolean | null
  sortOrder: number | null
}

// The column is a Postgres integer.
const MAX_ORDER = 2147483647

export const defaultDraft = (item: ExperienceItem): ExperienceDraft => ({
  label: item.default_label || item.name,
  description: item.default_description || '',
  hidden: false,
  order: String(item.sort_order)
})

/** What is saved for the company now, with Forge's default where nothing is. */
export const savedDraft = (item: ExperienceItem): ExperienceDraft => {
  const fallback = defaultDraft(item)

  return {
    label: item.override?.label || fallback.label,
    description: item.override?.description || fallback.description,
    hidden: item.override?.hidden ?? fallback.hidden,
    order: String(item.override?.sort_order ?? fallback.order)
  }
}

export const canEditDescription = (item: Pick<ExperienceItem, 'tenant_edit_mode'>) => ['content', 'full'].includes(item.tenant_edit_mode)

/** The typed order as a number; blank means Forge's default; null when it can't be used. */
export const parseOrder = (item: ExperienceItem, order: string): number | null => {
  const text = order.trim()

  if (!text) return item.sort_order
  if (!/^-?\d+$/.test(text)) return null

  const value = Number(text)

  return Math.abs(value) <= MAX_ORDER ? value : null
}

const sameDraft = (item: ExperienceItem, a: ExperienceDraft, b: ExperienceDraft) => {
  const fallback = defaultDraft(item)
  const text = (value: string, other: string) => value.trim() || other

  return (
    text(a.label, fallback.label) === text(b.label, fallback.label) &&
    text(a.description, fallback.description) === text(b.description, fallback.description) &&
    a.hidden === b.hidden &&
    parseOrder(item, a.order) === parseOrder(item, b.order)
  )
}

export const isUnsaved = (item: ExperienceItem, draft: ExperienceDraft) => !sameDraft(item, draft, savedDraft(item))

/** The company sees something other than Forge's default. */
export const isCustomized = (item: ExperienceItem) => !sameDraft(item, savedDraft(item), defaultDraft(item))

/** The company has something of its own saved, even if it reads the same as the default. */
export const canReset = (item: ExperienceItem) => {
  const { label, description, hidden, sort_order } = item.override ?? {}

  return [label, description, hidden, sort_order].some(value => value !== null && value !== undefined)
}

/**
 * What to send for one item. A field left at Forge's default is sent empty, so it isn't stored as the company's own
 * and moving one item doesn't freeze its name. A locked field is sent back as it is stored.
 */
export const saveInput = (item: ExperienceItem, draft: ExperienceDraft): ExperienceSaveInput => {
  const fallback = defaultDraft(item)
  const label = draft.label.trim()
  const description = draft.description.trim()
  const order = parseOrder(item, draft.order)

  return {
    elementId: item.id,
    label: item.can_rename ? (label === fallback.label ? '' : label) : (item.override?.label ?? undefined),
    description: canEditDescription(item)
      ? description === fallback.description ? '' : description
      : (item.override?.description ?? undefined),
    hidden: item.can_hide ? draft.hidden || null : (item.override?.hidden ?? null),
    sortOrder: item.can_reorder ? (order === item.sort_order ? null : order) : (item.override?.sort_order ?? null)
  }
}

export type OrderedRow = { id: string; order: number; preferred: number[]; canReorder: boolean }

const between = (low: number, high: number, preferred: number[]): number | null => {
  const middle =
    low === -Infinity && high === Infinity
      ? 0
      : low === -Infinity
        ? high > 1 ? Math.floor(high / 2) : high - 10
        : high === Infinity
          ? low + 10
          : Math.floor((low + high) / 2)

  return [...preferred, middle].find(value => value > low && value < high && Math.abs(value) <= MAX_ORDER) ?? null
}

/**
 * New order numbers that move one row a place up (-1) or down (1) in its list, or null when it can't move. Only the
 * moved row changes when there is a free number between its new neighbours; otherwise the rows after it (or, if one
 * of those is locked, before it) make room.
 */
export const moveRow = (rows: readonly OrderedRow[], id: string, direction: -1 | 1): Record<string, number> | null => {
  const from = rows.findIndex(row => row.id === id)
  const to = from + direction

  if (from < 0 || to < 0 || to >= rows.length || !rows[from].canReorder) return null

  const next = rows.filter(row => row.id !== id)

  next.splice(to, 0, rows[from])

  const low = next[to - 1]?.order ?? -Infinity
  const high = next[to + 1]?.order ?? Infinity
  const free = between(low, high, rows[from].preferred)

  if (free !== null) return { [id]: free }

  const makeRoom = (step: 1 | -1) => {
    const start = step === 1 ? low : high

    if (!Number.isFinite(start)) return null

    const changed: Record<string, number> = { [id]: start + step }
    let last = start + step

    for (let index = to + step; index >= 0 && index < next.length; index += step) {
      const row = next[index]

      if (step === 1 ? row.order > last : row.order < last) break
      if (!row.canReorder) return null

      last += step
      changed[row.id] = last
    }

    return Math.abs(last) <= MAX_ORDER ? changed : null
  }

  return makeRoom(1) ?? makeRoom(-1)
}
