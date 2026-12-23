'use server'

import { createHash } from 'node:crypto'

import { revalidatePath } from 'next/cache'
import { createServiceRoleClient } from '@repo/supabase/server'

import { executeForgeAiRun, recordForgeAiAudit } from '@/lib/forgeAiExecution'
import { runStructured } from '@/lib/forgeAiProvider'
import { resolveForgeAiPrompt, type ForgeAiResponseStyle } from '@/lib/forgeAiPrompts'
import { getForgeAiMonthlyUsage, getForgeAiRuntimeContext } from '@/lib/forgeAiRuntime'
import {
  JSA_SUGGESTION_SCHEMA,
  buildGeneratePayload,
  buildSuggestionMessage,
  sanitizeSuggestions,
  validateGeneratorDraft,
  type GeneratorDraft,
  type JsaSuggestionOutput,
  type SanitizedSuggestions,
  type TenantTemplateRows,
  type ValidationContext
} from '@/lib/forgeJsaGenerator'
import { loadJsa } from '@/lib/forgeJsa'
import { resolveAndAuthorizeJsaAssignment } from '@/lib/forgeJsaAssignment'
import { getEffectiveLookup } from '@/lib/forgeLookups'
import { ensureTenantDefaultRiskMatrix, getRiskMatrix } from '@/lib/forgeRiskMatrix'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

const SUGGEST_CAPABILITY = 'suggest_jsa_hazards'

const generatorContext = async ({ organizationId, userId }: { organizationId: string; userId: string }) => {
  const ensured = await ensureTenantDefaultRiskMatrix({ organizationId, actorUserId: userId })

  if (!ensured.ok) return { error: ensured.error }

  const [matrix, categories] = await Promise.all([
    getRiskMatrix(ensured.matrixId),
    getEffectiveLookup({ organizationId, lookupKey: 'jsa_jha.hazard_category' })
  ])

  if (!matrix || !matrix.isActive) return { error: 'The risk matrix for this organization is not active.' }

  const validation: ValidationContext = {
    likelihoodKeys: matrix.likelihoodLevels.map(level => level.level_key),
    severityKeys: matrix.severityLevels.map(level => level.level_key),
    categoryKeys: categories.options.map(option => option.key)
  }

  
return { matrixId: matrix.id, validation }
}

export type GenerateJsaResult =
  | { ok: true; id: string; jsaNumber: string; message: string }
  | { ok: false; error: string; errors?: string[] }

export const generateJsaAction = async ({
  draft,
  idempotencyKey,
  aiAgentRunId
}: {
  draft: GeneratorDraft
  idempotencyKey: string
  aiAgentRunId?: string | null
}): Promise<GenerateJsaResult> => {
  const context = await requireTenantPermission('jsa_jha.create')
  const organizationId = context.activeOrganization.id
  const userId = context.user.id

  const assignment = await resolveAndAuthorizeJsaAssignment({
    organizationId,
    userId,
    scope: context.permission.scope,
    locationId: draft.locationId || null,
    divisionId: draft.divisionId || null,
    preparedByPersonnelId: draft.preparedByPersonnelId || null
  })

  if (!assignment.ok) return { ok: false, error: assignment.error }

  const setup = await generatorContext({ organizationId, userId })

  if ('error' in setup) return { ok: false, error: setup.error || 'Unable to prepare the risk matrix.' }

  const checked = validateGeneratorDraft(draft, setup.validation)

  if (!checked.ok) return { ok: false, error: checked.errors[0], errors: checked.errors }

  const supabase = createServiceRoleClient() as any

  // Provenance only: keep the AI run id when it is this user's run in this tenant.
  let verifiedRunId: string | null = null

  if (aiAgentRunId && /^[0-9a-f-]{36}$/i.test(aiAgentRunId)) {
    const { data: run } = await supabase
      .from('forge_ai_agent_runs')
      .select('id')
      .eq('id', aiAgentRunId)
      .eq('organization_id', organizationId)
      .eq('user_id', userId)
      .maybeSingle()

    verifiedRunId = run?.id || null
  }

  const payload = buildGeneratePayload({
    draft: {
      ...draft,
      locationId: assignment.locationId || '',
      divisionId: assignment.divisionId || '',
      preparedByPersonnelId: assignment.preparedByPersonnelId || ''
    },
    riskMatrixId: setup.matrixId,
    aiAgentRunId: verifiedRunId
  })

  const { data, error } = await supabase.rpc('forge_generate_jsa_draft', {
    p_organization_id: organizationId,
    p_actor_user_id: userId,
    p_payload: payload,
    p_idempotency_key: String(idempotencyKey || '').slice(0, 100) || null
  })

  if (error) return { ok: false, error: error.message }
  if (!data?.ok) return { ok: false, error: data?.error || 'Unable to generate the JSA.' }

  revalidatePath('/jsas')
  revalidatePath('/jsas/' + data.jsa_id)

  return {
    ok: true,
    id: data.jsa_id,
    jsaNumber: data.jsa_number,
    message: 'Draft JSA ' + data.jsa_number + ' created. Review it with the crew, then submit it for approval.'
  }
}

