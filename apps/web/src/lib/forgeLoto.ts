import { createServiceRoleClient } from '@repo/supabase/server'

import type { EffectivePermission } from '@/lib/forgeEffectiveAccess'
import { assetScopeFilter, assetWithinScope, getScopedAssets } from '@/lib/forgeAssets'
import { fetchAllRows } from '@/lib/forgeFetchAll'
import { byColumns, fetchInChunks, selectInChunks } from '@/lib/forgeInChunks'
import { organizationTimeZone } from '@/lib/forgeLotoAcknowledgments'
import { lockHolderFromKey, lockHolderKey, searchTermForIlike, type LockoutSearch } from '@/lib/forgeLotoList'
import { dayIn } from '@/lib/forgeLotoRules'
import { getScopedPersonnel } from '@/lib/forgePersonnel'
import { storage } from '@/lib/platform/storage'

export const lotoProcedureWithinScope = async ({
  organizationId,
  userId,
  scope,
  procedure
}: {
  organizationId: string
  userId: string
  scope: string | null
  procedure: {
    organization_id: string
    asset_id: string
  }
}) => {
  if (procedure.organization_id !== organizationId) return false

  const supabase = createServiceRoleClient() as any

  const { data: asset } = await supabase
    .from('forge_assets')
    .select('organization_id, custodian_user_id, location_id, division_id')
    .eq('organization_id', organizationId)
    .eq('id', procedure.asset_id)
    .maybeSingle()

  if (!asset) return false

  return assetWithinScope({
    organizationId,
    userId,
    scope,
    asset
  })
}

export const getScopedLotoProcedures = async ({
  organizationId,
  userId,
  permission,
  includeRetired = false
}: {
  organizationId: string
  userId: string
  permission: EffectivePermission
  includeRetired?: boolean
}) => {
  const supabase = createServiceRoleClient() as any

  const assets = await getScopedAssets({
    organizationId,
    userId,
    permission,
    includeRetired: true
  })

  const assetIds = assets.map((asset: any) => asset.id)

  if (!assetIds.length) return []

  return fetchInChunks(
    assetIds,
    chunk => {
      let query = supabase
        .from('forge_loto_procedures')
        .select('*, forge_assets(id, asset_number, name, status, condition, location_id, division_id, locations(name, code), divisions(name, code))')
        .eq('organization_id', organizationId)
        .in('asset_id', chunk)

      if (!includeRetired) query = query.neq('status', 'retired')

      return query.order('updated_at', { ascending: false }).order('id')
    },
    'Unable to load LOTO procedures',
    byColumns('-updated_at', 'id')
  )
}

/** Lockouts still on the equipment. */
const OPEN_LOCKOUT_STATUSES = ['in_progress', 'verified']

/**
 * The home dashboard's LOTO counts, counted in the database without loading the procedures: approved ones past their
 * review date (the rule of lotoReviewOverdue), ones in review, and open lockouts. Same record scope as
 * getScopedLotoProcedures and getScopedLockouts: that of the equipment, retired equipment included.
 */
export const getLotoDashboardCounts = async ({
  organizationId,
  userId,
  permission,
  today
}: {
  organizationId: string
  userId: string
  permission: EffectivePermission
  today: string
}) => {
  const inScope = await assetScopeFilter({ organizationId, userId, permission, prefix: 'forge_assets.' })

  if (!inScope) return { pastReview: 0, noReviewDate: 0, inReview: 0, openLockouts: 0 }

  const supabase = createServiceRoleClient() as any

  const count = async (table: string, filter: (query: any) => any) => {
    const { count: total, error } = await filter(
      inScope(
        supabase
          .from(table)
          .select('id, forge_assets!inner(id)', { count: 'exact', head: true })
          .eq('organization_id', organizationId)
          .eq('forge_assets.organization_id', organizationId)
      )
    )

    // A count request has no body, so some failures come back with no error, only without a count.
    if (error || typeof total !== 'number') throw new Error(`Unable to count ${table}: ${error?.message || 'no count returned'}`)

    return total
  }

  const [pastReview, noReviewDate, inReview, openLockouts] = await Promise.all([
    count('forge_loto_procedures', query => query.eq('status', 'approved').lt('next_review_date', today)),
    count('forge_loto_procedures', query => query.eq('status', 'approved').is('next_review_date', null)),
    count('forge_loto_procedures', query => query.eq('status', 'review')),
    count('forge_loto_applications', query => query.in('status', OPEN_LOCKOUT_STATUSES))
  ])

  return { pastReview, noReviewDate, inReview, openLockouts }
}

