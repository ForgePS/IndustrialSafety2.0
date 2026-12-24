import type { Metadata } from 'next'

import { createServiceRoleClient } from '@repo/supabase/server'

import LotoList from './LotoList'
import type { LotoListItem } from './LotoList'
import LotoTabs from './LotoTabs'
import { selectInChunks } from '@/lib/forgeInChunks'
import { getScopedLotoProcedures, lotoToday } from '@/lib/forgeLoto'
import { distinctOptions, filterLotoRows, lotoListStats, paginate, parseLotoListParams, sortLotoRows } from '@/lib/forgeLotoList'
import { isOpenLockout } from '@/lib/forgeLotoRules'
import { getEffectiveLookup } from '@/lib/forgeLookups'
import RecordLabelButton, { canPrintLabels, qrLinks } from '@/components/printing/RecordLabelButton'
import { LOTO_DEFAULTS, lotoLabel } from '@/lib/forgeModuleLabels'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

export const metadata: Metadata = { title: 'Lockout / Tagout' }

const LotoPage = async ({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) => {
  const context = await requireTenantPermission('loto.view')
  const organizationId = context.activeOrganization.id
  const params = parseLotoListParams(await searchParams)

  // Retired procedures are loaded too so they can be shown on request; the default view hides them.
  const [records, statusLookup, today] = await Promise.all([
    getScopedLotoProcedures({
      organizationId,
      userId: context.user.id,
      permission: context.permission,
      includeRetired: true
    }),
    getEffectiveLookup({ organizationId, lookupKey: 'loto.status' }),
    lotoToday(organizationId)
  ])

  const ids = records.map((record: any) => record.id)

  const supabase = createServiceRoleClient() as any

  const { data: open } = await selectInChunks<any>(ids, chunk =>
    supabase.from('forge_loto_applications').select('procedure_id, status').eq('organization_id', organizationId).in('procedure_id', chunk).in('status', ['in_progress', 'verified']).order('id')
  )

  const openRows = (open || []).filter((row: any) => isOpenLockout(row.status))
  const lockedOut = new Set(openRows.map((row: any) => row.procedure_id))
  const allowed = (key: string) => context.access.effective.some(item => item.permissionKey === key && item.allowed)

  const procedures: LotoListItem[] = records.map((record: any) => ({
    id: record.id,
    procedure_number: record.procedure_number,
    title: record.title,
    status: record.status,
    revision_number: Number(record.revision_number || 1),
    next_review_date: record.next_review_date,
    effective_date: record.effective_date,
    updated_at: record.updated_at || null,
    assetName: record.forge_assets?.name || null,
    assetNumber: record.forge_assets?.asset_number || null,
    locationId: record.forge_assets?.location_id || null,
    locationName: record.forge_assets?.locations?.name || null,
    divisionId: record.forge_assets?.division_id || null,
    divisionName: record.forge_assets?.divisions?.name || null,
    lockedOut: lockedOut.has(record.id)
  }))

  const current = procedures.filter(item => item.status !== 'retired')
  const filtered = sortLotoRows(filterLotoRows(procedures, params), params.sort, params.dir)
  const paged = paginate(filtered, params.page, params.size)

  // Slice 32c: labels for the procedures on this page, each with its equipment's LOTO QR code when it has one.
  let printLabels = null

  if (paged.rows.length && (await canPrintLabels())) {
    const byId = new Map(records.map((record: any) => [record.id, record]))
    const assetIds = [...new Set(paged.rows.map(row => (byId.get(row.id) as any)?.forge_assets?.id).filter(Boolean))] as string[]
    const qr = await qrLinks(organizationId, 'asset', assetIds, 'loto_view')

    printLabels = (
      <RecordLabelButton
        module='loto'
        recordType='loto_procedure'
        label={paged.rows.length === 1 ? 'Print label' : `Print ${paged.rows.length} labels`}
        items={paged.rows.map(row => {
          const record = byId.get(row.id) as any

          return lotoLabel(record, { equipment: row.assetName, qr: record?.forge_assets?.id ? qr.get(record.forge_assets.id) : null, description: record?.description })
        })}
        defaultIncluded={LOTO_DEFAULTS}
      />
    )
  }

  return (
    <LotoList
      printLabels={printLabels}
      procedures={paged.rows}
      paging={{ page: paged.page, pageCount: paged.pageCount, total: paged.total, from: paged.from, to: paged.to }}
      params={{ ...params, page: paged.page }}
      today={today}
      stats={lotoListStats(procedures, openRows.length)}
      locationOptions={distinctOptions(current.map(item => ({ id: item.locationId, name: item.locationName })))}
      divisionOptions={distinctOptions(current.map(item => ({ id: item.divisionId, name: item.divisionName })))}
      canCreate={allowed('loto.create')}
      canRetire={allowed('loto.retire')}
      statusLabels={Object.fromEntries(statusLookup.options.map(option => [option.key, option.label]))}
      tabs={<LotoTabs active='procedures' showSettings={allowed('loto.settings')} showAcknowledgments={allowed('forms.view')} />}
    />
  )
}

export default LotoPage
