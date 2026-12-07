import type { Metadata } from 'next'
import Link from 'next/link'
import { Button } from '@repo/ui/components/ui/button'
import { Card, CardContent } from '@repo/ui/components/ui/card'

import { field } from '@/components/supplies/ItemForm'
import { StockStateBadge, SupplyHeader, SupplyTabs } from '@/components/supplies/SupplyBadges'
import { listCategories, listItems, listStock } from '@/lib/forgeSupplyAccess'
import { formatQuantity, INVENTORY_TYPE_LABELS, isUuid, stockState } from '@/lib/forgeSupplyRules'
import type { InventoryType } from '@/lib/forgeSupplyRules'
import { supplyPage } from '@/lib/forgeSupplyServer'

export const metadata: Metadata = { title: 'Supply items' }

/** Port slice 28: the supply catalog with what is on hand at the person's locations. */
const ItemsPage = async ({
  searchParams
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) => {
  const params = await searchParams
  const page = await supplyPage()
  const { organizationId, grant } = page
  const q = typeof params.q === 'string' ? params.q.slice(0, 80) : ''
  const categoryId = typeof params.category === 'string' && isUuid(params.category) ? params.category : ''
  const archived = params.archived === '1'

  const [categories, items, stock] = await Promise.all([
    listCategories(organizationId),
    listItems(organizationId, { q, categoryId, archived }),
    listStock(organizationId, grant)
  ])

  const categoryName = new Map(categories.map(category => [category.id, category.name]))
  const totals = new Map<string, { on_hand: number; available: number }>()

  for (const row of stock) {
    const total = totals.get(row.item_id) || { on_hand: 0, available: 0 }

    totals.set(row.item_id, { on_hand: total.on_hand + row.on_hand, available: total.available + row.available })
  }

  return (
    <div className='flex flex-col gap-6'>
      <SupplyHeader
        title='Items'
        description='The supply catalog. Quantities are totals across the supply rooms you can see.'
      >
        {page.canCatalog ? (
          <Button asChild>
            <Link href='/supplies/items/new' data-new-item>
              Add item
            </Link>
          </Button>
        ) : null}
      </SupplyHeader>
      <SupplyTabs active='items' canManage={page.canCatalog} />
      <form className='flex flex-wrap items-end gap-2' method='get'>
        <label className='flex flex-col gap-1 text-sm font-medium'>
          Search
          <input
            name='q'
            defaultValue={q}
            className={field}
            placeholder='Name, number, SKU, barcode'
            data-item-search
          />
        </label>
        <label className='flex flex-col gap-1 text-sm font-medium'>
          Category
          <select name='category' defaultValue={categoryId} className={field}>
            <option value=''>All</option>
            {categories.map(category => (
              <option key={category.id} value={category.id}>
                {category.name}
              </option>
            ))}
          </select>
        </label>
        <label className='flex items-center gap-2 text-sm'>
          <input type='checkbox' name='archived' value='1' defaultChecked={archived} /> Archived
        </label>
        <Button type='submit' variant='outline' size='sm'>
          Filter
        </Button>
      </form>
      <Card>
        <CardContent className='overflow-x-auto p-0'>
          {items.length ? (
            <table className='w-full text-sm'>
              <thead className='text-textSecondary border-b text-left text-xs uppercase'>
                <tr>
                  <th className='px-3 py-2'>Item</th>
                  <th className='px-3 py-2'>Category</th>
                  <th className='px-3 py-2'>Kind</th>
                  <th className='px-3 py-2 text-right'>On hand</th>
                  <th className='px-3 py-2 text-right'>Available</th>
                  <th className='px-3 py-2'>Status</th>
                </tr>
              </thead>
              <tbody>
                {items.map(item => {
                  const total = totals.get(item.id) || { on_hand: 0, available: 0 }

                  return (
                    <tr key={item.id} className='border-b last:border-0' data-item-row={item.item_number}>
                      <td className='px-3 py-2'>
                        <Link href={'/supplies/items/' + item.id} className='font-medium hover:underline'>
                          {item.name}
                        </Link>
                        <span className='text-textSecondary block text-xs'>
                          {item.item_number}
                          {item.manufacturer ? ` · ${item.manufacturer}` : ''}
                        </span>
                      </td>
                      <td className='px-3 py-2'>{item.category_id ? categoryName.get(item.category_id) : ''}</td>
                      <td className='px-3 py-2'>{INVENTORY_TYPE_LABELS[item.inventory_type as InventoryType]}</td>
                      <td className='px-3 py-2 text-right'>
                        {formatQuantity(total.on_hand)} {item.unit_of_measure}
                      </td>
                      <td className='px-3 py-2 text-right' data-item-available={total.available}>
                        {formatQuantity(total.available)}
                      </td>
                      <td className='px-3 py-2'>
                        {item.archived_at ? (
                          'Archived'
                        ) : (
                          <StockStateBadge state={stockState(total.available, item.reorder_point)} />
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          ) : (
            <p className='text-textSecondary p-4 text-sm'>
              {q || categoryId ? 'No items match.' : 'No items in the catalog yet.'}
            </p>
          )}
        </CardContent>
      </Card>
    </div>
  )
}

export default ItemsPage