export const getLotoProcedureDetail = async ({
  organizationId,
  procedureId
}: {
  organizationId: string
  procedureId: string
}) => {
  const supabase = createServiceRoleClient() as any

  const [
    { data: energySources, error: energyError },
    { data: steps, error: stepsError },
    { data: reviews, error: reviewsError },
    { data: applications, error: applicationsError },
    { data: versions, error: versionsError }
  ] = await Promise.all([
    supabase
      .from('forge_loto_energy_sources')
      .select('*')
      .eq('organization_id', organizationId)
      .eq('procedure_id', procedureId)
      .order('sort_order'),
    supabase
      .from('forge_loto_steps')
      .select('*')
      .eq('organization_id', organizationId)
      .eq('procedure_id', procedureId)
      .order('sort_order'),
    supabase
      .from('forge_loto_reviews')
      .select('*')
      .eq('organization_id', organizationId)
      .eq('procedure_id', procedureId)
      .order('reviewed_at', { ascending: false }),
    supabase
      .from('forge_loto_applications')
      .select('*')
      .eq('organization_id', organizationId)
      .eq('procedure_id', procedureId)
      .order('started_at', { ascending: false }),
    supabase
      .from('forge_loto_procedure_versions')
      .select('id, revision_number, created_at, created_by')
      .eq('organization_id', organizationId)
      .eq('procedure_id', procedureId)
      .order('revision_number', { ascending: false })
  ])

  if (energyError) throw new Error('Unable to load LOTO energy sources: ' + energyError.message)
  if (stepsError) throw new Error('Unable to load LOTO steps: ' + stepsError.message)
  if (reviewsError) throw new Error('Unable to load LOTO reviews: ' + reviewsError.message)
  if (applicationsError) throw new Error('Unable to load LOTO applications: ' + applicationsError.message)
  if (versionsError) throw new Error('Unable to load LOTO versions: ' + versionsError.message)

  return {
    energySources: energySources || [],
    steps: steps || [],
    reviews: reviews || [],
    applications: applications || [],
    versions: versions || []
  }
}

export const getScopedLotoAssets = async ({
  organizationId,
  userId,
  permission
}: {
  organizationId: string
  userId: string
  permission: EffectivePermission
}) => {
  return getScopedAssets({
    organizationId,
    userId,
    permission,
    includeRetired: false
  })
}

// ---------------------------------------------------------------------------
// Port slice 4: photos, returns, settings, lockouts and the public QR view
// ---------------------------------------------------------------------------

export type LotoPhoto = {
  id: string
  procedure_id: string
  energy_source_id: string | null
  file_name: string
  content_type: string
  caption: string | null
  annotations: unknown
  sort_order: number
  url: string | null
}

/** Photos for procedures with short-lived signed links. Callers check access first. */
export const getLotoPhotos = async ({
  organizationId,
  procedureIds
}: {
  organizationId: string
  procedureIds: string[]
}): Promise<LotoPhoto[]> => {
  if (!procedureIds.length) return []

  const supabase = createServiceRoleClient() as any

  const data = await fetchInChunks(
    procedureIds,
    chunk =>
      supabase
        .from('forge_loto_photos')
        .select('id, procedure_id, energy_source_id, storage_path, file_name, content_type, caption, annotations, sort_order, created_at')
        .eq('organization_id', organizationId)
        .in('procedure_id', chunk)
        .order('sort_order')
        .order('created_at')
        .order('id'),
    'Unable to load LOTO photos',
    byColumns('sort_order', 'created_at', 'id')
  )

  return Promise.all(
    data.map(async (photo: any) => {
      const { url } = await storage().createSignedUrl('forge-loto', photo.storage_path, 60 * 30)

      return {
        id: photo.id,
        procedure_id: photo.procedure_id,
        energy_source_id: photo.energy_source_id,
        file_name: photo.file_name,
        content_type: photo.content_type,
        caption: photo.caption,
        annotations: photo.annotations,
        sort_order: photo.sort_order,
        url
      }
    })
  )
}

