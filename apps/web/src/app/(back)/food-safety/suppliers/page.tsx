import type { Metadata } from 'next'

import { saveProduct, saveSupplier } from '@/app/(back)/food-safety/actions'
import FoodForm from '@/components/food-safety/FoodForm'
import { Empty, FoodHeader, Pill, RecordLink, Section, Table, Td, fmtDate } from '@/components/food-safety/ui'
import { companyWide, foodPage, listProducts, listSuppliers, todayIso } from '@/lib/forgeFoodSafety'
import { ALLERGENS, RISK_LEVELS, allergenLabel, riskLabel, supplierStatusLabel } from '@/lib/forgeFoodSafetyRules'

export const metadata: Metadata = { title: 'Suppliers and products' }

/** Slice 16: the approved supplier program (117.410) and the product list with allergen profiles. */
const SuppliersPage = async () => {
  const { organizationId, rights } = await foodPage()
  const [suppliers, products] = await Promise.all([listSuppliers(organizationId), listProducts(organizationId)])
  const canManage = companyWide(rights.manage)
  const today = todayIso()

  return (
    <div className='flex flex-col gap-6'>
      <FoodHeader
        title='Suppliers & products'
        description='Materials are received only from approved or conditionally approved suppliers; anything else goes straight on hold. Products carry their allergen profile into plans and lots.'
        current='suppliers'
        rights={rights}
      />
      <Section title='Suppliers' name='suppliers'>
        {suppliers.length ? (
          <Table head={['Supplier', 'Materials', 'Risk', 'Status', 'Next review']} name='suppliers'>
            {suppliers.map((row: any) => (
              <tr key={row.id} className='border-b last:border-0' data-supplier={row.name}>
                <Td>
                  <RecordLink href={'/food-safety/suppliers/' + row.id}>{row.name}</RecordLink>
                </Td>
                <Td>{row.materials}</Td>
                <Td>{riskLabel(row.risk_level)}</Td>
                <Td>
                  <Pill status={row.status} label={supplierStatusLabel(row.status)} />
                </Td>
                <Td className={row.next_review_on && row.next_review_on < today ? 'text-error font-semibold' : ''}>
                  {fmtDate(row.next_review_on)}
                </Td>
              </tr>
            ))}
          </Table>
        ) : (
          <Empty>No suppliers yet.</Empty>
        )}
        {canManage ? (
          <details>
            <summary className='text-primary cursor-pointer text-sm'>Add a supplier</summary>
            <div className='mt-3'>
              <FoodForm
                name='supplier'
                action={saveSupplier}
                submitLabel='Add supplier'
                resetOnSuccess
                columns={3}
                initial={{ riskLevel: 'medium' }}
                fields={[
                  { name: 'name', label: 'Name', required: true },
                  { name: 'contactName', label: 'Contact' },
                  { name: 'contactEmail', label: 'Email' },
                  { name: 'contactPhone', label: 'Phone' },
                  { name: 'riskLevel', label: 'Risk', type: 'select', required: true, options: RISK_LEVELS },
                  { name: 'materials', label: 'Materials supplied', type: 'textarea' },
                  { name: 'notes', label: 'Notes', type: 'textarea' }
                ]}
              />
            </div>
          </details>
        ) : null}
      </Section>
      <Section title='Products' name='products'>
        {products.length ? (
          <Table head={['Product', 'Code', 'Allergens', 'Shelf life', 'Intended use']} name='products'>
            {products.map((row: any) => (
              <tr key={row.id} className='border-b last:border-0' data-product={row.name}>
                <Td>
                  {canManage ? <RecordLink href={'/food-safety/products/' + row.id}>{row.name}</RecordLink> : row.name}
                </Td>
                <Td>{row.code}</Td>
                <Td>{row.allergens.map(allergenLabel).join(', ') || 'None'}</Td>
                <Td>{row.shelf_life_days ? `${row.shelf_life_days} days` : '—'}</Td>
                <Td>{row.intended_use}</Td>
              </tr>
            ))}
          </Table>
        ) : (
          <Empty>No products yet.</Empty>
        )}
        {canManage ? (
          <details>
            <summary className='text-primary cursor-pointer text-sm'>Add a product</summary>
            <div className='mt-3'>
              <FoodForm
                name='product'
                action={saveProduct}
                submitLabel='Add product'
                resetOnSuccess
                columns={3}
                initial={{ allergens: [] }}
                fields={[
                  { name: 'name', label: 'Name', required: true },
                  { name: 'code', label: 'Code / SKU' },
                  { name: 'shelfLifeDays', label: 'Shelf life (days)', type: 'number' },
                  { name: 'intendedUse', label: 'Intended use and consumers', type: 'textarea' },
                  { name: 'description', label: 'Description', type: 'textarea' },
                  { name: 'allergens', label: 'Allergens it contains', type: 'checkboxes', options: ALLERGENS }
                ]}
              />
            </div>
          </details>
        ) : null}
      </Section>
    </div>
  )
}

export default SuppliersPage
