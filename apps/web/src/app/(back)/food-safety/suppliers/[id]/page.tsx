import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { createServiceRoleClient } from '@repo/supabase/server'

import { saveSupplier, setSupplierStatus } from '@/app/(back)/food-safety/actions'
import FoodForm from '@/components/food-safety/FoodForm'
import {
  ActivityList,
  Facts,
  FoodHeader,
  Pill,
  RecordLink,
  Section,
  Table,
  Td,
  fmtDate
} from '@/components/food-safety/ui'
import { companyWide, covers, foodPage, listActivity } from '@/lib/forgeFoodSafety'
import {
  RISK_LEVELS,
  SUPPLIER_STATUSES,
  lotStatusLabel,
  riskLabel,
  supplierStatusLabel
} from '@/lib/forgeFoodSafetyRules'

export const metadata: Metadata = { title: 'Supplier' }

/** Slice 16: one supplier — approval status, review date and the lots received from it. */
const SupplierPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params
  const { organizationId, rights, timeZone } = await foodPage()

  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound()

  const supabase = createServiceRoleClient() as any

  const { data: supplier } = await supabase
    .from('forge_food_suppliers')
    .select('*')
    .eq('organization_id', organizationId)
    .eq('id', id)
    .maybeSingle()

  if (!supplier) notFound()

  const [{ data: lots }, activity] = await Promise.all([
    supabase
      .from('forge_food_lots')
      .select('id, lot_number, material_name, produced_on, status, location_id')
      .eq('supplier_id', supplier.id)
      .order('produced_on', { ascending: false })
      .limit(100),
    listActivity(organizationId, 'supplier', supplier.id)
  ])

  const visibleLots = (lots || []).filter((lot: any) => covers(rights.view, lot.location_id))

  return (
    <div className='flex flex-col gap-6'>
      <FoodHeader title={supplier.name} current='suppliers' rights={rights} />
      <Section title='Supplier' name='supplier'>
        <div className='flex items-center gap-2'>
          <Pill status={supplier.status} label={supplierStatusLabel(supplier.status)} />
          {supplier.status_reason ? <span className='text-sm'>{supplier.status_reason}</span> : null}
        </div>
        <Facts
          items={[
            [
              'Contact',
              [supplier.contact_name, supplier.contact_email, supplier.contact_phone].filter(Boolean).join(' · ') || '—'
            ],
            ['Risk', riskLabel(supplier.risk_level)],
            ['Approved on', fmtDate(supplier.approved_on)],
            ['Next review', fmtDate(supplier.next_review_on)],
            ['Materials', supplier.materials],
            ['Notes', supplier.notes]
          ]}
        />
        {companyWide(rights.approve) && !supplier.archived_at ? (
          <details>
            <summary className='text-primary cursor-pointer text-sm'>Change approval status</summary>
            <FoodForm
              name='supplier-status'
              action={setSupplierStatus.bind(null, supplier.id)}
              submitLabel='Update status'
              columns={1}
              fields={[
                {
                  name: 'status',
                  label: 'Status',
                  type: 'select',
                  required: true,
                  emptyLabel: 'Pick',
                  options: SUPPLIER_STATUSES.filter(item => item.key !== supplier.status)
                },
                {
                  name: 'reason',
                  label: 'Reason',
                  type: 'textarea',
                  help: 'Required for conditional approval, suspension and disapproval.'
                }
              ]}
            />
          </details>
        ) : null}
        {companyWide(rights.manage) && !supplier.archived_at ? (
          <details>
            <summary className='text-primary cursor-pointer text-sm'>Edit</summary>
            <FoodForm
              name='supplier-edit'
              action={saveSupplier}
              values={{ id: supplier.id }}
              columns={3}
              initial={{
                name: supplier.name,
                contactName: supplier.contact_name || '',
                contactEmail: supplier.contact_email || '',
                contactPhone: supplier.contact_phone || '',
                riskLevel: supplier.risk_level,
                materials: supplier.materials || '',
                notes: supplier.notes || ''
              }}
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
          </details>
        ) : null}
      </Section>
      <Section title='Lots received' name='supplier-lots'>
        <Table head={['Lot', 'Material', 'Received', 'Status']} name='supplier-lots'>
          {visibleLots.map((lot: any) => (
            <tr key={lot.id} className='border-b last:border-0'>
              <Td>
                <RecordLink href={'/food-safety/lots/' + lot.id}>{lot.lot_number}</RecordLink>
              </Td>
              <Td>{lot.material_name}</Td>
              <Td>{fmtDate(lot.produced_on)}</Td>
              <Td>{lotStatusLabel(lot.status)}</Td>
            </tr>
          ))}
        </Table>
      </Section>
      <Section title='Activity' name='activity'>
        <ActivityList items={activity} timeZone={timeZone} />
      </Section>
    </div>
  )
}

export default SupplierPage