export const getLotoReviewReturns = async ({ organizationId, procedureId }: { organizationId: string; procedureId: string }) => {
  const supabase = createServiceRoleClient() as any

  const { data } = await supabase
    .from('forge_loto_review_returns')
    .select('*')
    .eq('organization_id', organizationId)
    .eq('procedure_id', procedureId)
    .order('returned_at', { ascending: false })

  return (data || []) as Array<{ id: string; revision_number: number; notes: string; returned_by: string | null; returned_at: string }>
}

export type LotoSettings = {
  organization_id: string
  authorized_course_id: string | null
  require_authorized_training: boolean
  forge_training_courses: { id: string; title: string; course_code: string | null } | null
}

export const getLotoSettings = async (organizationId: string): Promise<LotoSettings> => {
  const supabase = createServiceRoleClient() as any

  const { data } = await supabase
    .from('forge_loto_settings')
    .select('*, forge_training_courses(id, title, course_code)')
    .eq('organization_id', organizationId)
    .maybeSingle()

  return data || { organization_id: organizationId, authorized_course_id: null, require_authorized_training: false, forge_training_courses: null }
}

const LOCKOUT_SELECT =
  '*, forge_loto_procedures(id, procedure_number, title, status, revision_number), forge_assets(id, asset_number, name, location_id, division_id, custodian_user_id, locations(name, code)), forge_loto_application_locks(id, personnel_id, holder_name, lock_tag_id, applied_at, applied_by, removed_at, removed_by, removal_note)'

