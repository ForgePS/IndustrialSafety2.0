import type { Metadata } from 'next'
import Link from 'next/link'
import { redirect } from 'next/navigation'
import { createServiceRoleClient } from '@repo/supabase/server'

import LocationManager from './LocationManager'
import type { LocationRow } from './LocationManager'
import { companyWideGrant } from '@/lib/forgeImportAccess'
import { selectAll } from '@/lib/forgeInChunks'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

export const metadata: Metadata = { title: 'Locations' }

/** The company's locations: add, edit, deactivate and reactivate (tenant.settings.manage, company-wide). */
const CompanyLocationsPage = async () => {
  const context = await requireTenantPermission('tenant.settings.manage')

  if (!companyWideGrant(context.access, 'tenant.settings.manage')) redirect('/dashboard')
  const organizationId = context.activeOrganization!.id
  const supabase = createServiceRoleClient() as any

  const [{ data: locations, error }, { data: divisions }, { data: people }, { data: departments }] = await Promise.all([
    supabase.from('locations').select('*').eq('organization_id', organizationId).order('is_active', { ascending: false }).order('name'),
    supabase.from('divisions').select('id, name, code, is_active').eq('organization_id', organizationId).order('name'),
    selectAll<any>(supabase.from('forge_personnel').select('location_id').eq('organization_id', organizationId).is('archived_at', null).order('id')),
    selectAll<any>(supabase.from('forge_departments').select('location_id').eq('organization_id', organizationId).eq('is_active', true).order('id'))
  ])

  if (error) throw new Error('Unable to load locations.')

  const countBy = (rows: { location_id: string | null }[] | null) => {
    const counts = new Map<string, number>()

    for (const row of rows || []) if (row.location_id) counts.set(row.location_id, (counts.get(row.location_id) || 0) + 1)

    return counts
  }

  const peopleCounts = countBy(people)
  const departmentCounts = countBy(departments)

  const rows: LocationRow[] = (locations || []).map((item: any) => ({
    id: item.id,
    name: item.name,
    code: item.code,
    divisionId: item.division_id,
    address1: item.address_line_1,
    address2: item.address_line_2,
    city: item.city,
    region: item.state_region,
    postalCode: item.postal_code,
    country: item.country_code,
    isActive: item.is_active,
    people: peopleCounts.get(item.id) || 0,
    departments: departmentCounts.get(item.id) || 0
  }))

  return (
    <div className='flex flex-col gap-6'>
      <div>
        <p className='text-primary text-sm font-semibold uppercase tracking-wide'>
          {context.activeOrganization!.name} / <Link href='/company/settings'>Company Settings</Link>
        </p>
        <h1 className='text-textPrimary mt-1 text-3xl font-bold'>Locations</h1>
        <p className='text-textSecondary mt-2'>
          The sites your people, departments and records belong to. Deactivate one you no longer use: it stops being offered, and its history stays.
        </p>
      </div>
      <LocationManager
        locations={rows}
        divisions={(divisions || []).map((item: any) => ({ id: item.id, label: item.code ? `${item.name} (${item.code})` : item.name, isActive: item.is_active }))}
      />
    </div>
  )
}

export default CompanyLocationsPage
