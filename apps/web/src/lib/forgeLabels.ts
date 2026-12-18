import 'server-only'

import { createServiceRoleClient } from '@repo/supabase/server'

import type { LabelField, LabelLayout } from '@/lib/forgeLabelRender'
import { normalizeFields, normalizeLayout } from '@/lib/forgeLabelRender'
import { tenantPermissionOrNull } from '@/lib/forgeLotoServer'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

/**
 * Port slice 32a: Labels & Printing data (templates, their versions and media profiles). Pages and actions check
 * printing.* first; the rules for versions (one draft, publish archives the last, published never changes) are in the
 * database (20270120100000_s32a_label_templates.sql).
 */

const db = () => createServiceRoleClient() as any

export const PRINTING_KEYS = { view: 'printing.view', print: 'printing.print', templates: 'printing.templates', manage: 'printing.manage' } as const

const has = (access: { effective: { permissionKey: string; allowed: boolean }[] }, key: string) =>
  access.effective.some(item => item.permissionKey === key && item.allowed)

/** For the Labels & Printing pages: the signed-in person and what they can do. Redirects without printing.view. */
export const printingPage = async () => {
  const context = await requireTenantPermission(PRINTING_KEYS.view)

  return {
    organizationId: context.activeOrganization.id as string,
    userId: context.user.id as string,
    organizationName: context.activeOrganization.name as string,
    canPrint: has(context.access, PRINTING_KEYS.print) || has(context.access, PRINTING_KEYS.templates),
    canTemplates: has(context.access, PRINTING_KEYS.templates),
    canManage: has(context.access, PRINTING_KEYS.manage)
  }
}

export type PrintingPage = Awaited<ReturnType<typeof printingPage>>

/** For server actions and route handlers: the person, if they hold the permission, or null. */
export const printingSession = async (key: (typeof PRINTING_KEYS)[keyof typeof PRINTING_KEYS]) => {
  const context = await tenantPermissionOrNull(key)

  if (!context) return null

  return { organizationId: context.activeOrganization.id as string, userId: context.user.id as string }
}

export type PrintingSession = NonNullable<Awaited<ReturnType<typeof printingSession>>>

/** Database messages people can read; anything technical becomes the fallback. */
export const friendlyError = (error: { message?: string } | null | undefined, fallback: string) => {
  const message = String(error?.message || '')

  if (!message || /violates|duplicate key|syntax|function|column|relation|permission denied for/i.test(message)) return fallback

  return message
}

// ---------------------------------------------------------------------------
// Media profiles
// ---------------------------------------------------------------------------

export type MediaProfile = {
  id: string
  name: string
  manufacturer: string
  printer_model: string
  part_number: string | null
  width_in: number
  height_in: number
  continuous: boolean
  die_cut: boolean
  printable_width_in: number | null
  printable_height_in: number | null
  orientation: string | null
  archived_at: string | null
}

const MEDIA_COLUMNS =
  'id, name, manufacturer, printer_model, part_number, width_in, height_in, continuous, die_cut, printable_width_in, printable_height_in, orientation, archived_at'

const toMedia = (row: any): MediaProfile => ({
  ...row,
  width_in: Number(row.width_in),
  height_in: Number(row.height_in),
  printable_width_in: row.printable_width_in == null ? null : Number(row.printable_width_in),
  printable_height_in: row.printable_height_in == null ? null : Number(row.printable_height_in)
})

/** The company's media profiles; a company without any gets 1.0's Brady defaults first. */
export const listMedia = async (organizationId: string, includeArchived = false): Promise<MediaProfile[]> => {
  await db().rpc('forge_label_media_defaults', { p_organization_id: organizationId })
  let query = db().from('forge_label_media_profiles').select(MEDIA_COLUMNS).eq('organization_id', organizationId)

  if (!includeArchived) query = query.is('archived_at', null)
  const { data, error } = await query.order('name')

  if (error) throw new Error('Unable to load media profiles.')

  return (data || []).map(toMedia)
}

export const loadMedia = async (organizationId: string, id: string) => {
  const { data } = await db().from('forge_label_media_profiles').select(MEDIA_COLUMNS).eq('organization_id', organizationId).eq('id', id).maybeSingle()

  return data ? toMedia(data) : null
}

