// Next Imports
import Link from 'next/link'
import type { Metadata } from 'next'

// Third-party Imports
import { Button } from '@repo/ui/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@repo/ui/components/ui/card'
import { Input } from '@repo/ui/components/ui/input'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@repo/ui/components/ui/table'
import { createServiceRoleClient } from '@repo/supabase/server'

// Lib Imports
import { appPath } from '@/lib/appPath'
import { requireForgePlatformRole } from '@/lib/forgeCreatorAuth'
import { selectInChunks } from '@/lib/forgeInChunks'

export const metadata: Metadata = { title: 'Audit Log | Forge Creator 2.0' }

const PAGE_SIZE = 50

type AuditRow = {
  id: number
  actor_user_id: string | null
  organization_id: string | null
  action: string
  entity_type: string
  entity_id: string | null
  before_value: unknown
  after_value: unknown
  reason: string | null
  request_id: string | null
  created_at: string
}

type Search = { company?: string; entity?: string; action?: string; page?: string }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const pageHref = (search: Search, page: number) => {
  const params = new URLSearchParams()

  if (search.company) params.set('company', search.company)
  if (search.entity) params.set('entity', search.entity)
  if (search.action) params.set('action', search.action)
  if (page > 1) params.set('page', String(page))

  const query = params.toString()

  return query ? `/admin/creator/audit?${query}` : '/admin/creator/audit'
}

const formatJson = (value: unknown) => (value === null || value === undefined ? null : JSON.stringify(value, null, 2))

