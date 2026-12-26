/**
 * JSA Management Module: database regression tests (migration 20270201100000_jsa_management_module.sql).
 *
 * Each scenario runs in its own transaction against a migrated database and is rolled back, so it
 * leaves no data behind. Exercises the real triggers and RPCs: server-side risk scoring, approval
 * gates, revision immutability, supersession, acknowledgments, pre-job briefing gates, stop-work,
 * template instantiation and cross-tenant rejection.
 *
 * Run against the local Supabase stack (public schema):
 *   node --test apps/web/tests/jsa-management-db.cjs
 * Run against the Aurora rehearsal database (scripts/portability/rehearse-aurora.cjs --keep):
 *   SUPABASE_DB_URL=postgresql://postgres@127.0.0.1:54329/postgres JSA_DB_DATABASE=forge2_rehearsal \
 *   JSA_DB_SCHEMA=forge2 JSA_DB_AUTH_SCHEMA=forge2_auth node --test apps/web/tests/jsa-management-db.cjs
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('path')
const crypto = require('crypto')
const { runScript } = require(path.join(__dirname, '../../../scripts/portability/db.cjs'))

const SCHEMA = process.env.JSA_DB_SCHEMA || 'public'
const AUTH = process.env.JSA_DB_AUTH_SCHEMA || 'auth'
const DATABASE = process.env.JSA_DB_DATABASE || undefined

const uuid = () => crypto.randomUUID()

// Supabase copies each new login into public.users, which needs an email; the Aurora layout keeps only the id.
const USERS = ids =>
  AUTH === 'auth'
    ? `insert into ${AUTH}.users (id, email) values ${ids.map(id => `('${id}', '${id}@jsa.test')`).join(', ')};`
    : `insert into ${AUTH}.users (id) values ${ids.map(id => `('${id}')`).join(', ')};`

const fixture = () => {
  const ids = {
    uA: uuid(), uA2: uuid(), uB: uuid(), orgA: uuid(), orgB: uuid(), locA: uuid(), locB: uuid(),
    pA: uuid(), pA2: uuid(), pB: uuid(), tplA: uuid(), tplGlobal: uuid()
  }
  const suffix = ids.orgA.slice(0, 8)
  const content = JSON.stringify({
    code: 'TST-001',
    title: 'Test Template',
    emergency_procedures: ['Stop the line', 'Call the emergency coordinator'],
    stop_work_criteria: ['Guard missing', 'Unexpected energy'],
    training_requirements: ['Lockout/tagout authorized employee'],
    site_validation_requirements: ['Confirm isolation points'],
    ppe: [{ type: 'safety_glasses', requirement: 'Safety glasses', mandatory: true }],
    permits: [{ type: 'lockout_tagout', required: true, verification: 'Verify locks applied and zero energy' }],
    regulatory_references: [{ authority: 'OSHA', standard_number: '29 CFR 1910.147' }],
    steps: [
      {
        title: 'Isolate equipment',
        hazards: [
          {
            category: 'physical', description: 'Unexpected start-up', consequence: 'Amputation',
            initial: { likelihood: 4, severity: 5 }, residual: { likelihood: 1, severity: 5 },
            controls: [{ type: 'engineering', description: 'Apply LOTO', mandatory: true, verification_required: true, verification_method: 'Try-start' }]
          }
        ]
      },
      {
        title: 'Replace part',
        hazards: [
          {
            category: 'ergonomic', description: 'Heavy lift', consequence: 'Strain',
            initial: { likelihood: 3, severity: 2 }, residual: { likelihood: 2, severity: 2 },
            controls: [{ type: 'administrative', description: 'Two-person lift' }]
          }
        ]
      }
    ]
  }).replace(/'/g, "''")

  const sql = `
set local search_path = ${SCHEMA};
${USERS([ids.uA, ids.uA2, ids.uB])}
insert into organizations (id, name, slug, created_by) values
  ('${ids.orgA}', 'JSA Test A', 'jsa-test-a-${suffix}', '${ids.uA}'),
  ('${ids.orgB}', 'JSA Test B', 'jsa-test-b-${suffix}', '${ids.uB}');
insert into locations (id, organization_id, name) values ('${ids.locA}', '${ids.orgA}', 'Mill A'), ('${ids.locB}', '${ids.orgB}', 'Mill B');
insert into forge_personnel (id, organization_id, first_name, last_name) values
  ('${ids.pA}', '${ids.orgA}', 'Ann', 'Alpha'), ('${ids.pA2}', '${ids.orgA}', 'Abe', 'Alpha'), ('${ids.pB}', '${ids.orgB}', 'Bea', 'Beta');
insert into forge_jsa_templates (id, organization_id, industry_key, category_key, template_code, title, content, content_hash, step_count, hazard_count, control_count)
values ('${ids.tplA}', '${ids.orgA}', 'rice-processing', 'maintenance-repair', 'TST-001', 'Test Template', '${content}'::jsonb, 'h', 2, 2, 2),
       ('${ids.tplGlobal}', null, 'rice-processing', 'maintenance-repair', 'TSTG-${suffix.toUpperCase()}', 'Global Test Template', '${content}'::jsonb, 'h', 2, 2, 2);

create function pg_temp.assert(p_ok boolean, p_message text) returns void language plpgsql as $f$
begin
  if p_ok is not true then raise exception 'ASSERTION FAILED: %', p_message; end if;
end $f$;

create function pg_temp.expect_error(p_sql text, p_pattern text) returns void language plpgsql as $f$
begin
  begin
    execute p_sql;
  exception when others then
    if sqlerrm !~* p_pattern then
      raise exception 'ASSERTION FAILED: expected error matching "%" but got "%"', p_pattern, sqlerrm;
    end if;
    return;
  end;
  raise exception 'ASSERTION FAILED: expected error matching "%" but statement succeeded: %', p_pattern, p_sql;
end $f$;

create function pg_temp.core_matrix() returns uuid language sql as $f$
  select id from forge_risk_matrices where organization_id is null and matrix_key = 'forge.core.5x5' and is_active order by version desc limit 1
$f$;

create function pg_temp.new_jsa(p_org uuid, p_template uuid, p_actor uuid) returns uuid language plpgsql as $f$
declare v jsonb;
begin
  v := forge_jsa_instantiate_template(p_org, p_template, p_actor, pg_temp.core_matrix(), '{}'::jsonb);
  perform pg_temp.assert((v->>'ok')::boolean, 'instantiate: ' || coalesce(v->>'error', ''));
  return (v->>'jsa_id')::uuid;
end $f$;

create function pg_temp.transition(p_org uuid, p_jsa uuid, p_to text, p_key text, p_actor uuid) returns jsonb language plpgsql as $f$
declare v_status text;
begin
  select status into v_status from forge_jsas where id = p_jsa;
  return forge_perform_jsa_version_transition(p_org, p_jsa, v_status, p_to, p_key, p_actor, 'test', '{}'::jsonb, '{}'::jsonb, null, null, false);
end $f$;

create function pg_temp.complete_validation_inputs(p_jsa uuid, p_actor uuid) returns void language plpgsql as $f$
begin
  update forge_jsas set site_validation_checklist = (
    select jsonb_object_agg(k, jsonb_build_object('status', 'complete', 'notes', 'checked'))
    from unnest(forge_jsa_validation_checklist_keys()) k
  ) where id = p_jsa;
  update forge_jsa_hazards set validated_likelihood_key = residual_likelihood_key, validated_severity_key = residual_severity_key,
    validated_by = p_actor, validated_at = now() where jsa_id = p_jsa;
  update forge_jsa_controls set control_status = 'verified', verified_by = p_actor, verified_at = now() where jsa_id = p_jsa;
end $f$;

create function pg_temp.decide(p_org uuid, p_jsa uuid, p_actor uuid, p_stage text, p_decision text, p_comment text default null) returns jsonb language sql as $f$
  select forge_jsa_record_review_decision(p_org, p_jsa, p_actor, p_stage, p_decision, p_comment, 'typed_name', 'Test Signer', null, 'sha256:test', null)
$f$;

create function pg_temp.drive_to_active(p_org uuid, p_jsa uuid, p_actor uuid) returns void language plpgsql as $f$
declare v jsonb;
begin
  v := pg_temp.transition(p_org, p_jsa, 'site_validation', 'submit', p_actor);
  perform pg_temp.assert((v->>'ok')::boolean, 'submit: ' || coalesce(v->>'error', ''));
  perform pg_temp.complete_validation_inputs(p_jsa, p_actor);
  v := pg_temp.decide(p_org, p_jsa, p_actor, 'site_validation', 'validated');
  perform pg_temp.assert((v->>'ok')::boolean, 'validate: ' || coalesce(v->>'error', ''));
  v := pg_temp.decide(p_org, p_jsa, p_actor, 'supervisor_review', 'approved');
  perform pg_temp.assert((v->>'ok')::boolean, 'supervisor: ' || coalesce(v->>'error', ''));
  v := pg_temp.decide(p_org, p_jsa, p_actor, 'safety_manager_review', 'approved');
  perform pg_temp.assert((v->>'ok')::boolean, 'safety manager: ' || coalesce(v->>'error', ''));
  v := forge_activate_jsa_revision(p_org, p_jsa, p_actor, 'publish', '{}'::jsonb, null,
         (select row_version from forge_jsas where id = p_jsa), false);
  perform pg_temp.assert((v->>'ok')::boolean, 'activate: ' || coalesce(v->>'error', ''));
end $f$;
`
  return { ids, sql }
}

const run = body => {
  const { ids, sql } = fixture()
  const script = 'begin;\n' + sql + '\n' + body(ids) + '\nrollback;\n'
  return runScript(script, { database: DATABASE })
}

const ok = body => assert.doesNotThrow(() => run(body))

test('risk scores are computed server-side; incomplete assessments stay null', () =>
  ok(
    ids => `
do $t$
declare v_jsa uuid := pg_temp.new_jsa('${ids.orgA}', '${ids.tplA}', '${ids.uA}'); v_step uuid; v_h forge_jsa_hazards%rowtype;
begin
  select id into v_step from forge_jsa_steps where jsa_id = v_jsa order by step_number limit 1;
  insert into forge_jsa_hazards (organization_id, jsa_id, step_id, hazard_description, likelihood_key, severity_key, risk_score, risk_band_key)
  values ('${ids.orgA}', v_jsa, v_step, 'client tampered score', 'possible', 'major', 1, 'low') returning * into v_h;
  perform pg_temp.assert(v_h.risk_score = 12, 'score must be L x S = 12, got ' || v_h.risk_score);
  perform pg_temp.assert(v_h.risk_band_key = 'high', 'band must be high');
  perform pg_temp.assert(v_h.residual_score is null, 'missing residual must stay null, not 0');
  perform pg_temp.assert(v_h.validated_score is null, 'missing validated must stay null');
  perform pg_temp.assert(v_h.validation_status = 'not_validated', 'hazard not validated');

  update forge_jsa_hazards set residual_likelihood_key = 'almost_certain', residual_severity_key = 'catastrophic', residual_score = 3 where id = v_h.id returning * into v_h;
  perform pg_temp.assert(v_h.residual_score = 25 and v_h.residual_band_key = 'critical', '5 x 5 = 25 critical');

  perform pg_temp.expect_error(format('update forge_jsa_hazards set residual_severity_key = null where id = %L', v_h.id), 'recorded together');
  perform pg_temp.expect_error(format('update forge_jsa_hazards set likelihood_key = %L where id = %L', 'bogus', v_h.id), 'Invalid initial');
  perform pg_temp.assert((select count(*) from forge_jsa_risk_history where hazard_id = v_h.id) = 2, 'risk history: initial + residual recorded');

  -- Template instantiation scored every hazard from numeric ratings.
  perform pg_temp.assert((select risk_score from forge_jsa_hazards where jsa_id = v_jsa and hazard_description = 'Unexpected start-up') = 20, 'template 4 x 5 = 20');
  perform pg_temp.assert((select residual_score from forge_jsa_hazards where jsa_id = v_jsa and hazard_description = 'Unexpected start-up') = 5, 'template residual 1 x 5 = 5');
end $t$;`
  ))

test('template copy is an independent unvalidated draft, revision 00, not field-authorized', () =>
  ok(
    ids => `
do $t$
declare v_jsa uuid := pg_temp.new_jsa('${ids.orgA}', '${ids.tplGlobal}', '${ids.uA}'); j forge_jsas%rowtype; v jsonb;
begin
  select * into j from forge_jsas where id = v_jsa;
  perform pg_temp.assert(j.status = 'draft' and j.validation_status = 'not_validated' and j.revision_label = '00'
    and j.authorized_for_field_use = false and j.source_type = 'template', 'imported state');
  perform pg_temp.assert((select count(*) from forge_jsa_steps where jsa_id = v_jsa) = 2, 'two steps');
  perform pg_temp.assert((select count(*) from forge_jsa_controls where jsa_id = v_jsa) = 2, 'controls copied');
  perform pg_temp.assert((select count(*) from forge_jsa_permit_requirements where jsa_id = v_jsa) = 1, 'permit copied');
  perform pg_temp.assert((select library_id is not null from forge_jsa_regulatory_references where jsa_id = v_jsa), 'reference linked to library');
  perform pg_temp.assert(j.emergency_procedures like '- Stop the line%', 'emergency procedures copied');

  update forge_jsas set title = 'Customized' where id = v_jsa;
  update forge_jsa_steps set title = 'Customized step' where jsa_id = v_jsa and step_number = 1;
  perform pg_temp.assert((select title from forge_jsa_templates where id = '${ids.tplGlobal}') = 'Global Test Template', 'global template untouched');
  perform pg_temp.assert((select content->'steps'->0->>'title' from forge_jsa_templates where id = '${ids.tplGlobal}') = 'Isolate equipment', 'template content untouched');

  -- Org B cannot copy org A's tenant template.
  v := forge_jsa_instantiate_template('${ids.orgB}', '${ids.tplA}', '${ids.uB}', pg_temp.core_matrix(), '{}'::jsonb);
  perform pg_temp.assert((v->>'ok')::boolean = false, 'cross-tenant template copy refused');
end $t$;`
  ))

test('approval is blocked until validation, verified safeguards, acceptable residual risk and signatures', () =>
  ok(
    ids => `
do $t$
declare v_jsa uuid := pg_temp.new_jsa('${ids.orgA}', '${ids.tplA}', '${ids.uA}'); v jsonb; v_blockers jsonb;
begin
  perform pg_temp.expect_error(format('update forge_jsas set status = %L where id = %L', 'approved', v_jsa), 'Approval requires');

  v := pg_temp.transition('${ids.orgA}', v_jsa, 'site_validation', 'submit', '${ids.uA}');
  perform pg_temp.assert((v->>'ok')::boolean, 'submit to validation');
  perform pg_temp.assert((select validation_status from forge_jsas where id = v_jsa) = 'in_progress', 'validation in progress');
  perform pg_temp.assert((select review_cycle from forge_jsas where id = v_jsa) = 1, 'review cycle 1');

  -- Content locked in validation; validation fields are not.
  perform pg_temp.expect_error(format('update forge_jsa_steps set title = %L where jsa_id = %L', 'x', v_jsa), 'draft');
  perform pg_temp.expect_error(format('update forge_jsas set title = %L where id = %L', 'x', v_jsa), 'immutable');

  v := pg_temp.decide('${ids.orgA}', v_jsa, '${ids.uA}', 'site_validation', 'validated');
  perform pg_temp.assert((v->>'ok')::boolean = false, 'incomplete validation blocked');
  perform pg_temp.assert(v->>'error' ~ 'validated residual', 'missing validated risk reported: ' || (v->>'error'));
  perform pg_temp.assert((select status from forge_jsas where id = v_jsa) = 'site_validation', 'status unchanged after block');
  perform pg_temp.assert((select count(*) from forge_jsa_approvals where jsa_id = v_jsa) = 0, 'blocked decision leaves no approval row');

  perform pg_temp.complete_validation_inputs(v_jsa, '${ids.uA}');
  -- A mandatory safeguard found not in place blocks regardless of score.
  update forge_jsa_controls set control_status = 'not_verified' where jsa_id = v_jsa and control_type = 'engineering';
  v_blockers := forge_jsa_approval_blockers('${ids.orgA}', v_jsa, 'validation_complete');
  perform pg_temp.assert(v_blockers @> '[{"code":"mandatory_control_unverified"}]', 'unverified safeguard blocks');
  update forge_jsa_controls set control_status = 'verified' where jsa_id = v_jsa;

  -- High validated residual risk blocks under the default policy.
  update forge_jsa_hazards set validated_likelihood_key = 'possible', validated_severity_key = 'major' where jsa_id = v_jsa and hazard_description = 'Heavy lift';
  v := pg_temp.decide('${ids.orgA}', v_jsa, '${ids.uA}', 'site_validation', 'validated');
  perform pg_temp.assert((v->>'ok')::boolean = false and v->>'error' ~ 'High or Critical', 'high residual blocked: ' || coalesce(v->>'error', ''));
  update forge_jsa_hazards set validated_likelihood_key = 'unlikely', validated_severity_key = 'minor' where jsa_id = v_jsa and hazard_description = 'Heavy lift';

  -- Missing emergency procedures block (seeded by template, so remove via returning to changes).
  v := pg_temp.decide('${ids.orgA}', v_jsa, '${ids.uA}', 'site_validation', 'validated');
  perform pg_temp.assert((v->>'ok')::boolean, 'validation completes: ' || coalesce(v->>'error', ''));
  perform pg_temp.assert((select status || '/' || validation_status from forge_jsas where id = v_jsa) = 'supervisor_review/validated', 'supervisor review');

  perform pg_temp.expect_error(format('update forge_jsas set status = %L where id = %L', 'approved', v_jsa), 'Approval requires');

  v := pg_temp.decide('${ids.orgA}', v_jsa, '${ids.uA}', 'supervisor_review', 'changes_requested');
  perform pg_temp.assert((v->>'ok')::boolean = false, 'changes requested needs a comment');
  v := pg_temp.decide('${ids.orgA}', v_jsa, '${ids.uA}', 'supervisor_review', 'approved');
  perform pg_temp.assert((v->>'ok')::boolean, 'supervisor approval');

  insert into forge_jsa_settings (organization_id, additional_approval_stages) values ('${ids.orgA}', '["facility_manager"]');
  v := pg_temp.decide('${ids.orgA}', v_jsa, '${ids.uA}', 'safety_manager_review', 'approved');
  perform pg_temp.assert((v->>'ok')::boolean = false and v->>'error' ~ 'facility manager', 'configured stage required: ' || coalesce(v->>'error', ''));
  v := pg_temp.decide('${ids.orgA}', v_jsa, '${ids.uA2}', 'facility_manager', 'approved');
  perform pg_temp.assert((v->>'ok')::boolean, 'facility manager signed');
  v := pg_temp.decide('${ids.orgA}', v_jsa, '${ids.uA}', 'safety_manager_review', 'approved');
  perform pg_temp.assert((v->>'ok')::boolean, 'approved: ' || coalesce(v->>'error', ''));
  perform pg_temp.assert((select status from forge_jsas where id = v_jsa) = 'approved', 'approved');
  perform pg_temp.assert((select count(*) from forge_jsa_approvals where jsa_id = v_jsa and signature_reference is not null) = 4, 'signed approvals');
  perform pg_temp.expect_error(format('delete from forge_jsa_approvals where jsa_id = %L', v_jsa), 'append-only');

  -- Unsigned approval is rejected by constraint.
  perform pg_temp.expect_error(format($s$insert into forge_jsa_approvals (organization_id, jsa_id, review_cycle, approval_stage, approver_user_id, decision) values (%L, %L, 1, 'supervisor_review', %L, 'approved')$s$, '${ids.orgA}', v_jsa, '${ids.uA}'), 'signature');
end $t$;`
  ))

test('the transition RPC accepts only real workflow transitions, never a same-status no-op', () =>
  ok(
    ids => `
do $t$
declare v_jsa uuid := pg_temp.new_jsa('${ids.orgA}', '${ids.tplA}', '${ids.uA}');
  v jsonb; v_rv bigint; v_events int;
begin
  -- A key that names another move is refused before anything is written.
  v := pg_temp.transition('${ids.orgA}', v_jsa, 'site_validation', 'resubmit', '${ids.uA}');
  perform pg_temp.assert((v->>'ok')::boolean is not true and v->>'error' like '%not a JSA workflow transition%', 'resubmit from draft refused: ' || v::text);
  perform pg_temp.assert((select status from forge_jsas where id = v_jsa) = 'draft', 'still a draft');

  v := pg_temp.transition('${ids.orgA}', v_jsa, 'site_validation', 'submit', '${ids.uA}');
  perform pg_temp.assert((v->>'ok')::boolean, 'submit: ' || coalesce(v->>'error', ''));

  -- Submitting again while in site validation used to succeed as a no-op that bumped row_version.
  v_rv := (select row_version from forge_jsas where id = v_jsa);
  v_events := (select count(*) from forge_workflow_events where resource_id = v_jsa);
  v := pg_temp.transition('${ids.orgA}', v_jsa, 'site_validation', 'submit', '${ids.uA}');
  perform pg_temp.assert((v->>'ok')::boolean is not true and v->>'error' like '%not a JSA workflow transition%', 'repeat submit refused: ' || v::text);
  v := pg_temp.transition('${ids.orgA}', v_jsa, 'changes_requested', 'submit', '${ids.uA}');
  perform pg_temp.assert((v->>'ok')::boolean is not true, 'submit key cannot return a JSA for changes');
  perform pg_temp.assert((select row_version from forge_jsas where id = v_jsa) = v_rv, 'row_version unchanged by refused calls');
  perform pg_temp.assert((select count(*) from forge_workflow_events where resource_id = v_jsa) = v_events, 'no workflow events from refused calls');
  perform pg_temp.assert((select status || '/' || validation_status from forge_jsas where id = v_jsa) = 'site_validation/in_progress', 'still in site validation');
end $t$;`
  ))

test('status, site validation and approvals move only through the workflow and signed decisions', () =>
  ok(
    ids => `
do $t$
declare v_jsa uuid := pg_temp.new_jsa('${ids.orgA}', '${ids.tplA}', '${ids.uA}');
  v_empty uuid; v jsonb;
begin
  -- The direct-write chain draft -> validated -> suspended -> approved -> active is refused at every step.
  v_empty := (forge_jsa_instantiate_template('${ids.orgA}', '${ids.tplA}', '${ids.uA}', pg_temp.core_matrix(), '{}'::jsonb)->>'jsa_id')::uuid;
  perform pg_temp.expect_error(format('update forge_jsas set validation_status = %L where id = %L', 'validated', v_empty), 'signed site validation');
  perform pg_temp.expect_error(format('update forge_jsas set validated_by = %L, validated_at = now() where id = %L', '${ids.uA}', v_empty), 'signed site validation');
  perform pg_temp.expect_error(format('update forge_jsas set status = %L where id = %L', 'suspended', v_empty), 'not a JSA workflow transition');
  perform pg_temp.expect_error(format('update forge_jsas set status = %L where id = %L', 'in_review', v_empty), 'not a JSA workflow transition');
  perform pg_temp.expect_error(format('update forge_jsas set status = %L where id = %L', 'archived', v_empty), 'not a JSA workflow transition');
  perform pg_temp.assert((select status || '/' || validation_status || '/' || authorized_for_field_use from forge_jsas where id = v_empty) = 'draft/not_validated/false', 'draft untouched');
  -- Submitting while claiming 'validated' still starts validation from scratch.
  update forge_jsas set status = 'site_validation', validation_status = 'validated' where id = v_empty;
  perform pg_temp.assert((select validation_status from forge_jsas where id = v_empty) = 'in_progress', 'submit resets validation to in progress');

  -- Bare workflow transitions cannot stand in for signed review stages.
  perform pg_temp.transition('${ids.orgA}', v_jsa, 'site_validation', 'submit', '${ids.uA}');
  perform pg_temp.complete_validation_inputs(v_jsa, '${ids.uA}');
  perform pg_temp.expect_error(format('update forge_jsas set validation_status = %L where id = %L', 'validated', v_jsa), 'signed site validation');
  perform pg_temp.expect_error(format('update forge_jsas set status = %L where id = %L', 'changes_requested', v_jsa), 'signed review decision');
  perform pg_temp.expect_error(format($s$insert into forge_jsa_approvals (organization_id, jsa_id, review_cycle, approval_stage, approver_user_id, decision, signature_method, signature_name, signature_reference, signed_at) values (%L, %L, 1, 'site_validation', %L, 'validated', 'typed_name', 'Forged', 'sha256:forged', now())$s$, '${ids.orgA}', v_jsa, '${ids.uA}'), 'recorded only through');
  begin
    v := pg_temp.transition('${ids.orgA}', v_jsa, 'supervisor_review', 'complete_validation', '${ids.uA}');
    perform pg_temp.assert((v->>'ok')::boolean is not true, 'bare complete_validation refused');
  exception when others then null;
  end;
  perform pg_temp.assert((select status from forge_jsas where id = v_jsa) = 'site_validation', 'still in site validation');

  v := pg_temp.decide('${ids.orgA}', v_jsa, '${ids.uA}', 'site_validation', 'validated');
  perform pg_temp.assert((v->>'ok')::boolean, 'signed validation: ' || coalesce(v->>'error', ''));
  begin
    v := pg_temp.transition('${ids.orgA}', v_jsa, 'safety_manager_review', 'supervisor_approve', '${ids.uA}');
    perform pg_temp.assert((v->>'ok')::boolean is not true, 'bare supervisor_approve refused');
  exception when others then null;
  end;
  perform pg_temp.assert((select status from forge_jsas where id = v_jsa) = 'supervisor_review', 'still in supervisor review');
  perform pg_temp.assert(coalesce(current_setting('forge.jsa_review_decision', true), '') = '', 'decision marker cleared after the decision');

  v := pg_temp.decide('${ids.orgA}', v_jsa, '${ids.uA}', 'supervisor_review', 'approved');
  perform pg_temp.assert((v->>'ok')::boolean, 'signed supervisor approval');
  v := pg_temp.decide('${ids.orgA}', v_jsa, '${ids.uA}', 'safety_manager_review', 'approved');
  perform pg_temp.assert((v->>'ok')::boolean, 'signed safety manager approval');
  perform pg_temp.expect_error(format('update forge_jsas set status = %L where id = %L', 'draft', v_jsa), 'not a JSA workflow transition');
  perform pg_temp.assert((select count(*) from forge_jsa_approvals where jsa_id = v_jsa) = 3, 'only the three signed decisions recorded');
end $t$;`
  ))

test('changes requested returns to an editable state and resets validation', () =>
  ok(
    ids => `
do $t$
declare v_jsa uuid := pg_temp.new_jsa('${ids.orgA}', '${ids.tplA}', '${ids.uA}'); v jsonb;
begin
  perform pg_temp.transition('${ids.orgA}', v_jsa, 'site_validation', 'submit', '${ids.uA}');
  perform pg_temp.complete_validation_inputs(v_jsa, '${ids.uA}');
  v := pg_temp.decide('${ids.orgA}', v_jsa, '${ids.uA}', 'site_validation', 'validated');
  v := pg_temp.decide('${ids.orgA}', v_jsa, '${ids.uA}', 'supervisor_review', 'changes_requested', 'Add guarding detail');
  perform pg_temp.assert((v->>'ok')::boolean, 'request changes');
  perform pg_temp.assert((select status || '/' || validation_status from forge_jsas where id = v_jsa) = 'changes_requested/not_validated', 'reset');
  update forge_jsa_steps set title = 'Isolate and verify zero energy' where jsa_id = v_jsa and step_number = 1;
  v := pg_temp.transition('${ids.orgA}', v_jsa, 'site_validation', 'resubmit', '${ids.uA}');
  perform pg_temp.assert((v->>'ok')::boolean, 'resubmit');
  perform pg_temp.assert((select review_cycle from forge_jsas where id = v_jsa) = 2, 'new review cycle');
  perform pg_temp.assert(not exists (select 1 from forge_jsa_approvals where jsa_id = v_jsa and review_cycle = 2), 'old cycle approvals do not count');
end $t$;`
  ))

test('approved revisions are immutable; edits go into a new draft revision; activation supersedes', () =>
  ok(
    ids => `
do $t$
declare v_jsa uuid := pg_temp.new_jsa('${ids.orgA}', '${ids.tplA}', '${ids.uA}'); v jsonb; v_rev uuid;
begin
  perform pg_temp.drive_to_active('${ids.orgA}', v_jsa, '${ids.uA}');
  perform pg_temp.assert((select authorized_for_field_use from forge_jsas where id = v_jsa), 'active + validated is field-authorized');

  perform pg_temp.expect_error(format('update forge_jsas set emergency_procedures = %L where id = %L', 'x', v_jsa), 'immutable');
  perform pg_temp.expect_error(format('update forge_jsa_hazards set hazard_description = %L where jsa_id = %L', 'x', v_jsa), 'draft');
  perform pg_temp.expect_error(format('delete from forge_jsa_controls where jsa_id = %L', v_jsa), 'draft');
  perform pg_temp.expect_error(format('update forge_jsas set site_validation_checklist = %L where id = %L', '{}', v_jsa), 'locked');

  v := forge_create_jsa_revision('${ids.orgA}', v_jsa, '${ids.uA}', 'Annual review', null, null);
  perform pg_temp.assert((v->>'ok')::boolean, 'revision created');
  v_rev := (v->>'jsa_id')::uuid;
  perform pg_temp.assert((select revision_label || '/' || status || '/' || validation_status from forge_jsas where id = v_rev) = '01/draft/not_validated', 'rev 01 draft');
  perform pg_temp.assert((select count(*) from forge_jsa_permit_requirements where jsa_id = v_rev) = 1, 'permits carried');
  perform pg_temp.assert((select count(*) from forge_jsa_hazards where jsa_id = v_rev and validated_score is null) = 2, 'validated risk not carried');
  perform pg_temp.assert((select count(*) from forge_jsa_controls where jsa_id = v_rev and control_status = 'proposed') = 2, 'verification not carried');

  v := forge_create_jsa_revision('${ids.orgA}', v_jsa, '${ids.uA}', 'second', null, null);
  perform pg_temp.assert((v->>'ok')::boolean = false, 'one open revision per lineage');

  update forge_jsa_steps set title = 'Edited in revision' where jsa_id = v_rev and step_number = 1;
  perform pg_temp.assert((select title from forge_jsa_steps where jsa_id = v_jsa and step_number = 1) = 'Isolate equipment', 'approved revision unchanged');

  perform pg_temp.drive_to_active('${ids.orgA}', v_rev, '${ids.uA}');
  perform pg_temp.assert((select status from forge_jsas where id = v_jsa) = 'superseded', 'prior superseded');
  perform pg_temp.assert((select superseded_at is not null and authorized_for_field_use = false from forge_jsas where id = v_jsa), 'superseded stamped, not field-authorized');
  perform pg_temp.assert((select active_version_id from forge_jsas where id = v_jsa) = v_rev, 'lineage points at rev 01');
end $t$;`
  ))

test('publishing schedules the next review; a revision does not inherit the old date; lifting a suspension does not extend it', () =>
  ok(
    ids => `
do $t$
declare
  v_jsa uuid := pg_temp.new_jsa('${ids.orgA}', '${ids.tplA}', '${ids.uA}');
  v_own uuid := pg_temp.new_jsa('${ids.orgA}', '${ids.tplA}', '${ids.uA}');
  v_past uuid := pg_temp.new_jsa('${ids.orgA}', '${ids.tplA}', '${ids.uA}');
  v_rev uuid; v jsonb; v_due timestamptz;
begin
  update forge_jsas set review_frequency_days = 90 where id = v_jsa;
  perform pg_temp.drive_to_active('${ids.orgA}', v_jsa, '${ids.uA}');
  select review_due_at into v_due from forge_jsas where id = v_jsa;
  perform pg_temp.assert((select v_due = effective_at + interval '90 days' from forge_jsas where id = v_jsa), 'review follows the frequency');

  update forge_jsas set review_due_at = now() + interval '10 days' where id = v_own;
  perform pg_temp.drive_to_active('${ids.orgA}', v_own, '${ids.uA}');
  perform pg_temp.assert((select review_due_at = now() + interval '10 days' from forge_jsas where id = v_own), 'a later date set on the revision is kept');

  update forge_jsas set review_due_at = now() - interval '10 days', review_frequency_days = 30 where id = v_past;
  perform pg_temp.drive_to_active('${ids.orgA}', v_past, '${ids.uA}');
  perform pg_temp.assert((select review_due_at = effective_at + interval '30 days' from forge_jsas where id = v_past), 'a past date is replaced');

  update forge_jsas set review_due_at = now() + interval '3 days' where id = v_jsa;
  v := pg_temp.transition('${ids.orgA}', v_jsa, 'suspended', 'suspend', '${ids.uA}');
  perform pg_temp.assert((v->>'ok')::boolean, 'suspend: ' || coalesce(v->>'error', ''));
  v := pg_temp.transition('${ids.orgA}', v_jsa, 'approved', 'reinstate', '${ids.uA}');
  perform pg_temp.assert((v->>'ok')::boolean, 'reinstate: ' || coalesce(v->>'error', ''));
  v := forge_activate_jsa_revision('${ids.orgA}', v_jsa, '${ids.uA}', 'again', '{}'::jsonb, null, (select row_version from forge_jsas where id = v_jsa), false);
  perform pg_temp.assert((v->>'ok')::boolean, 'reactivate: ' || coalesce(v->>'error', ''));
  perform pg_temp.assert((select review_due_at = now() + interval '3 days' from forge_jsas where id = v_jsa), 'reinstating keeps the date');

  v := forge_create_jsa_revision('${ids.orgA}', v_jsa, '${ids.uA}', 'Review', null, null);
  v_rev := (v->>'jsa_id')::uuid;
  perform pg_temp.assert((select review_due_at = now() + interval '3 days' from forge_jsas where id = v_rev), 'the copy starts with the old date');
  perform pg_temp.drive_to_active('${ids.orgA}', v_rev, '${ids.uA}');
  perform pg_temp.assert((select review_due_at = effective_at + interval '90 days' from forge_jsas where id = v_rev), 'publishing the revision schedules a new review');
end $t$;`
  ))

test('a draft JSA template can be copied and revised repeatedly; the open-revision rule is for operational JSAs', () =>
  ok(
    ids => `
do $t$
declare v_tpl uuid := pg_temp.new_jsa('${ids.orgA}', '${ids.tplA}', '${ids.uA}'); v jsonb; v_copy uuid; i int;
begin
  update forge_jsas set is_template = true where id = v_tpl;

  -- "Create JSA from template" (createJsaFromTemplate): clone through the revision function, then detach the copy.
  for i in 1..2 loop
    v := forge_create_jsa_revision('${ids.orgA}', v_tpl, '${ids.uA}', 'Created from template', null, null);
    perform pg_temp.assert((v->>'ok')::boolean, 'template copy ' || i || ' allowed: ' || v::text);
    v_copy := (v->>'jsa_id')::uuid;
    update forge_jsas set parent_jsa_id = null, version = 1, is_template = false where id = v_copy;
    delete from forge_jsa_revisions where version_jsa_id = v_copy;
    perform pg_temp.assert((select status || '/' || is_template::text || '/' || coalesce(parent_jsa_id::text, 'none') from forge_jsas where id = v_copy) = 'draft/false/none', 'copy ' || i || ' is a detached operational draft');
    perform pg_temp.assert((select count(*) from forge_jsa_steps where jsa_id = v_copy) = (select count(*) from forge_jsa_steps where jsa_id = v_tpl), 'steps copied');
  end loop;

  -- A template revision left open does not block another (templates are never approved).
  v := forge_create_jsa_revision('${ids.orgA}', v_tpl, '${ids.uA}', 'template rev a', null, null);
  perform pg_temp.assert((v->>'ok')::boolean, 'template revision allowed');
  v := forge_create_jsa_revision('${ids.orgA}', v_tpl, '${ids.uA}', 'template rev b', null, null);
  perform pg_temp.assert((v->>'ok')::boolean, 'second template revision allowed');

  -- The copy is operational: its own lineage keeps the rule.
  v := forge_create_jsa_revision('${ids.orgA}', v_copy, '${ids.uA}', 'revise copy', null, null);
  perform pg_temp.assert((v->>'ok')::boolean = false and v->>'error' like '%revision in progress%', 'operational draft lineage still limited: ' || v::text);
end $t$;`
  ))

test('a revision becomes active only from approved; direct status writes cannot skip review', () =>
  ok(
    ids => `
do $t$
declare v_jsa uuid := pg_temp.new_jsa('${ids.orgA}', '${ids.tplA}', '${ids.uA}'); v jsonb; v_seeded uuid;
  v_activate text := 'update forge_jsas set status = %L, validation_status = %L where id = %L';
begin
  -- The reported gap: draft -> active with validation_status forged in the same statement.
  perform pg_temp.expect_error(format(v_activate, 'active', 'validated', v_jsa), 'Only approved revisions can become active');
  perform pg_temp.assert((select status || '/' || validation_status || '/' || authorized_for_field_use from forge_jsas where id = v_jsa)
    = 'draft/not_validated/false', 'draft untouched, not field-authorized');

  -- Mid-review stages cannot jump to active either.
  perform pg_temp.transition('${ids.orgA}', v_jsa, 'site_validation', 'submit', '${ids.uA}');
  perform pg_temp.complete_validation_inputs(v_jsa, '${ids.uA}');
  perform pg_temp.decide('${ids.orgA}', v_jsa, '${ids.uA}', 'site_validation', 'validated');
  perform pg_temp.assert((select status from forge_jsas where id = v_jsa) = 'supervisor_review', 'at supervisor review');
  perform pg_temp.expect_error(format(v_activate, 'active', 'validated', v_jsa), 'Only approved revisions can become active');

  perform pg_temp.decide('${ids.orgA}', v_jsa, '${ids.uA}', 'supervisor_review', 'approved');
  perform pg_temp.decide('${ids.orgA}', v_jsa, '${ids.uA}', 'safety_manager_review', 'approved');
  v := forge_activate_jsa_revision('${ids.orgA}', v_jsa, '${ids.uA}', 'publish', '{}'::jsonb, null,
         (select row_version from forge_jsas where id = v_jsa), false);
  perform pg_temp.assert((v->>'ok')::boolean, 'approved -> active through the RPC: ' || coalesce(v->>'error', ''));

  -- Suspended cannot go straight back to active; reinstate returns it to approved, then publish.
  v := pg_temp.transition('${ids.orgA}', v_jsa, 'suspended', 'suspend', '${ids.uA}');
  perform pg_temp.assert((v->>'ok')::boolean, 'suspend: ' || coalesce(v->>'error', ''));
  perform pg_temp.expect_error(format('update forge_jsas set status = %L where id = %L', 'active', v_jsa), 'Only approved revisions can become active');
  v := pg_temp.transition('${ids.orgA}', v_jsa, 'approved', 'reinstate', '${ids.uA}');
  perform pg_temp.assert((v->>'ok')::boolean, 'reinstate: ' || coalesce(v->>'error', ''));
  v := forge_activate_jsa_revision('${ids.orgA}', v_jsa, '${ids.uA}', 'republish', '{}'::jsonb, null,
         (select row_version from forge_jsas where id = v_jsa), false);
  perform pg_temp.assert((v->>'ok')::boolean, 'reinstated revision republished: ' || coalesce(v->>'error', ''));
  perform pg_temp.assert((select authorized_for_field_use from forge_jsas where id = v_jsa), 'republished revision field-authorized');

  -- Seed and fixture loading keeps its escape hatch.
  v_seeded := pg_temp.new_jsa('${ids.orgA}', '${ids.tplA}', '${ids.uA}');
  perform set_config('forge.jsa_lifecycle_bypass', 'on', true);
  execute format(v_activate, 'active', 'validated', v_seeded);
  perform set_config('forge.jsa_lifecycle_bypass', 'off', true);
  perform pg_temp.assert((select status from forge_jsas where id = v_seeded) = 'active', 'bypass still loads active rows');
end $t$;`
  ))

test('acknowledgments only on the field-authorized revision, once per employee, append-only', () =>
  ok(
    ids => `
do $t$
declare v_jsa uuid := pg_temp.new_jsa('${ids.orgA}', '${ids.tplA}', '${ids.uA}');
  v_sql text := 'insert into forge_jsa_acknowledgments (organization_id, jsa_id, root_jsa_id, personnel_id, acknowledgment_statement, signature_method, signature_name, signature_reference) values (%L, %L, %L, %L, %L, %L, %L, %L)';
begin
  perform pg_temp.expect_error(format(v_sql, '${ids.orgA}', v_jsa, v_jsa, '${ids.pA}', 'I understand', 'typed_name', 'Ann Alpha', 'sha256:x'), 'active, site-validated');
  perform pg_temp.drive_to_active('${ids.orgA}', v_jsa, '${ids.uA}');
  execute format(v_sql, '${ids.orgA}', v_jsa, v_jsa, '${ids.pA}', 'I understand', 'typed_name', 'Ann Alpha', 'sha256:x');
  perform pg_temp.expect_error(format(v_sql, '${ids.orgA}', v_jsa, v_jsa, '${ids.pA}', 'I understand', 'typed_name', 'Ann Alpha', 'sha256:x'), 'duplicate|unique');
  perform pg_temp.expect_error(format(v_sql, '${ids.orgA}', v_jsa, v_jsa, '${ids.pB}', 'I understand', 'typed_name', 'Bea Beta', 'sha256:x'), 'Cross-organization');
  perform pg_temp.expect_error(format('update forge_jsa_acknowledgments set signature_name = %L where jsa_id = %L', 'x', v_jsa), 'append-only');
end $t$;`
  ))

test('pre-job briefing: field-authorized JSA only; additional hazards block authorization', () =>
  ok(
    ids => `
do $t$
declare v_jsa uuid := pg_temp.new_jsa('${ids.orgA}', '${ids.tplA}', '${ids.uA}'); v_exec uuid; v_report uuid;
  v_ins text := 'insert into forge_jsa_executions (organization_id, jsa_id, execution_number, status, location_id) values (%L, %L, %L, %L, %L) returning id';
begin
  perform pg_temp.expect_error(format(v_ins, '${ids.orgA}', v_jsa, 'EX-T1', 'planned', '${ids.locA}'), 'active, site-validated');
  perform pg_temp.drive_to_active('${ids.orgA}', v_jsa, '${ids.uA}');
  execute format(v_ins, '${ids.orgA}', v_jsa, 'EX-T1', 'planned', '${ids.locA}') into v_exec;

  update forge_jsa_executions set status = 'briefing' where id = v_exec;
  perform pg_temp.expect_error(format('update forge_jsa_executions set status = %L where id = %L', 'active', v_exec), 'authorization is blocked');

  insert into forge_jsa_field_hazard_reports (organization_id, jsa_id, execution_id, reported_by, description)
  values ('${ids.orgA}', v_jsa, v_exec, '${ids.uA}', 'Standing water near the panel') returning id into v_report;
  perform pg_temp.assert((select reassessment_required and authorization_status = 'blocked' from forge_jsa_executions where id = v_exec), 'hazard forces reassessment');
  perform pg_temp.expect_error(format('update forge_jsa_executions set authorization_status = %L where id = %L', 'authorized', v_exec), 'reassessed');

  update forge_jsa_field_hazard_reports set status = 'addressed', reviewed_by = '${ids.uA}', reviewed_at = now(), review_notes = 'Area dried, GFCI verified' where id = v_report;
  perform pg_temp.assert((select not reassessment_required and authorization_status = 'pending' from forge_jsa_executions where id = v_exec), 'reassessed returns to pending');
  update forge_jsa_executions set authorization_status = 'authorized', authorized_by = '${ids.uA}', authorized_at = now() where id = v_exec;
  update forge_jsa_executions set status = 'active' where id = v_exec;

  -- Suspending the JSA removes field authorization for new work.
  perform pg_temp.transition('${ids.orgA}', v_jsa, 'suspended', 'suspend', '${ids.uA}');
  perform pg_temp.assert((select not authorized_for_field_use from forge_jsas where id = v_jsa), 'suspended not field-authorized');
  perform pg_temp.expect_error(format(v_ins, '${ids.orgA}', v_jsa, 'EX-T2', 'planned', '${ids.locA}'), 'active, site-validated');
end $t$;`
  ))

test('stop-work reports require resolution details and restart authorization', () =>
  ok(
    ids => `
do $t$
declare v_id uuid;
begin
  insert into forge_jsa_stop_work_reports (organization_id, report_number, reported_by, description)
  values ('${ids.orgA}', next_forge_jsa_stop_work_number('${ids.orgA}'), '${ids.uA}', 'Guard removed on conveyor') returning id into v_id;
  perform pg_temp.assert((select report_number like 'SWR-%' from forge_jsa_stop_work_reports where id = v_id), 'numbered');
  perform pg_temp.expect_error(format('update forge_jsa_stop_work_reports set status = %L where id = %L', 'resolved', v_id), 'resolution');
  perform pg_temp.expect_error(format('update forge_jsa_stop_work_reports set status = %L, resolution = %L, resolved_by = %L, resolved_at = now() where id = %L', 'restart_authorized', 'Guard refitted', '${ids.uA}', v_id), 'restart');
  update forge_jsa_stop_work_reports set status = 'restart_authorized', resolution = 'Guard refitted', resolved_by = '${ids.uA}', resolved_at = now(),
    restart_authorized_by = '${ids.uA}', restart_authorized_at = now() where id = v_id;
end $t$;`
  ))

test('cross-tenant references are rejected', () =>
  ok(
    ids => `
do $t$
declare v_jsa uuid := pg_temp.new_jsa('${ids.orgA}', '${ids.tplA}', '${ids.uA}');
begin
  perform pg_temp.expect_error(format('update forge_jsas set location_id = %L where id = %L', '${ids.locB}', v_jsa), 'Cross-organization');
  perform pg_temp.expect_error(format('update forge_jsas set supervisor_personnel_id = %L where id = %L', '${ids.pB}', v_jsa), 'Cross-organization');
  perform pg_temp.expect_error(format($s$insert into forge_jsa_permit_requirements (organization_id, jsa_id, permit_type_key, verification_requirements) values (%L, %L, 'hot_work', 'x')$s$, '${ids.orgB}', v_jsa), 'foreign key');
  perform pg_temp.expect_error(format($s$insert into forge_jsa_assignments (organization_id, root_jsa_id, personnel_id) values (%L, %L, %L)$s$, '${ids.orgA}', v_jsa, '${ids.pB}'), 'Cross-organization');
  perform pg_temp.expect_error(format($s$insert into forge_jsa_executions (organization_id, jsa_id, execution_number) values (%L, %L, 'X')$s$, '${ids.orgB}', v_jsa), 'Cross-organization');
  perform pg_temp.expect_error(format($s$insert into forge_jsa_field_hazard_reports (organization_id, jsa_id, reported_by, description) values (%L, %L, %L, 'x')$s$, '${ids.orgB}', v_jsa, '${ids.uB}'), 'foreign key');
  perform pg_temp.assert(not exists (select 1 from forge_jsas where organization_id = '${ids.orgB}'), 'nothing written to org B');
end $t$;`
  ))

test('job steps reorder atomically and reject partial orders', () =>
  ok(
    ids => `
do $t$
declare v_jsa uuid := pg_temp.new_jsa('${ids.orgA}', '${ids.tplA}', '${ids.uA}'); v_ids uuid[]; v jsonb;
begin
  select array_agg(id order by step_number desc) into v_ids from forge_jsa_steps where jsa_id = v_jsa;
  v := forge_jsa_reorder_steps('${ids.orgA}', v_jsa, v_ids);
  perform pg_temp.assert((v->>'ok')::boolean, 'reorder ok');
  perform pg_temp.assert((select title from forge_jsa_steps where jsa_id = v_jsa and step_number = 1) = 'Replace part', 'order reversed');
  v := forge_jsa_reorder_steps('${ids.orgA}', v_jsa, v_ids[1:1]);
  perform pg_temp.assert((v->>'ok')::boolean = false, 'partial order rejected');
end $t$;`
  ))
