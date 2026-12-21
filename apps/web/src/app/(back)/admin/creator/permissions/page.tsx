// Next Imports
import Link from 'next/link'
import type { Metadata } from 'next'

// Third-party Imports
import { Badge } from '@repo/ui/components/ui/badge'
import { Button } from '@repo/ui/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@repo/ui/components/ui/card'
import { Input } from '@repo/ui/components/ui/input'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@repo/ui/components/ui/table'
import { createServiceRoleClient } from '@repo/supabase/server'

// Lib Imports
import { appPath } from '@/lib/appPath'
import { requireForgePlatformRole } from '@/lib/forgeCreatorAuth'
import { selectAllPages } from '@/lib/forgeInChunks'

export const metadata: Metadata = { title: 'Permission Registry | Forge Creator 2.0' }

type Permission = {
  id: string
  permission_key: string
  feature_key: string | null
  name: string
  description: string | null
  permission_group: string
  action: string
  scope_options: string[] | null
  tenant_assignable: boolean
  requires_confirmation: boolean
  audit_use: boolean
  is_sensitive: boolean
  sort_order: number
}

type Filter = 'all' | 'sensitive' | 'not_assignable'

const filters: { value: Filter; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'sensitive', label: 'Sensitive' },
  { value: 'not_assignable', label: 'Forge only' }
]

const filterHref = (q: string, filter: Filter) => {
  const params = new URLSearchParams()

  if (q) params.set('q', q)
  if (filter !== 'all') params.set('filter', filter)

  const query = params.toString()

  return query ? `/admin/creator/permissions?${query}` : '/admin/creator/permissions'
}

