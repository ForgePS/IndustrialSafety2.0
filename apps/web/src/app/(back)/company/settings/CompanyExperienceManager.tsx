'use client'

import { useEffect, useLayoutEffect, useMemo, useRef, useState, useTransition } from 'react'

import { TbSearch } from 'react-icons/tb'
import { Button } from '@repo/ui/components/ui/button'
import { Card, CardContent } from '@repo/ui/components/ui/card'
import { Input } from '@repo/ui/components/ui/input'
import { cn } from '@repo/ui/lib/utils'
import { toast } from '@repo/ui/utils/toast'

import {
  isUnsaved,
  moveRow,
  parseOrder,
  saveInput,
  savedDraft,
  type ExperienceDraft,
  type ExperienceItem
} from '@/lib/forgeCompanyExperienceRules'
import { groupNavigation } from '@/lib/navigationGroups'
import CompanyExperienceRow, { ROW_COLUMNS } from './CompanyExperienceRow'
import { resetTenantExperienceOverride, saveTenantExperienceOverrides } from './actions'

const CompanyExperienceManager = ({ items }: { items: ExperienceItem[] }) => {
  const [pending, startTransition] = useTransition()
  const [search, setSearch] = useState('')
  const [category, setCategory] = useState('all')

  // Only what has been edited; everything else comes from the page, which is refreshed by each save.
  const [edits, setEdits] = useState<Record<string, ExperienceDraft>>({})
  const [open, setOpen] = useState<Record<string, boolean>>({})

  // A row stays put while its order is being typed, and moves once the field is left.
  const [typing, setTyping] = useState<{ id: string; order: number } | null>(null)
  const refocus = useRef<string | null>(null)

  const draftOf = (item: ExperienceItem) => edits[item.id] ?? savedDraft(item)

  const orderOf = (item: ExperienceItem) =>
    typing?.id === item.id
      ? typing.order
      : parseOrder(item, draftOf(item).order) ?? item.override?.sort_order ?? item.sort_order

  // The left menu's groups, in its order.
  const groups = groupNavigation(
    items.map(item => ({
      id: item.id,
      label: item.name,
      route: null,
      category: item.category,
      sortOrder: orderOf(item),
      item
    }))
  )

  const query = search.trim().toLowerCase()

  const shown = groups
    .filter(group => category === 'all' || group.name === category)
    .map(group => ({
      ...group,
      rows: group.items.filter(({ item }) =>
        !query ||
        [item.name, item.element_key, group.name, draftOf(item).label].some(text => text.toLowerCase().includes(query))
      )
    }))
    .filter(group => group.rows.length)

  const unsaved = useMemo(() => items.filter(item => edits[item.id] && isUnsaved(item, edits[item.id])), [edits, items])

  // Moving a row in the page drops the focus from it.
  useLayoutEffect(() => {
    if (!refocus.current) return

    const target = document.getElementById(refocus.current) as HTMLButtonElement | null

    // At the end of its list a row's arrow is off, so the other one takes the focus.
    if (target?.disabled) document.getElementById(target.id.replace(/(up|down)$/, end => (end === 'up' ? 'down' : 'up')))?.focus()
    else target?.focus()

    refocus.current = null
  })

  useEffect(() => {
    if (!unsaved.length) return

    const warn = (event: BeforeUnloadEvent) => event.preventDefault()

    window.addEventListener('beforeunload', warn)

    return () => window.removeEventListener('beforeunload', warn)
  }, [unsaved.length])

  const change = (item: ExperienceItem, value: Partial<ExperienceDraft>) =>
    setEdits(current => ({ ...current, [item.id]: { ...(current[item.id] ?? savedDraft(item)), ...value } }))

  const forget = (id: string) =>
    setEdits(current => Object.fromEntries(Object.entries(current).filter(([key]) => key !== id)))

  const move = (groupItems: ExperienceItem[], item: ExperienceItem, direction: -1 | 1) => {
    const moved = moveRow(
      groupItems.map(entry => ({
        id: entry.id,
        order: orderOf(entry),
        preferred: [Number(savedDraft(entry).order), entry.sort_order],
        canReorder: entry.can_reorder
      })),
      item.id,
      direction
    )

    if (!moved) {
      toast('error', 'There is no free number there. Type a display order instead.')
      
return
    }

    refocus.current = `experience-${item.id}-${direction === -1 ? 'up' : 'down'}`

    for (const entry of groupItems) {
      if (entry.id in moved) change(entry, { order: String(moved[entry.id]) })
    }
  }

  const save = () => {
    const wrong = unsaved.find(item => parseOrder(item, edits[item.id].order) === null)

    if (wrong) {
      setSearch('')
      setCategory('all')
      refocus.current = `experience-${wrong.id}-order`
      toast('error', `Display order for ${wrong.name} must be a whole number.`)
      
return
    }

    const sent = edits

    startTransition(async () => {
      const result = await saveTenantExperienceOverrides(unsaved.map(item => saveInput(item, sent[item.id])))

      if ('error' in result) {
        toast('error', result.error || 'Unable to save customization.')
        
return
      }

      // Anything changed again while this was saving is still unsaved.
      setEdits(current =>
        Object.fromEntries(
          Object.entries(current).filter(([id, draft]) => !(result.saved.includes(id) && draft === sent[id]))
        )
      )

      if (result.failed.length) {
        const names = result.failed.map(({ elementId, error }) => {
          const item = items.find(entry => entry.id === elementId)

          return `${item?.name ?? 'An item'}: ${error}`
        })

        toast('error', `${result.saved.length} saved, ${result.failed.length} not saved. ${names.join(' ')}`)
        
return
      }

      toast('success', result.saved.length === 1 ? '1 change saved.' : `${result.saved.length} changes saved.`)
    })
  }

  const reset = (item: ExperienceItem) => {
    startTransition(async () => {
      const result = await resetTenantExperienceOverride(item.id)

      if ('error' in result) {
        toast('error', result.error || 'Unable to reset customization.')
        
return
      }

      forget(item.id)
      toast('success', result.message)
    })
  }

  return (
    <section aria-labelledby='experience-heading' className='flex flex-col gap-4'>
      <div>
        <h2 id='experience-heading' className='text-textPrimary text-lg font-semibold'>Menu and page names</h2>
        <p className='text-textSecondary text-sm'>
          Rename, reorder or hide items for the company. Open an item for its description and to reset it.
        </p>
      </div>

      <div className='grid gap-3 md:grid-cols-[1fr_240px]'>
        <div className='relative'>
          <TbSearch className='text-textSecondary absolute left-3 top-1/2 -translate-y-1/2' />
          <Input
            value={search}
            onChange={event => setSearch(event.target.value)}
            aria-label='Search company customization'
            placeholder='Search company customization...'
            className='pl-10'
          />
        </div>
        <select
          value={category}
          onChange={event => setCategory(event.target.value)}
          aria-label='Category'
          className='border-input bg-card text-textSecondary h-[38px] rounded-md border px-3'
        >
          <option value='all'>All categories</option>
          {groups.map(group => <option key={group.name} value={group.name}>{group.name}</option>)}
        </select>
      </div>

      {shown.map(group => {
        const groupItems = group.items.map(entry => entry.item)

        return (
          <Card key={group.name}>
            <CardContent className='p-0'>
              <div className={cn('bg-secondary/[0.04] border-be text-textSecondary grid items-center gap-x-3 rounded-t-lg px-4 py-2 text-xs', ROW_COLUMNS)}>
                <span className='hidden lg:block'>Show</span>
                <h3 className='text-textPrimary text-sm font-semibold'>{group.name}</h3>
                <span className='hidden lg:block'>Label</span>
                <span className='hidden lg:block'>Order</span>
              </div>
              <ul>
                {group.rows.map(({ item }) => {
                  const position = groupItems.indexOf(item)

                  return (
                    <CompanyExperienceRow
                      key={item.id}
                      item={item}
                      draft={draftOf(item)}
                      open={Boolean(open[item.id])}
                      pending={pending}
                      canMoveUp={position > 0}
                      canMoveDown={position < groupItems.length - 1}
                      moveHint={query ? 'Clear the search to move items.' : undefined}
                      onToggle={() => setOpen(current => ({ ...current, [item.id]: !current[item.id] }))}
                      onChange={value => change(item, value)}
                      onMove={direction => move(groupItems, item, direction)}
                      onOrderFocus={() => setTyping({ id: item.id, order: orderOf(item) })}
                      onOrderBlur={next => {
                        refocus.current = next || null
                        setTyping(null)
                      }}
                      onUndo={() => forget(item.id)}
                      onReset={() => reset(item)}
                    />
                  )
                })}
              </ul>
            </CardContent>
          </Card>
        )
      })}

      {shown.length ? null : (
        <p className='text-textSecondary rounded-lg border p-5 text-sm'>No items match.</p>
      )}

      {unsaved.length ? (
        <div className='bg-card sticky bottom-4 z-10 flex flex-wrap items-center justify-between gap-3 rounded-lg border px-4 py-3 shadow-lg'>
          <span role='status' className='text-textPrimary text-sm font-medium'>
            {unsaved.length === 1 ? '1 unsaved change' : `${unsaved.length} unsaved changes`}
          </span>
          <div className='flex gap-2'>
            <Button variant='ghost' onClick={() => setEdits({})} disabled={pending}>Discard</Button>
            <Button onClick={save} disabled={pending}>{pending ? 'Saving...' : 'Save changes'}</Button>
          </div>
        </div>
      ) : null}
    </section>
  )
}

export default CompanyExperienceManager