export const loadTenantTemplateAction = async (
  templateJsaId: string
): Promise<{ ok: true; rows: TenantTemplateRows } | { ok: false; error: string }> => {
  const context = await requireTenantPermission('jsa_jha.create')
  const view = context.access.effective.find(item => item.permissionKey === 'jsa_jha.view' && item.allowed)

  if (!view) return { ok: false, error: 'You cannot view JSA templates.' }

  const detail = await loadJsa({
    organizationId: context.activeOrganization.id,
    jsaId: templateJsaId,
    userId: context.user.id,
    permission: view
  })

  if (!detail || !detail.jsa.is_template) return { ok: false, error: 'JSA template not found.' }

  return {
    ok: true,
    rows: {
      jsa: {
        id: detail.jsa.id,
        jsa_number: detail.jsa.jsa_number,
        title: detail.jsa.title,
        task_name: detail.jsa.task_name,
        job_title: detail.jsa.job_title,
        work_area: detail.jsa.work_area,
        description: detail.jsa.description
      },
      steps: detail.steps.map(step => ({ id: step.id, title: step.title, step_number: step.step_number, sort_order: step.sort_order })),
      hazards: detail.hazards.map(hazard => ({
        id: hazard.id,
        step_id: hazard.step_id,
        hazard_description: hazard.hazard_description,
        category_key: hazard.category_key,
        likelihood_key: hazard.likelihood_key,
        severity_key: hazard.severity_key,
        residual_likelihood_key: hazard.residual_likelihood_key,
        residual_severity_key: hazard.residual_severity_key,
        sort_order: hazard.sort_order
      })),
      controls: detail.controls.map(control => ({
        hazard_id: control.hazard_id,
        control_type: control.control_type,
        title: control.title,
        sort_order: control.sort_order
      })),
      ppeItems: detail.ppeItems.map(item => ({ label: item.label, sort_order: item.sort_order }))
    }
  }
}

export type SuggestJsaHazardsResult =
  | { ok: true; suggestions: SanitizedSuggestions; agentRunId: string | null }
  | { ok: false; error: string }

