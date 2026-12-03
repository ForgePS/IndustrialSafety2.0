import type { Metadata } from 'next'

import FoodForm from '@/components/food-safety/FoodForm'
import { FoodHeader, Section } from '@/components/food-safety/ui'
import { foodLocations, foodPage, listProducts, loadMembers, options } from '@/lib/forgeFoodSafety'

import { createPlan } from '@/app/(back)/food-safety/actions'

export const metadata: Metadata = { title: 'New food safety plan' }

/** Slice 16: draft a food safety plan for one facility. */
const NewPlanPage = async () => {
  const { organizationId, rights } = await foodPage('food_safety.manage')

  const [locations, products, members] = await Promise.all([
    foodLocations(organizationId, rights.manage),
    listProducts(organizationId),
    loadMembers(organizationId)
  ])

  return (
    <div className='flex flex-col gap-6'>
      <FoodHeader title='New food safety plan' current='plans' rights={rights} />
      <Section title='Plan'>
        <FoodForm
          name='plan'
          action={createPlan}
          submitLabel='Create draft'
          fields={[
            {
              name: 'title',
              label: 'Title',
              required: true,
              maxLength: 200,
              placeholder: 'Milled rice food safety plan'
            },
            {
              name: 'locationId',
              label: 'Facility',
              type: 'select',
              required: true,
              emptyLabel: 'Pick a location',
              options: options(locations, row => row.name)
            },
            {
              name: 'pcqiUserId',
              label: 'PCQI (preventive controls qualified individual)',
              type: 'select',
              options: options(members, row => row.name),
              emptyLabel: 'Not set'
            },
            {
              name: 'scope',
              label: 'Scope and product description',
              type: 'textarea',
              help: 'Products, intended use and consumers, distribution and storage conditions.'
            },
            {
              name: 'productIds',
              label: 'Products covered',
              type: 'checkboxes',
              options: options(products, row => row.name + (row.code ? ' (' + row.code + ')' : '')),
              help: products.length ? undefined : 'Add products under Suppliers & products first.'
            }
          ]}
        />
      </Section>
    </div>
  )
}

export default NewPlanPage