// Read-only catalogue of every permission key. Definitions come from migrations; roles are assigned per company
// under Roles & Access. Editing definitions here is planned (docs/FORGE_CREATOR_UNBUILT_AREAS_PLAN.md).
const PermissionRegistryPage = async ({ searchParams }: { searchParams: Promise<{ q?: string; filter?: string }> }) => {
  await requireForgePlatformRole()

  const { q: rawQ, filter: rawFilter } = await searchParams
  const q = (rawQ || '').trim()
  const filter: Filter = rawFilter === 'sensitive' || rawFilter === 'not_assignable' ? rawFilter : 'all'
  const supabase = createServiceRoleClient() as any

  const { data, error } = await selectAllPages<Permission>((from, to) =>
    supabase
      .from('forge_permission_registry')
      .select(
        'id, permission_key, feature_key, name, description, permission_group, action, scope_options, tenant_assignable, requires_confirmation, audit_use, is_sensitive, sort_order'
      )
      .order('permission_group')
      .order('sort_order')
      .order('permission_key')
      .order('id')
      .range(from, to)
  )

  if (error) throw new Error(`Unable to load permissions: ${error.message}`)

  const all = data || []
  const needle = q.toLowerCase()

  const shown = all.filter(permission => {
    if (filter === 'sensitive' && !permission.is_sensitive) return false
    if (filter === 'not_assignable' && permission.tenant_assignable) return false
    if (!needle) return true

    return [permission.permission_key, permission.name, permission.description, permission.permission_group, permission.feature_key]
      .filter(Boolean)
      .some(value => String(value).toLowerCase().includes(needle))
  })

  const groups = new Map<string, Permission[]>()

  for (const permission of shown) {
    if (!groups.has(permission.permission_group)) groups.set(permission.permission_group, [])
    groups.get(permission.permission_group)?.push(permission)
  }

  const sensitiveCount = all.filter(permission => permission.is_sensitive).length
  const forgeOnlyCount = all.filter(permission => !permission.tenant_assignable).length

  return (
    <div className='flex flex-col gap-6'>
      <div className='flex flex-wrap items-end justify-between gap-4'>
        <div>
          <p className='text-primary text-sm font-semibold uppercase tracking-wide'>Forge Creator 2.0</p>
          <h1 className='text-textPrimary mt-1 text-3xl font-bold'>Permission Registry</h1>
          <p className='text-textSecondary mt-2 max-w-3xl'>
            Every permission key Forge checks, with its scope options and flags. This list is read-only: new permissions arrive with
            the module that uses them. To give a company&apos;s roles these permissions, use Roles &amp; Access.
          </p>
        </div>
        <Button variant='outline' asChild>
          <Link href='/admin/creator/access'>Roles &amp; Access</Link>
        </Button>
      </div>

      <div className='grid gap-4 sm:grid-cols-3'>
        <Card>
          <CardHeader>
            <CardDescription>Permissions</CardDescription>
            <CardTitle className='text-2xl'>{all.length}</CardTitle>
          </CardHeader>
        </Card>
        <Card>
          <CardHeader>
            <CardDescription>Sensitive</CardDescription>
            <CardTitle className='text-2xl'>{sensitiveCount}</CardTitle>
          </CardHeader>
        </Card>
        <Card>
          <CardHeader>
            <CardDescription>Forge only (companies cannot assign)</CardDescription>
            <CardTitle className='text-2xl'>{forgeOnlyCount}</CardTitle>
          </CardHeader>
        </Card>
      </div>

      <form className='flex flex-wrap items-center gap-3' action={appPath('/admin/creator/permissions')}>
        <Input name='q' defaultValue={q} placeholder='Search key, name, group or description' className='max-w-sm' />
        {filter !== 'all' ? <input type='hidden' name='filter' value={filter} /> : null}
        <Button type='submit' variant='outline'>
          Search
        </Button>
        <div className='flex flex-wrap gap-2'>
          {filters.map(option => (
            <Button key={option.value} size='sm' variant={option.value === filter ? 'default' : 'outline'} asChild>
              <Link href={filterHref(q, option.value)}>{option.label}</Link>
            </Button>
          ))}
        </div>
        <span className='text-textSecondary text-sm'>
          Showing {shown.length} of {all.length}
        </span>
      </form>

      {groups.size === 0 ? (
        <Card>
          <CardContent className='text-textSecondary py-6 text-sm'>No permissions match.</CardContent>
        </Card>
      ) : null}

      {[...groups.entries()].map(([group, permissions]) => (
        <Card key={group}>
          <CardHeader>
            <CardTitle>{group}</CardTitle>
            <CardDescription>{permissions.length} permissions</CardDescription>
          </CardHeader>
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Permission</TableHead>
                  <TableHead>Key</TableHead>
                  <TableHead>Module</TableHead>
                  <TableHead>Scopes</TableHead>
                  <TableHead>Flags</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {permissions.map(permission => (
                  <TableRow key={permission.id}>
                    <TableCell className='max-w-md align-top'>
                      <div className='font-medium'>{permission.name}</div>
                      {permission.description ? <div className='text-textSecondary text-sm'>{permission.description}</div> : null}
                    </TableCell>
                    <TableCell className='align-top font-mono text-xs'>{permission.permission_key}</TableCell>
                    <TableCell className='text-textSecondary align-top text-sm'>{permission.feature_key || '—'}</TableCell>
                    <TableCell className='text-textSecondary align-top text-sm'>{(permission.scope_options || []).join(', ') || '—'}</TableCell>
                    <TableCell className='align-top'>
                      <div className='flex flex-wrap gap-1'>
                        {permission.is_sensitive ? (
                          <Badge size='sm' variant='destructive'>
                            Sensitive
                          </Badge>
                        ) : null}
                        {permission.requires_confirmation ? (
                          <Badge size='sm' variant='secondary'>
                            Confirm
                          </Badge>
                        ) : null}
                        {permission.audit_use ? (
                          <Badge size='sm' variant='secondary'>
                            Audited
                          </Badge>
                        ) : null}
                        {!permission.tenant_assignable ? (
                          <Badge size='sm' variant='outline'>
                            Forge only
                          </Badge>
                        ) : null}
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      ))}
    </div>
  )
}

export default PermissionRegistryPage