// ---------------------------------------------------------------------------
// Templates and versions
// ---------------------------------------------------------------------------

export type TemplateVersion = {
  id: string
  template_id: string
  version: number
  status: 'draft' | 'published' | 'archived'
  width_in: number
  height_in: number
  dpi: number
  layout: LabelLayout
  fields: LabelField[]
  published_at: string | null
  created_at: string
  updated_at: string
}

export type LabelTemplate = {
  id: string
  code: string
  name: string
  category: string
  description: string | null
  enabled: boolean
  archived_at: string | null
  updated_at: string
}

export type TemplateSummary = LabelTemplate & {
  published: Pick<TemplateVersion, 'id' | 'version' | 'width_in' | 'height_in'> & { kind: string } | null
  draft: Pick<TemplateVersion, 'id' | 'version'> | null
}

const TEMPLATE_COLUMNS = 'id, code, name, category, description, enabled, archived_at, updated_at'
const VERSION_COLUMNS = 'id, template_id, version, status, width_in, height_in, dpi, layout, fields, published_at, created_at, updated_at'

export const toVersion = (row: any): TemplateVersion => ({
  ...row,
  width_in: Number(row.width_in),
  height_in: Number(row.height_in),
  dpi: Number(row.dpi),
  layout: normalizeLayout(row.layout),
  fields: normalizeFields(row.fields)
})

/** Templates with their published and draft versions, for the list. */
export const listTemplates = async (organizationId: string, includeArchived = false): Promise<TemplateSummary[]> => {
  let query = db().from('forge_label_templates').select(TEMPLATE_COLUMNS).eq('organization_id', organizationId)

  if (!includeArchived) query = query.is('archived_at', null)
  const { data: templates, error } = await query.order('category').order('name')

  if (error) throw new Error('Unable to load label templates.')
  if (!templates?.length) return []

  const { data: versions } = await db()
    .from('forge_label_template_versions')
    .select('id, template_id, version, status, width_in, height_in, layout->>kind')
    .eq('organization_id', organizationId)
    .in('status', ['draft', 'published'])
    .in('template_id', templates.map((row: any) => row.id))

  return templates.map((template: any) => {
    const mine = (versions || []).filter((row: any) => row.template_id === template.id)
    const published = mine.find((row: any) => row.status === 'published')
    const draft = mine.find((row: any) => row.status === 'draft')

    return {
      ...template,
      published: published
        ? { id: published.id, version: published.version, width_in: Number(published.width_in), height_in: Number(published.height_in), kind: published.kind || 'ELEMENTS' }
        : null,
      draft: draft ? { id: draft.id, version: draft.version } : null
    }
  })
}

export const loadTemplate = async (organizationId: string, id: string) => {
  const { data: template } = await db().from('forge_label_templates').select(TEMPLATE_COLUMNS).eq('organization_id', organizationId).eq('id', id).maybeSingle()

  if (!template) return null

  const { data: versions } = await db()
    .from('forge_label_template_versions')
    .select(VERSION_COLUMNS)
    .eq('organization_id', organizationId)
    .eq('template_id', id)
    .order('version', { ascending: false })

  const all = (versions || []).map(toVersion) as TemplateVersion[]

  return {
    template: template as LabelTemplate,
    versions: all,
    draft: all.find(version => version.status === 'draft') || null,
    published: all.find(version => version.status === 'published') || null
  }
}

export type LoadedTemplate = NonNullable<Awaited<ReturnType<typeof loadTemplate>>>

/** A version of a template, by id or number; without either, the published one, else the draft. */
export const pickVersion = (loaded: LoadedTemplate, which?: string | null) => {
  if (which && /^\d+$/.test(which)) return loaded.versions.find(version => version.version === Number(which)) || null
  if (which) return loaded.versions.find(version => version.id === which) || null

  return loaded.published || loaded.draft || null
}

export const rpc = async (fn: string, args: Record<string, unknown>, fallback: string) => {
  const { data, error } = await db().rpc(fn, args)

  return error ? { data: null, error: friendlyError(error, fallback) } : { data, error: null as string | null }
}

export const labelDb = db
