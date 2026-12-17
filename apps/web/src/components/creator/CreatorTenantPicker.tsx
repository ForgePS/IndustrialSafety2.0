import Link from 'next/link'
import { TbBuildingCommunity, TbChevronRight } from 'react-icons/tb'
import { Button } from '@repo/ui/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@repo/ui/components/ui/card'
import { createServiceRoleClient } from '@repo/supabase/server'

import { requireForgePlatformRole } from '@/lib/forgeCreatorAuth'

type Props = {
  title: string
  description: string

  // The tenant page to open, under /admin/creator/tenants/<id>/ ('' opens the tenant itself).
  tenantPath: string
  action: string
}

// A Creator area that is set per company: pick the company, then open its page.
const CreatorTenantPicker = async ({ title, description, tenantPath, action }: Props) => {
  await requireForgePlatformRole()
  const supabase = createServiceRoleClient() as any

  const { data: tenants, error } = await supabase
    .from('organizations')
    .select('id, name, slug, status')
    .neq('status', 'archived')
    .order('name')

  if (error) throw new Error(`Unable to load tenants: ${error.message}`)

  return (
    <div className='flex flex-col gap-6'>
      <div>
        <p className='text-primary text-sm font-semibold uppercase tracking-wide'>Forge Creator 2.0</p>
        <h1 className='text-textPrimary mt-1 text-3xl font-bold'>{title}</h1>
        <p className='text-textSecondary mt-2 max-w-4xl'>{description}</p>
      </div>

      {(tenants || []).length === 0 ? (
        <p className='text-textSecondary text-sm'>
          No companies yet. <Link className='text-primary' href='/admin/creator/tenants/create'>Create one</Link>.
        </p>
      ) : (
        <div className='grid gap-5 md:grid-cols-2 xl:grid-cols-3'>
          {(tenants || []).map((tenant: any) => (
            <Card key={tenant.id}>
              <CardHeader>
                <div className='bg-primary/10 text-primary mb-3 flex size-11 items-center justify-center rounded-lg'>
                  <TbBuildingCommunity className='text-2xl' />
                </div>
                <CardTitle>{tenant.name}</CardTitle>
                <CardDescription>{tenant.slug}</CardDescription>
              </CardHeader>
              <CardContent>
                <Button asChild className='w-full'>
                  <Link href={`/admin/creator/tenants/${tenant.id}${tenantPath ? `/${tenantPath}` : ''}`}>
                    {action}
                    <TbChevronRight />
                  </Link>
                </Button>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  )
}

export default CreatorTenantPicker
