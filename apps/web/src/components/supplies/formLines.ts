import type { PoLineInput } from '@/lib/forgeSupplyRules'

/**
 * Port slice 28c: blank and loaded rows for the order, request and kit forms. Kept out of the client components so the
 * server pages can build a form's first rows too.
 */

export type EditorLine = PoLineInput & { id?: string | null; key: string; note?: string }

let lineKey = 0

export const newLine = (data: Partial<EditorLine> = {}): EditorLine => ({
  key: 'line-' + ++lineKey,
  item_id: null,
  variant_id: null,
  description: '',
  quantity: '',
  unit_cost: '',
  ...data
})

export type KitContentRow = { key: string; item_id: string; variant_id: string; expected_quantity: string }

let contentKey = 0

export const newContent = (data: Partial<KitContentRow> = {}): KitContentRow => ({
  key: 'content-' + ++contentKey,
  item_id: '',
  variant_id: '',
  expected_quantity: '1',
  ...data
})
