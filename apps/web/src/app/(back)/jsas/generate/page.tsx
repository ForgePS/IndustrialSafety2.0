import type { Metadata } from 'next'
import { createServiceRoleClient } from '@repo/supabase/server'

import JsaGenerator from './JsaGenerator'
import { getForgeAiRuntimeContext } from '@/lib/forgeAiRuntime'
import { listJsas } from '@/lib/forgeJsa'
import { getEffectiveLookup } from '@/lib/forgeLookups'
import { getScopedPersonnel } from '@/lib/forgePersonnel'
import { ensureTenantDefaultRiskMatrix, getRiskMatrix } from '@/lib/forgeRiskMatrix'
import { getTenantScopeAssignments } from '@/lib/forgeScope'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

export const metadata: Metadata = { title: 'JSA Generator' }

const label = (item: { name: string; code?: string | null }) => (item.code ? item.name + ' (' + item.code + ')' : item.name)

const JsaGeneratorPage = async () => {
  const context = await requireTenantPermission('jsa_jha.create')
  const organizationId = context.activeOrganization.id
  const supabase = createServiceRoleClient() as any

  const assignPermission = context.access.effective.find(item => item.permissionKey === 'jsa_jha.assign' && item.allowed)
  const viewPermission = context.access.effective.find(item => item.permissionKey === 'jsa_jha.view' && item.allowed)
  const resourcePermission = (assignPermission || context.permission) as any

  const ensured = await ensureTenantDefaultRiskMatrix({ organizationId, actorUserId: context.user.id })

  const [matrix, categories, personnel, { data: allLocations }, { data: allDivisions }, assignments, templates, runtime] =
    await Promise.all([
      ensured.ok ? getRiskMatrix(ensured.matrixId) : Promise.resolve(null),
      getEffectiveLookup({ organizationId, lookupKey: 'jsa_jha.hazard_category' }),
      getScopedPersonnel({ organizationId, userId: context.user.id, permission: resourcePermission }),
      supabase.from('locations').select('id, name, code').eq('organization_id', organizationId).eq('is_active', true).order('name'),
      supabase.from('divisions').select('id, name, code').eq('organization_id', organizationId).eq('is_active', true).order('name'),
      getTenantScopeAssignments({ organizationId, userId: context.user.id }),
      viewPermission
        ? listJsas({ organizationId, userId: context.user.id, permission: viewPermission })
        : Promise.resolve([]),
      getForgeAiRuntimeContext()
    ])

  if (!matrix) {
    return <div className='rounded-lg border p-6'>The risk matrix for this organization is not configured.</div>
  }

  const scope = resourcePermission.scope
  const locations = scope === 'organization' ? allLocations || [] : (allLocations || []).filter((item: any) => assignments.locationIds.includes(item.id))
  const divisions = scope === 'organization' ? allDivisions || [] : (allDivisions || []).filter((item: any) => assignments.divisionIds.includes(item.id))

  const levelById = (rows: Array<{ id: string; level_key: string }>) => new Map(rows.map(row => [row.id, row.level_key]))
  const likelihoodById = levelById(matrix.likelihoodLevels)
  const severityById = levelById(matrix.severityLevels)
  const bandById = new Map(matrix.bands.map(band => [band.id, band]))

  const aiAvailable =
    !('error' in runtime) &&
    runtime.activeOrganization.id === organizationId &&
    runtime.capabilities.some((capability: any) => capability.capability_key === 'suggest_jsa_hazards')

  return (
    <div className='flex flex-col gap-6'>
      <div>
        <p className='text-primary text-sm font-semibold uppercase tracking-wide'>
          {context.activeOrganization.name} / JSA / JHA
        </p>
        <h1 className='text-textPrimary mt-1 text-3xl font-bold'>JSA Generator</h1>
        <p className='text-textSecondary mt-2 max-w-3xl'>
          Start from a common task, one of your JSA templates or a blank sheet. Walk the job with the crew and change every
          step, hazard and control to match today&apos;s work. The JSA is saved as a draft for review and approval.
        </p>
      </div>

      <JsaGenerator
        aiAvailable={aiAvailable}
        canAssign={Boolean(assignPermission)}
        categories={categories.options.map(option => ({ key: option.key, label: option.label }))}
        likelihoods={matrix.likelihoodLevels.map(level => ({ key: level.level_key, label: level.label }))}
        severities={matrix.severityLevels.map(level => ({ key: level.level_key, label: level.label }))}
        cells={matrix.cells.map(cell => ({
          likelihoodKey: likelihoodById.get(cell.likelihood_level_id) || '',
          severityKey: severityById.get(cell.severity_level_id) || '',
          score: Number(cell.score),
          bandKey: bandById.get(cell.risk_band_id)?.band_key || '',
          bandLabel: bandById.get(cell.risk_band_id)?.label || ''
        }))}
        tenantTemplates={(templates as any[])
          .filter(row => row.is_template && !row.archived_at)
          .map(row => ({ id: row.id, label: row.jsa_number + ' · ' + row.title }))}
        personnel={personnel.map((person: any) => ({
          id: person.id,
          label: [person.first_name, person.last_name].filter(Boolean).join(' ') + (person.employee_number ? ' (' + person.employee_number + ')' : '')
        }))}
        locations={locations.map((item: any) => ({ id: item.id, label: label(item) }))}
        divisions={divisions.map((item: any) => ({ id: item.id, label: label(item) }))}
      />
    </div>
  )
}

export default JsaGeneratorPage