// AI-assisted suggestions. Read-only: nothing is written to the JSA; the person accepts items into
// the editor and only the saved draft is persisted (with the accepted count in forge_jsa_generations).
export const suggestJsaHazardsAction = async ({ draft }: { draft: GeneratorDraft }): Promise<SuggestJsaHazardsResult> => {
  const context = await requireTenantPermission('jsa_jha.create')
  const organizationId = context.activeOrganization.id
  const userId = context.user.id

  const runtime = await getForgeAiRuntimeContext()

  if ('error' in runtime) return { ok: false, error: 'Forge AI is not available for your account.' }
  if (runtime.activeOrganization.id !== organizationId) return { ok: false, error: 'Forge AI is not available for this organization.' }
  if (!runtime.capabilities.some((capability: any) => capability.capability_key === SUGGEST_CAPABILITY))
    return { ok: false, error: 'AI hazard suggestions are turned off for this organization.' }

  const { settings } = runtime
  const steps = draft.steps.filter(step => step.title.trim())

  if (!steps.length) return { ok: false, error: 'Add at least one job step before asking for suggestions.' }

  const setup = await generatorContext({ organizationId, userId })

  if ('error' in setup) return { ok: false, error: setup.error || 'Unable to prepare the risk matrix.' }

  const message = buildSuggestionMessage(draft, setup.validation)

  if (message.length > Math.max(settings.max_input_chars, 4000))
    return { ok: false, error: 'This JSA is too long for AI suggestions. Ask for fewer steps at a time.' }

  const supabase = createServiceRoleClient() as any

  const { count: recentRuns } = await supabase
    .from('forge_ai_agent_runs')
    .select('id', { count: 'exact', head: true })
    .eq('organization_id', organizationId)
    .eq('user_id', userId)
    .gte('started_at', new Date(Date.now() - 60_000).toISOString())

  if (Number(recentRuns || 0) >= settings.requests_per_minute)
    return { ok: false, error: 'Forge AI request limit reached. Try again in a moment.' }

  if (settings.monthly_token_budget != null) {
    const usage = await getForgeAiMonthlyUsage(organizationId)

    if (usage >= Number(settings.monthly_token_budget))
      return { ok: false, error: 'This organization has reached its monthly Forge AI budget.' }
  }

  const prompt = resolveForgeAiPrompt({
    key: 'jsa.hazard_suggest',
    values: { organization_name: context.activeOrganization.name },
    responseStyle: settings.response_style as ForgeAiResponseStyle,
    capabilities: [SUGGEST_CAPABILITY],
    tenantInstructions: settings.system_instructions
  })

  const model = settings.model || process.env.FORGE_AI_MODEL || 'gpt-6-sol'

  const outcome = await executeForgeAiRun<JsaSuggestionOutput>(
    {
      organizationId,
      userId,
      requestKind: 'structured',
      intent: 'jsa_hazard_suggest',
      agentKey: 'jsa_generator',
      prompt,
      providerName: settings.provider,
      metadata: { step_count: steps.length, source_kind: draft.source.kind }
    },
    model,
    async ({ provider, limits }) =>
      runStructured<JsaSuggestionOutput>(provider, {
        ...limits,
        model,
        reasoningEffort: settings.reasoning_effort,
        maxOutputTokens: Math.max(settings.max_output_tokens, 2000),
        maxToolCalls: 0,
        maxRounds: 1,
        instructions: prompt.text,
        messages: [{ role: 'user', content: message }],
        safetyIdentifier: 'forge-' + createHash('sha256').update(userId).digest('hex').slice(0, 32),
        schemaName: 'jsa_hazard_suggestions',
        schema: JSA_SUGGESTION_SCHEMA as unknown as Record<string, unknown>
      })
  )

  if (!outcome.ok) return { ok: false, error: 'AI suggestions are unavailable right now: ' + outcome.error.message }

  const existingHazards: Record<number, string[]> = {}

  steps.forEach((step, index) => {
    existingHazards[index + 1] = step.hazards.map(hazard => hazard.description).filter(Boolean)
  })

  const suggestions = sanitizeSuggestions(outcome.value, {
    ...setup.validation,
    stepCount: steps.length,
    existingHazards,
    existingPpe: draft.ppe.map(item => item.label)
  })

  await recordForgeAiAudit({
    organizationId,
    actorUserId: userId,
    eventType: 'jsa.hazard_suggestions',
    resourceType: 'jsa_generator',
    agentRunId: outcome.agentRunId,
    detail: { suggested: suggestions.total, step_count: steps.length }
  })

  return { ok: true, suggestions, agentRunId: outcome.agentRunId }
}