/** Lockouts on assets the user can see. `open` = issued or verified; `history` = the last 200 completed or canceled; `all` = every lockout (reports). */
export const getScopedLockouts = async ({
  organizationId,
  userId,
  permission,
  view,
  search
}: {
  organizationId: string
  userId: string
  permission: EffectivePermission
  view: 'open' | 'history' | 'all'
  search?: LockoutSearch
}) => {
  const assets = await getScopedAssets({ organizationId, userId, permission, includeRetired: true })
  let assetIds: string[] = assets.map((asset: any) => asset.id)

  if (search?.asset) assetIds = assetIds.filter(id => id === search.asset)
  if (!assetIds.length) return []

  const supabase = createServiceRoleClient() as any
  const inScope = new Set(assetIds)

  // A company can have thousands of assets, too many for one URL, so the lockout query runs per slice of asset ids.
  // Id lists found by the searches below are grouped by asset, so each slice only carries the ids on its own assets.
  // Filters are kept as steps so the query can be rebuilt for each slice and page.
  const filters: ((query: any, chunk: Set<string>) => any)[] = []

  /** Ids per asset, from rows carrying the id and its asset. */
  const idsByAsset = (rows: Array<{ id: string; asset_id: string | null }>) => {
    const map = new Map<string, Set<string>>()

    for (const row of rows) {
      if (!row.asset_id || !inScope.has(row.asset_id)) continue
      if (!map.has(row.asset_id)) map.set(row.asset_id, new Set())
      map.get(row.asset_id)!.add(row.id)
    }

    return map
  }

  const idsIn = (map: Map<string, Set<string>>, chunk: Set<string>) => [...chunk].flatMap(assetId => [...(map.get(assetId) || [])])

  if (search?.procedure) filters.push(query => query.eq('procedure_id', search.procedure))

  // Lock holder: lockouts where that person (or typed name) held a lock at any point.
  const holder = search?.holder ? lockHolderFromKey(search.holder) : null

  if (holder) {
    const lockRows = await fetchAllRows(() => {
      const locks = supabase.from('forge_loto_application_locks').select('id, application_id, forge_loto_applications!inner(asset_id)').eq('organization_id', organizationId)

      return ('personnelId' in holder
        ? locks.eq('personnel_id', holder.personnelId)
        : locks.is('personnel_id', null).ilike('holder_name', holder.name.replace(/\*/g, '').replace(/[\\%_]/g, match => '\\' + match))
      ).order('id')
    }, 'Unable to search lockouts')

    const held = idsByAsset(lockRows.map((row: any) => ({ id: row.application_id, asset_id: row.forge_loto_applications?.asset_id })))

    if (!held.size) return []

    // Only assets where that holder had a lock can match.
    assetIds = assetIds.filter(id => held.has(id))
    filters.push((query, chunk) => query.in('id', idsIn(held, chunk)))
  }

  // Text: lockout number, work, equipment, procedure, holder name or lock / tag ID.
  const term = search?.q ? searchTermForIlike(search.q) : ''

  if (term) {
    const like = `%${term}%`

    const [{ data: lockRows }, { data: procedureRows }] = await Promise.all([
      supabase
        .from('forge_loto_application_locks')
        .select('application_id, forge_loto_applications!inner(asset_id)')
        .eq('organization_id', organizationId)
        .or(`holder_name.ilike.${like},lock_tag_id.ilike.${like}`)
        .limit(1000),

      // Procedures on assets in scope; the scope is checked below rather than sent as an asset id list.
      supabase
        .from('forge_loto_procedures')
        .select('id, asset_id')
        .eq('organization_id', organizationId)
        .or(`procedure_number.ilike.${like},title.ilike.${like}`)
        .limit(1000)
    ])

    const lower = term.toLowerCase()

    const matchingAssets = assets
      .filter((asset: any) => inScope.has(asset.id))
      .filter((asset: any) => [asset.name, asset.asset_number].some(value => String(value || '').toLowerCase().includes(lower)))
      .map((asset: any) => asset.id as string)

    const lockIds = idsByAsset((lockRows || []).map((row: any) => ({ id: row.application_id, asset_id: row.forge_loto_applications?.asset_id })))
    const procedureIds = idsByAsset(procedureRows || [])

    filters.push((query, chunk) => {
      const clauses = [`lockout_number.ilike.${like}`, `work_description.ilike.${like}`]
      const chunkLocks = idsIn(lockIds, chunk)
      const chunkProcedures = idsIn(procedureIds, chunk)
      const chunkAssets = matchingAssets.filter(id => chunk.has(id))

      if (chunkLocks.length) clauses.push(`id.in.(${chunkLocks.join(',')})`)
      if (chunkProcedures.length) clauses.push(`procedure_id.in.(${chunkProcedures.join(',')})`)
      if (chunkAssets.length) clauses.push(`asset_id.in.(${chunkAssets.join(',')})`)

      return query.or(clauses.join(','))
    })
  }

  const build = (chunk: string[]) => {
    const slice = new Set(chunk)

    return filters.reduce(
      (query, apply) => apply(query, slice),
      supabase.from('forge_loto_applications').select(LOCKOUT_SELECT).eq('organization_id', organizationId).in('asset_id', chunk)
    )
  }

  const newest = byColumns('-started_at', 'id')
  const ordered = (query: any) => query.order('started_at', { ascending: false }).order('id')

  // `all` (reports): every status, each slice paged past the API's 1,000-row cap.
  if (view === 'all') return fetchInChunks(assetIds, chunk => ordered(build(chunk)), 'Unable to load lockouts', newest)

  // `history`: the newest 200 of each slice hold the newest 200 overall.
  if (view === 'history') {
    const rows = await fetchInChunks(assetIds, chunk => ordered(build(chunk).in('status', ['completed', 'canceled'])).limit(200), 'Unable to load lockouts', newest)

    return rows.slice(0, 200)
  }

  return fetchInChunks(assetIds, chunk => ordered(build(chunk).in('status', OPEN_LOCKOUT_STATUSES)), 'Unable to load lockouts', newest)
}