// Read-only viewer over forge_creator_audit_log, which Creator and tenant-admin server actions write to.
// Security views (sign-ins, sessions, support access) are planned (docs/FORGE_CREATOR_UNBUILT_AREAS_PLAN.md).
const AuditPage = async ({ searchParams }: { searchParams: Promise<Search> }) => {
  await requireForgePlatformRole()

  const raw = await searchParams
  const company = raw.company === 'platform' || UUID.test(raw.company || '') ? raw.company : ''
  const entity = (raw.entity || '').trim().replace(/[^a-z0-9_.-]/gi, '')
  const action = (raw.action || '').trim().replace(/[%_,()\\]/g, '')
  const page = Math.max(1, Number.parseInt(raw.page || '1', 10) || 1)
  const search: Search = { company, entity, action }

  const supabase = createServiceRoleClient() as any

  let query = supabase
    .from('forge_creator_audit_log')
    .select('id, actor_user_id, organization_id, action, entity_type, entity_id, before_value, after_value, reason, request_id, created_at', {
      count: 'exact'
    })

  if (company === 'platform') query = query.is('organization_id', null)
  else if (company) query = query.eq('organization_id', company)
  if (entity) query = query.eq('entity_type', entity)
  if (action) query = query.ilike('action', `%${action}%`)

  const from = (page - 1) * PAGE_SIZE

  const [{ data, error, count }, { data: tenants, error: tenantError }] = await Promise.all([
    query.order('created_at', { ascending: false }).order('id', { ascending: false }).range(from, from + PAGE_SIZE - 1),
    supabase.from('organizations').select('id, name').order('name')
  ])

  if (error) throw new Error(`Unable to load the audit log: ${error.message}`)
  if (tenantError) throw new Error(`Unable to load companies: ${tenantError.message}`)

  const rows: AuditRow[] = data || []
  const total: number = count || 0
  const lastPage = Math.max(1, Math.ceil(total / PAGE_SIZE))
  const tenantNames = new Map<string, string>((tenants || []).map((tenant: any) => [tenant.id, tenant.name]))
  const actorIds = [...new Set(rows.map(row => row.actor_user_id).filter((id): id is string => Boolean(id)))]

  const { data: actors, error: actorError } = await selectInChunks<any>(actorIds, chunk =>
    supabase.from('users').select('user_id, name, email').in('user_id', chunk).order('user_id')
  )

  if (actorError) throw new Error(`Unable to load audit actors: ${actorError.message}`)

  const actorNames = new Map<string, string>((actors || []).map((actor: any) => [actor.user_id, actor.name || actor.email || actor.user_id]))

  return (
    <div className='flex flex-col gap-6'>
      <div>
        <p className='text-primary text-sm font-semibold uppercase tracking-wide'>Forge Creator 2.0</p>
        <h1 className='text-textPrimary mt-1 text-3xl font-bold'>Audit Log</h1>
        <p className='text-textSecondary mt-2 max-w-3xl'>
          Changes recorded by Forge Creator and company administrators: who did what, to which record, with the value before and
          after. Read-only, newest first.
        </p>
      </div>

      <Card>
        <CardContent className='pt-6'>
          <form className='flex flex-wrap items-end gap-3' action={appPath('/admin/creator/audit')}>
            <label className='flex flex-col gap-1 text-sm'>
              <span className='text-textSecondary'>Company</span>
              <select name='company' defaultValue={company} className='border-input bg-card h-[38px] rounded-md border px-3'>
                <option value=''>All companies</option>
                <option value='platform'>Platform (no company)</option>
                {(tenants || []).map((tenant: any) => (
                  <option key={tenant.id} value={tenant.id}>
                    {tenant.name}
                  </option>
                ))}
              </select>
            </label>
            <label className='flex flex-col gap-1 text-sm'>
              <span className='text-textSecondary'>Record type</span>
              <Input name='entity' defaultValue={entity} placeholder='e.g. tenant_role' className='w-48' />
            </label>
            <label className='flex flex-col gap-1 text-sm'>
              <span className='text-textSecondary'>Action contains</span>
              <Input name='action' defaultValue={action} placeholder='e.g. update' className='w-48' />
            </label>
            <Button type='submit'>Filter</Button>
            <Button variant='outline' asChild>
              <Link href='/admin/creator/audit'>Clear</Link>
            </Button>
          </form>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{total.toLocaleString()} events</CardTitle>
          <CardDescription>
            Page {Math.min(page, lastPage)} of {lastPage}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {rows.length === 0 ? (
            <p className='text-textSecondary text-sm'>No audit events match.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>When</TableHead>
                  <TableHead>Company</TableHead>
                  <TableHead>Who</TableHead>
                  <TableHead>Action</TableHead>
                  <TableHead>Record</TableHead>
                  <TableHead>Details</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map(row => {
                  const before = formatJson(row.before_value)
                  const after = formatJson(row.after_value)

                  return (
                    <TableRow key={row.id}>
                      <TableCell className='whitespace-nowrap align-top text-sm'>{new Date(row.created_at).toLocaleString('en-US', { timeZone: 'UTC' })} UTC</TableCell>
                      <TableCell className='align-top text-sm'>
                        {row.organization_id ? tenantNames.get(row.organization_id) || row.organization_id : 'Platform'}
                      </TableCell>
                      <TableCell className='align-top text-sm'>
                        {row.actor_user_id ? actorNames.get(row.actor_user_id) || row.actor_user_id : 'System'}
                      </TableCell>
                      <TableCell className='align-top font-mono text-xs'>{row.action}</TableCell>
                      <TableCell className='align-top text-sm'>
                        <div className='font-mono text-xs'>{row.entity_type}</div>
                        {row.entity_id ? <div className='text-textSecondary break-all text-xs'>{row.entity_id}</div> : null}
                      </TableCell>
                      <TableCell className='max-w-md align-top text-sm'>
                        {row.reason ? <div className='mb-1'>Reason: {row.reason}</div> : null}
                        {before || after ? (
                          <details>
                            <summary className='text-primary cursor-pointer'>Before / after</summary>
                            <div className='mt-2 grid gap-2'>
                              {before ? (
                                <pre className='bg-muted max-h-64 overflow-auto rounded p-2 text-xs'>{`Before\n${before}`}</pre>
                              ) : null}
                              {after ? <pre className='bg-muted max-h-64 overflow-auto rounded p-2 text-xs'>{`After\n${after}`}</pre> : null}
                            </div>
                          </details>
                        ) : (
                          <span className='text-textSecondary'>—</span>
                        )}
                        {row.request_id ? <div className='text-textSecondary mt-1 text-xs'>Request {row.request_id}</div> : null}
                      </TableCell>
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>
          )}

          <div className='mt-4 flex items-center gap-2'>
            {page > 1 ? (
              <Button variant='outline' size='sm' asChild>
                <Link href={pageHref(search, page - 1)}>Newer</Link>
              </Button>
            ) : null}
            {page < lastPage ? (
              <Button variant='outline' size='sm' asChild>
                <Link href={pageHref(search, page + 1)}>Older</Link>
              </Button>
            ) : null}
          </div>
        </CardContent>
      </Card>
    </div>
  )
}

export default AuditPage
