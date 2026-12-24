'use client'

import { TbArrowBackUp, TbChevronDown, TbChevronUp, TbLock, TbRefresh } from 'react-icons/tb'
import { Badge } from '@repo/ui/components/ui/badge'
import { Button } from '@repo/ui/components/ui/button'
import { Input } from '@repo/ui/components/ui/input'
import { Label } from '@repo/ui/components/ui/label'
import { Switch } from '@repo/ui/components/ui/switch'
import { Textarea } from '@repo/ui/components/ui/textarea'
import { cn } from '@repo/ui/lib/utils'

import {
  canEditDescription,
  canReset,
  defaultDraft,
  isCustomized,
  isUnsaved,
  parseOrder,
  type ExperienceDraft,
  type ExperienceItem
} from '@/lib/forgeCompanyExperienceRules'

/** Shared by the column headings and the rows, so they line up. */
export const ROW_COLUMNS = 'lg:grid-cols-[2.25rem_minmax(0,1fr)_minmax(0,1.2fr)_9.5rem]'

type Props = {
  item: ExperienceItem
  draft: ExperienceDraft
  open: boolean
  pending: boolean
  canMoveUp: boolean
  canMoveDown: boolean
  moveHint?: string
  onToggle: () => void
  onChange: (change: Partial<ExperienceDraft>) => void
  onMove: (direction: -1 | 1) => void
  onOrderFocus: () => void
  onOrderBlur: (nextFocusId?: string) => void
  onUndo: () => void
  onReset: () => void
}

const CompanyExperienceRow = ({
  item,
  draft,
  open,
  pending,
  canMoveUp,
  canMoveDown,
  moveHint,
  onToggle,
  onChange,
  onMove,
  onOrderFocus,
  onOrderBlur,
  onUndo,
  onReset
}: Props) => {
  const id = (part: string) => `experience-${item.id}-${part}`
  const fallback = defaultDraft(item)
  const unsaved = isUnsaved(item, draft)
  const badOrder = parseOrder(item, draft.order) === null
  const descriptionEditable = canEditDescription(item)

  return (
    <li
      data-testid={`experience-${item.element_key}`}
      className={cn('border-be last:border-be-0 px-3 py-2 lg:px-4 lg:py-1.5', unsaved && 'bg-primary/5')}
    >
      <div className={cn('grid grid-cols-[2.25rem_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2', ROW_COLUMNS)}>
        <Switch
          id={id('visible')}
          size='sm'
          aria-label={`Show ${item.name}`}
          title={item.can_hide ? undefined : 'Forge has locked this.'}
          checked={!draft.hidden}
          disabled={!item.can_hide}
          onCheckedChange={visible => onChange({ hidden: !visible })}
        />

        <button
          type='button'
          id={id('details')}
          aria-expanded={open}
          aria-controls={id('panel')}
          onClick={onToggle}
          className='focus-visible:outline-primary col-span-2 flex min-h-9 min-w-0 lg:min-h-[30px] items-center gap-2 rounded text-start focus-visible:outline lg:col-span-1'
        >
          <TbChevronDown className={cn('text-textSecondary shrink-0 transition-transform', !open && '-rotate-90')} />
          <span className={cn('text-textPrimary min-w-0 break-words text-sm font-medium', draft.hidden && 'text-textSecondary')}>
            {item.name}
          </span>
          {draft.hidden ? <Badge size='sm' variant='secondary'>Hidden</Badge> : null}
          {unsaved ? (
            <Badge size='sm' variant='tonalPrimary'>Unsaved</Badge>
          ) : isCustomized(item) ? (
            <Badge size='sm' variant='outline'>Changed</Badge>
          ) : null}
        </button>

        <div className='relative col-span-2 lg:col-span-1'>
          <Input
            id={id('label')}
            size='sm'
            aria-label={`Label for ${item.name}`}
            title={item.can_rename ? undefined : 'Forge has locked this label.'}
            value={draft.label}
            placeholder={fallback.label}
            disabled={!item.can_rename}
            onChange={event => onChange({ label: event.target.value })}
          />
          {item.can_rename ? null : (
            <TbLock className='text-textSecondary pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2' />
          )}
        </div>

        <div className='flex items-center gap-0.5 lg:gap-1'>
          <div className='w-16 shrink-0 lg:w-20'>
            <Input
              id={id('order')}
              size='sm'
              type='number'
              step={1}
              className={cn(badOrder && 'border-destructive')}
              aria-label={`Display order for ${item.name}`}
              aria-invalid={badOrder}
              title={item.can_reorder ? undefined : 'Forge has locked this order.'}
              value={draft.order}
              placeholder={fallback.order}
              disabled={!item.can_reorder}
              onFocus={onOrderFocus}
              onBlur={event => onOrderBlur(event.relatedTarget?.id)}
              onChange={event => onChange({ order: event.target.value })}
            />
          </div>
          {([-1, 1] as const).map(direction => (
            <Button
              key={direction}
              id={id(direction === -1 ? 'up' : 'down')}
              variant='ghost'
              size='icon'
              className='h-[30px] w-[30px] shrink-0 !p-0'
              aria-label={`Move ${item.name} ${direction === -1 ? 'up' : 'down'}`}
              title={moveHint ?? (direction === -1 ? 'Move up' : 'Move down')}
              disabled={!item.can_reorder || Boolean(moveHint) || !(direction === -1 ? canMoveUp : canMoveDown)}
              onClick={() => onMove(direction)}
            >
              {direction === -1 ? <TbChevronUp /> : <TbChevronDown />}
            </Button>
          ))}
        </div>
      </div>

      {badOrder ? <p className='text-destructive mt-1 text-xs' role='alert'>Display order must be a whole number.</p> : null}

      <div id={id('panel')} hidden={!open}>
        {open ? (
          <div className='grid gap-3 pb-2 pt-3 lg:pl-12'>
            <div>
              <Label htmlFor={id('description')}>Description / Help Text</Label>
              <Textarea
                id={id('description')}
                className='mt-1.5'
                rows={2}
                value={draft.description}
                placeholder={fallback.description}
                disabled={!descriptionEditable}
                onChange={event => onChange({ description: event.target.value })}
              />
              {descriptionEditable ? null : (
                <p className='text-textSecondary mt-1 text-xs'>Forge has locked this text for your company.</p>
              )}
            </div>

            <div className='flex flex-wrap items-end justify-between gap-3'>
              <dl className='text-textSecondary grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 text-xs'>
                <dt>Forge default</dt>
                <dd className='break-words'>{fallback.label}, order {fallback.order}, visible</dd>
                <dt>Technical key</dt>
                <dd className='break-all'>{item.element_key}</dd>
                <dt>Type</dt>
                <dd>{item.element_type.replaceAll('_', ' ')}</dd>
                <dt>Edit mode</dt>
                <dd>{item.tenant_edit_mode}</dd>
              </dl>

              <div className='flex flex-wrap gap-2'>
                {unsaved ? (
                  <Button variant='ghost' size='sm' onClick={onUndo} disabled={pending}>
                    <TbArrowBackUp />
                    Undo changes
                  </Button>
                ) : null}
                <Button
                  variant='outline'
                  size='sm'
                  onClick={onReset}
                  disabled={pending || !canReset(item)}
                  title={canReset(item) ? undefined : 'This item already uses Forge’s default.'}
                >
                  <TbRefresh />
                  Reset to default
                </Button>
              </div>
            </div>
          </div>
        ) : null}
      </div>
    </li>
  )
}

export default CompanyExperienceRow