/** Choices for the lockout search: lock holders, equipment and procedures that have had lockouts in scope. */
export const getLockoutSearchOptions = async ({
  organizationId,
  userId,
  permission
}: {
  organizationId: string
  userId: string
  permission: EffectivePermission
}) => {
  const empty = { holders: [], assets: [], procedures: [] } as {
    holders: Array<{ id: string; name: string }>
    assets: Array<{ id: string; name: string }>
    procedures: Array<{ id: string; name: string }>
  }

  const assets = await getScopedAssets({ organizationId, userId, permission, includeRetired: true })
  const assetIds = assets.map((asset: any) => asset.id)

  if (!assetIds.length) return empty

  const supabase = createServiceRoleClient() as any

  const rows = await fetchInChunks(
    assetIds,
    chunk =>
      supabase
        .from('forge_loto_applications')
        .select('id, asset_id, forge_assets(asset_number, name), forge_loto_procedures(id, procedure_number, title), forge_loto_application_locks(personnel_id, holder_name)')
        .eq('organization_id', organizationId)
        .in('asset_id', chunk)
        .order('id'),
    'Unable to load lockout search options'
  )

  const data = rows.slice(0, 5000)
  const holders = new Map<string, string>()
  const assetMap = new Map<string, string>()
  const procedureMap = new Map<string, string>()

  for (const row of data || []) {
    if (row.forge_assets) assetMap.set(row.asset_id, [row.forge_assets.asset_number, row.forge_assets.name].filter(Boolean).join(' · '))
    if (row.forge_loto_procedures) procedureMap.set(row.forge_loto_procedures.id, `${row.forge_loto_procedures.procedure_number} · ${row.forge_loto_procedures.title}`)

    for (const lock of row.forge_loto_application_locks || []) {
      const key = lockHolderKey(lock)

      if (!holders.has(key)) holders.set(key, lock.holder_name || 'Unnamed')
    }
  }

  const sorted = (map: Map<string, string>) =>
    Array.from(map, ([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }))

  return { holders: sorted(holders), assets: sorted(assetMap), procedures: sorted(procedureMap) }
}

export const getLockoutDetail = async ({ organizationId, lockoutId }: { organizationId: string; lockoutId: string }) => {
  const supabase = createServiceRoleClient() as any

  const { data, error } = await supabase
    .from('forge_loto_applications')
    .select(LOCKOUT_SELECT)
    .eq('organization_id', organizationId)
    .eq('id', lockoutId)
    .maybeSingle()

  if (error) throw new Error('Unable to load lockout: ' + error.message)

  if (data?.forge_loto_application_locks) {
    data.forge_loto_application_locks.sort((a: any, b: any) => String(a.applied_at).localeCompare(String(b.applied_at)))
  }

  return data || null
}

/** Display names for auth users (who verified, who removed a lock), from personnel then profiles. */
export const getUserNames = async ({ organizationId, userIds }: { organizationId: string; userIds: Array<string | null | undefined> }) => {
  const ids = Array.from(new Set(userIds.filter((id): id is string => Boolean(id))))
  const names: Record<string, string> = {}

  if (!ids.length) return names

  const supabase = createServiceRoleClient() as any

  const { data: people } = await selectInChunks<any>(ids, chunk =>
    supabase.from('forge_personnel').select('auth_user_id, first_name, last_name').eq('organization_id', organizationId).in('auth_user_id', chunk).order('id')
  )

  for (const person of people || []) names[person.auth_user_id] = `${person.first_name} ${person.last_name}`.trim()

  const missing = ids.filter(id => !names[id])

  if (missing.length) {
    const { data: users } = await selectInChunks<any>(missing, chunk => supabase.from('users').select('user_id, name, email').in('user_id', chunk).order('user_id'))

    for (const user of users || []) names[user.user_id] = user.name || user.email || 'User'
  }

  return names
}

/** Today in the company's time zone (YYYY-MM-DD), for approval, effective and review dates. */
export const lotoToday = async (organizationId: string) => dayIn(await organizationTimeZone(organizationId))

/**
 * People who can be picked as lock holders (within the executor's personnel scope), with whether they
 * hold current authorized-employee training when the tenant requires it (null when not required).
 */
