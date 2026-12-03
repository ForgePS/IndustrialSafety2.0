import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { createServiceRoleClient } from '@repo/supabase/server'

import { archiveProduct, saveProduct } from '@/app/(back)/food-safety/actions'
import ActionButton from '@/components/food-safety/ActionButton'
import FoodForm from '@/components/food-safety/FoodForm'
import { ActivityList, FoodHeader, Section } from '@/components/food-safety/ui'
import { foodPage, listActivity } from '@/lib/forgeFoodSafety'
import { ALLERGENS } from '@/lib/forgeFoodSafetyRules'

export const metadata: Metadata = { title: 'Product' }

/** Slice 16: edit a product and its allergen profile (company-wide manage). */
const ProductPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params
  const { organizationId, rights, timeZone } = await foodPage('food_safety.manage')

  if (!/^[0-9a-f-]{36}$/i.test(id) || rights.manage?.locations !== null) notFound()

  const { data: product } = await (createServiceRoleClient() as any)
    .from('forge_food_products')
    .select('*')
    .eq('organization_id', organizationId)
    .eq('id', id)
    .is('archived_at', null)
    .maybeSingle()

  if (!product) notFound()

  const activity = await listActivity(organizationId, 'product', product.id)

  return (
    <div className='flex flex-col gap-6'>
      <FoodHeader
        title={product.name}
        current='suppliers'
        rights={rights}
        actions={
          <ActionButton
            action={archiveProduct.bind(null, product.id)}
            label='Archive product'
            variant='outline'
            confirm='Archive this product?'
          />
        }
      />
      <Section title='Product' name='product'>
        <FoodForm
          name='product-edit'
          action={saveProduct}
          values={{ id: product.id }}
          columns={3}
          initial={{
            name: product.name,
            code: product.code || '',
            shelfLifeDays: product.shelf_life_days ? String(product.shelf_life_days) : '',
            intendedUse: product.intended_use || '',
            description: product.description || '',
            allergens: product.allergens
          }}
          fields={[
            { name: 'name', label: 'Name', required: true },
            { name: 'code', label: 'Code / SKU' },
            { name: 'shelfLifeDays', label: 'Shelf life (days)', type: 'number' },
            { name: 'intendedUse', label: 'Intended use and consumers', type: 'textarea' },
            { name: 'description', label: 'Description', type: 'textarea' },
            {
              name: 'allergens',
              label: 'Allergens it contains',
              type: 'checkboxes',
              options: ALLERGENS,
              help: 'An allergen change is recorded in the activity. Review the allergen controls in the plans that cover it.'
            }
          ]}
        />
      </Section>
      <Section title='Activity' name='activity'>
        <ActivityList items={activity} timeZone={timeZone} />
      </Section>
    </div>
  )
}

export default ProductPage