export const getLockHolderOptions = async ({
  organizationId,
  userId,
  permission
}: {
  organizationId: string
  userId: string
  permission: EffectivePermission
}) => {
  const [people, settings] = await Promise.all([
    getScopedPersonnel({ organizationId, userId, permission }),
    getLotoSettings(organizationId)
  ])

  const active = (people || []).filter((person: any) => (person.employment_status || 'active') === 'active')
  const required = settings.require_authorized_training && settings.authorized_course_id
  let authorized = new Set<string>()

  if (required && active.length) {
    const supabase = createServiceRoleClient() as any
    const today = await lotoToday(organizationId)

    const { data } = await selectInChunks<any>(
      active.map((person: any) => person.id),
      chunk =>
        supabase
          .from('forge_training_completions')
          .select('personnel_id, expires_at')
          .eq('organization_id', organizationId)
          .eq('course_id', settings.authorized_course_id)
          .eq('approval_status', 'approved')
          .is('archived_at', null)
          .in('result', ['passed', 'completed'])
          .in('personnel_id', chunk)
          .order('id')
    )

    authorized = new Set((data || []).filter((row: any) => !row.expires_at || row.expires_at >= today).map((row: any) => row.personnel_id))
  }

  return {
    trainingRequired: required ? settings.forge_training_courses?.title || 'authorized employee' : null,
    options: active.map((person: any) => ({
      id: person.id as string,
      name: `${person.first_name} ${person.last_name}`.trim(),
      employeeNumber: (person.employee_number as string | null) || null,
      authorized: required ? authorized.has(person.id) : null
    }))
  }
}

/** Procedures on one asset, newest first. Used on the asset page. */
export const getLotoProceduresForAsset = async ({ organizationId, assetId }: { organizationId: string; assetId: string }) => {
  const supabase = createServiceRoleClient() as any

  const { data } = await supabase
    .from('forge_loto_procedures')
    .select('id, procedure_number, title, status, revision_number, next_review_date, forge_loto_applications(id, status)')
    .eq('organization_id', organizationId)
    .eq('asset_id', assetId)
    .order('updated_at', { ascending: false })

  return data || []
}

const PUBLIC_LOTO_COLUMNS =
  'id, procedure_number, title, description, status, revision_number, effective_date, next_review_date, required_ppe, special_precautions, precautions, restoration_notes, print_purpose, print_scope, print_enforcement, shutdown_sequence, restore_sequence, restoration_checks, forge_loto_energy_sources(*), forge_loto_steps(*), forge_loto_applications(status)'

/**
 * What a public LOTO sticker shows: the asset's approved procedures, or (procedureId, a QR copied from a 1.0 sticker
 * on one procedure) that one procedure whatever its status, as 1.0 showed it. With energy sources, steps and photos;
 * people, lockout history and review notes are not included.
 */
export const getPublicLotoForAsset = async ({ organizationId, assetId, procedureId }: { organizationId: string; assetId?: string; procedureId?: string }) => {
  const supabase = createServiceRoleClient() as any

  if (procedureId && !assetId) {
    const { data: owner } = await supabase.from('forge_loto_procedures').select('asset_id').eq('organization_id', organizationId).eq('id', procedureId).maybeSingle()

    if (!owner) return null
    assetId = owner.asset_id as string
  }

  let procedureQuery = supabase.from('forge_loto_procedures').select(PUBLIC_LOTO_COLUMNS).eq('organization_id', organizationId).eq('asset_id', assetId)

  procedureQuery = procedureId ? procedureQuery.eq('id', procedureId) : procedureQuery.eq('status', 'approved')

  const [{ data: asset }, { data: organization }, { data: procedures }] = await Promise.all([
    supabase
      .from('forge_assets')
      .select('id, asset_number, name, locations(name), divisions(name)')
      .eq('organization_id', organizationId)
      .eq('id', assetId)
      .maybeSingle(),
    supabase.from('organizations').select('name').eq('id', organizationId).maybeSingle(),
    procedureQuery.order('procedure_number')
  ])

  if (!asset) return null

  const list = (procedures || []).map((procedure: any) => {
    const { forge_loto_applications: applications, ...rest } = procedure

    return {
      ...rest,
      lockedOut: (applications || []).some((item: any) => item.status === 'in_progress' || item.status === 'verified'),
      forge_loto_energy_sources: [...(procedure.forge_loto_energy_sources || [])].sort((a: any, b: any) => a.sort_order - b.sort_order),
      forge_loto_steps: [...(procedure.forge_loto_steps || [])].sort((a: any, b: any) => a.sort_order - b.sort_order)
    }
  })

  const photos = await getLotoPhotos({ organizationId, procedureIds: list.map((item: any) => item.id) })

  return { asset, organizationName: organization?.name || '', procedures: list, photos }
}
