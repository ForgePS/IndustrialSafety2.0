-- Slice 16: Food Safety database guard checks, run in one transaction that is rolled back.
-- Covers one-company links, plan immutability once submitted, approval separation of duties, versioned
-- revisions through an approved change, database-evaluated critical limits, automatic deviations and lot holds,
-- immutable monitoring records, genealogy cycles, shipping only released product, deviation closeout rules,
-- environmental monitoring tests, change-control gates and no direct access for signed-in users.
--
-- Run against the local Supabase database (or any database with the migrations applied):
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f apps/web/tests/s16-food-safety-guards.sql
--
-- Fixed ids (16000000-0000-4000-8000-…): companies a000 / b000, locations a100 / b100, people a1 a2 a3 (A) and
-- b1 (B), products d1 (A) / d9 (B), suppliers e1 approved / e2 suspended, plan f1, steps 101-102, hazard 201,
-- controls 301 (numeric) / 302 (pass-fail CCP), lots 401-404, change 501, program 601, EMP program 602, site 701.

\pset tuples_only on
\pset format unaligned
begin;

create function pg_temp.expect_fail(p_sql text, p_pattern text, p_label text) returns void language plpgsql as $$
begin
  begin
    execute p_sql;
  exception when others then
    if sqlerrm !~* p_pattern then
      raise exception 'FAIL % — wrong error: %', p_label, sqlerrm;
    end if;
    raise notice 'ok - %', p_label;
    return;
  end;
  raise exception 'FAIL % — should have been refused', p_label;
end;
$$;

create function pg_temp.check(p_ok boolean, p_label text) returns void language plpgsql as $$
begin
  if not coalesce(p_ok, false) then
    raise exception 'FAIL %', p_label;
  end if;
  raise notice 'ok - %', p_label;
end;
$$;

-- Fixtures ----------------------------------------------------------------------------------------
insert into auth.users (id, email) values
  ('16000000-0000-4000-8000-0000000000a1', 's16-a1@example.test'),
  ('16000000-0000-4000-8000-0000000000a2', 's16-a2@example.test'),
  ('16000000-0000-4000-8000-0000000000a3', 's16-a3@example.test'),
  ('16000000-0000-4000-8000-0000000000b1', 's16-b1@example.test');
insert into public.organizations (id, name, slug, created_by) values
  ('16000000-0000-4000-8000-00000000a000', 'S16 Rice Mill', 's16-rice-mill', '16000000-0000-4000-8000-0000000000a1'),
  ('16000000-0000-4000-8000-00000000b000', 'S16 Other Co', 's16-other-co', '16000000-0000-4000-8000-0000000000b1');
insert into public.locations (id, organization_id, name) values
  ('16000000-0000-4000-8000-00000000a100', '16000000-0000-4000-8000-00000000a000', 'S16 Plant'),
  ('16000000-0000-4000-8000-00000000b100', '16000000-0000-4000-8000-00000000b000', 'S16 Other Plant');
insert into public.organization_memberships (organization_id, user_id) values
  ('16000000-0000-4000-8000-00000000a000', '16000000-0000-4000-8000-0000000000a1'),
  ('16000000-0000-4000-8000-00000000a000', '16000000-0000-4000-8000-0000000000a2'),
  ('16000000-0000-4000-8000-00000000a000', '16000000-0000-4000-8000-0000000000a3'),
  ('16000000-0000-4000-8000-00000000b000', '16000000-0000-4000-8000-0000000000b1')
on conflict (organization_id, user_id) do nothing;

-- Products and suppliers --------------------------------------------------------------------------
insert into public.forge_food_products (id, organization_id, name, allergens) values
  ('16000000-0000-4000-8000-0000000000d1', '16000000-0000-4000-8000-00000000a000', 'Long grain white rice', '{}'),
  ('16000000-0000-4000-8000-0000000000d9', '16000000-0000-4000-8000-00000000b000', 'Other company product', '{}');
select pg_temp.expect_fail($$insert into public.forge_food_products (organization_id, name, allergens) values ('16000000-0000-4000-8000-00000000a000', 'X', array['gluten'])$$, 'check', 'allergens limited to the Big 9');
select pg_temp.expect_fail($$insert into public.forge_food_products (organization_id, name) values ('16000000-0000-4000-8000-00000000a000', 'LONG GRAIN WHITE RICE')$$, 'duplicate|unique', 'one product per name, any case');

insert into public.forge_food_suppliers (id, organization_id, name, status, status_reason) values
  ('16000000-0000-4000-8000-0000000000e1', '16000000-0000-4000-8000-00000000a000', 'Delta Rough Rice Co-op', 'approved', null),
  ('16000000-0000-4000-8000-0000000000e2', '16000000-0000-4000-8000-00000000a000', 'Suspended Farms', 'suspended', 'Failed audit');
select pg_temp.expect_fail($$insert into public.forge_food_suppliers (organization_id, name, status) values ('16000000-0000-4000-8000-00000000a000', 'Bad', 'suspended')$$, 'check', 'suspending a supplier needs a reason');

-- Plans: one company, drafts only on insert -------------------------------------------------------
select pg_temp.expect_fail($$insert into public.forge_food_plans (organization_id, location_id, plan_family_id, plan_number, title) values ('16000000-0000-4000-8000-00000000a000', '16000000-0000-4000-8000-00000000b100', gen_random_uuid(), 'FSP-X', 'x')$$, 'one company', 'plan at another company''s location');
select pg_temp.expect_fail($$insert into public.forge_food_plans (organization_id, location_id, plan_family_id, plan_number, title, status) values ('16000000-0000-4000-8000-00000000a000', '16000000-0000-4000-8000-00000000a100', gen_random_uuid(), 'FSP-X', 'x', 'approved')$$, 'draft|check', 'a new plan starts as a draft');
select pg_temp.expect_fail($$insert into public.forge_food_plans (organization_id, location_id, plan_family_id, plan_number, title, pcqi_user_id) values ('16000000-0000-4000-8000-00000000a000', '16000000-0000-4000-8000-00000000a100', gen_random_uuid(), 'FSP-X', 'x', '16000000-0000-4000-8000-0000000000b1')$$, 'PCQI', 'PCQI must be a member');

insert into public.forge_food_plans (id, organization_id, location_id, plan_family_id, plan_number, title, created_by)
values ('16000000-0000-4000-8000-0000000000f1', '16000000-0000-4000-8000-00000000a000', '16000000-0000-4000-8000-00000000a100', '16000000-0000-4000-8000-0000000000f1',
        public.next_forge_food_number('16000000-0000-4000-8000-00000000a000', 'plan'), 'Milled rice food safety plan', '16000000-0000-4000-8000-0000000000a1');
select pg_temp.check((select plan_number from public.forge_food_plans where id = '16000000-0000-4000-8000-0000000000f1') = 'FSP-000001', 'plan numbers start at FSP-000001');

select pg_temp.expect_fail($$insert into public.forge_food_plan_products (organization_id, plan_id, product_id) values ('16000000-0000-4000-8000-00000000a000', '16000000-0000-4000-8000-0000000000f1', '16000000-0000-4000-8000-0000000000d9')$$, 'one company', 'another company''s product on the plan');
insert into public.forge_food_plan_products (organization_id, plan_id, product_id) values ('16000000-0000-4000-8000-00000000a000', '16000000-0000-4000-8000-0000000000f1', '16000000-0000-4000-8000-0000000000d1');

insert into public.forge_food_process_steps (id, organization_id, plan_id, sequence, name, step_type) values
  ('16000000-0000-4000-8000-000000000101', '16000000-0000-4000-8000-00000000a000', '16000000-0000-4000-8000-0000000000f1', 10, 'Drying', 'processing'),
  ('16000000-0000-4000-8000-000000000102', '16000000-0000-4000-8000-00000000a000', '16000000-0000-4000-8000-0000000000f1', 20, 'Metal detection', 'inspection');
insert into public.forge_food_hazards (id, organization_id, plan_id, step_id, hazard_type, description, severity, likelihood, requires_control, justification) values
  ('16000000-0000-4000-8000-000000000201', '16000000-0000-4000-8000-00000000a000', '16000000-0000-4000-8000-0000000000f1', '16000000-0000-4000-8000-000000000102', 'physical', 'Metal fragments from mill wear', 'high', 'medium', true, 'Huskers and polishers shed metal');

select pg_temp.expect_fail($$insert into public.forge_food_controls (organization_id, plan_id, step_id, control_type, code, name, measure_type, monitoring_procedure, frequency_minutes) values ('16000000-0000-4000-8000-00000000a000', '16000000-0000-4000-8000-0000000000f1', '16000000-0000-4000-8000-000000000101', 'process', 'PC-1', 'x', 'numeric', 'x', 60)$$, 'limits|check', 'a numeric control needs a limit');
select pg_temp.expect_fail($$insert into public.forge_food_controls (organization_id, plan_id, step_id, control_type, code, name, measure_type, monitoring_procedure, frequency_minutes) values ('16000000-0000-4000-8000-00000000a000', '16000000-0000-4000-8000-0000000000f1', '16000000-0000-4000-8000-000000000102', 'ccp', 'CCP-9', 'x', 'pass_fail', 'x', 60)$$, 'ccp|check', 'a CCP needs corrective action and verification procedures');

insert into public.forge_food_controls (id, organization_id, plan_id, step_id, hazard_id, control_type, code, name, measure_type, parameter, unit, critical_max, monitoring_procedure, frequency_minutes) values
  ('16000000-0000-4000-8000-000000000301', '16000000-0000-4000-8000-00000000a000', '16000000-0000-4000-8000-0000000000f1', '16000000-0000-4000-8000-000000000101', null, 'process', 'PC-MOIST-1', 'Dryer exit moisture', 'numeric', 'Moisture', '%', 14.0, 'Moisture meter every 2 hours', 120);
insert into public.forge_food_controls (id, organization_id, plan_id, step_id, hazard_id, control_type, code, name, measure_type, monitoring_procedure, frequency_minutes, corrective_action_procedure, verification_procedure) values
  ('16000000-0000-4000-8000-000000000302', '16000000-0000-4000-8000-00000000a000', '16000000-0000-4000-8000-0000000000f1', '16000000-0000-4000-8000-000000000102', '16000000-0000-4000-8000-000000000201', 'ccp', 'CCP-1', 'Metal detector', 'pass_fail', 'Test wands Fe/NFe/SS each hour', 60, 'Hold product since last good check', 'Daily records review');
select pg_temp.expect_fail($$insert into public.forge_food_controls (organization_id, plan_id, step_id, control_type, code, name, measure_type, monitoring_procedure, frequency_minutes, corrective_action_procedure, verification_procedure) values ('16000000-0000-4000-8000-00000000a000', '16000000-0000-4000-8000-0000000000f1', '16000000-0000-4000-8000-000000000102', 'ccp', 'ccp-1', 'dup', 'pass_fail', 'x', 60, 'x', 'y')$$, 'duplicate|unique', 'one control per code in a plan, any case');

-- No monitoring against a draft plan.
select pg_temp.expect_fail($$insert into public.forge_food_monitoring_logs (organization_id, plan_id, control_id, location_id, numeric_value) values ('16000000-0000-4000-8000-00000000a000', '16000000-0000-4000-8000-0000000000f1', '16000000-0000-4000-8000-000000000301', '16000000-0000-4000-8000-00000000a100', 12)$$, 'approved plan', 'no monitoring against a draft plan');

-- Review and approval: no approving without review, no self-approval, content frozen ---------------
select pg_temp.expect_fail($$update public.forge_food_plans set status = 'approved', approved_by = '16000000-0000-4000-8000-0000000000a2', approved_at = now() where id = '16000000-0000-4000-8000-0000000000f1'$$, 'can''t become', 'draft can''t jump to approved');
update public.forge_food_plans set status = 'in_review', submitted_by = '16000000-0000-4000-8000-0000000000a1', submitted_at = now() where id = '16000000-0000-4000-8000-0000000000f1';
select pg_temp.expect_fail($$update public.forge_food_plans set title = 'Edited' where id = '16000000-0000-4000-8000-0000000000f1'$$, 'can''t be changed', 'submitted plan header frozen');
select pg_temp.expect_fail($$insert into public.forge_food_process_steps (organization_id, plan_id, sequence, name, step_type) values ('16000000-0000-4000-8000-00000000a000', '16000000-0000-4000-8000-0000000000f1', 30, 'x', 'other')$$, 'can''t be changed', 'submitted plan steps frozen');
select pg_temp.expect_fail($$delete from public.forge_food_controls where id = '16000000-0000-4000-8000-000000000301'$$, 'can''t be changed', 'submitted plan controls can''t be deleted');
select pg_temp.expect_fail($$select public.forge_food_approve_plan('16000000-0000-4000-8000-00000000a000', '16000000-0000-4000-8000-0000000000f1', '16000000-0000-4000-8000-0000000000a1', 36)$$, 'other than', 'submitter can''t approve');
select pg_temp.expect_fail($$select public.forge_food_approve_plan('16000000-0000-4000-8000-00000000b000', '16000000-0000-4000-8000-0000000000f1', '16000000-0000-4000-8000-0000000000b1', 36)$$, 'not found', 'another company can''t approve it');
select public.forge_food_approve_plan('16000000-0000-4000-8000-00000000a000', '16000000-0000-4000-8000-0000000000f1', '16000000-0000-4000-8000-0000000000a2', 36);
select pg_temp.check((select status = 'approved' and reanalysis_due_on = (current_date + interval '36 months')::date from public.forge_food_plans where id = '16000000-0000-4000-8000-0000000000f1'), 'approved with reanalysis due in 36 months');
select pg_temp.expect_fail($$delete from public.forge_food_plans where id = '16000000-0000-4000-8000-0000000000f1'$$, 'draft plan', 'approved plan can''t be deleted');

-- Lots ---------------------------------------------------------------------------------------------
select pg_temp.expect_fail($$insert into public.forge_food_lots (organization_id, location_id, lot_number, lot_type, material_name, quantity, unit, produced_on) values ('16000000-0000-4000-8000-00000000a000', '16000000-0000-4000-8000-00000000a100', 'RR-1', 'ingredient', 'Rough rice', 1, 'lb', current_date)$$, 'check', 'ingredient lots need a supplier');
select pg_temp.expect_fail($$insert into public.forge_food_lots (organization_id, location_id, lot_number, lot_type, product_id, quantity, unit, produced_on) values ('16000000-0000-4000-8000-00000000a000', '16000000-0000-4000-8000-00000000a100', 'FG-X', 'finished', '16000000-0000-4000-8000-0000000000d9', 1, 'cs', current_date)$$, 'one company', 'another company''s product on a lot');
select pg_temp.expect_fail($$insert into public.forge_food_lots (organization_id, location_id, lot_number, lot_type, product_id, quantity, unit, produced_on) values ('16000000-0000-4000-8000-00000000a000', '16000000-0000-4000-8000-00000000a100', 'fg lower', 'finished', '16000000-0000-4000-8000-0000000000d1', 1, 'cs', current_date)$$, 'check', 'lot numbers are normalized upper case');

insert into public.forge_food_lots (id, organization_id, location_id, lot_number, lot_type, material_name, supplier_id, quantity, unit, produced_on, status) values
  ('16000000-0000-4000-8000-000000000401', '16000000-0000-4000-8000-00000000a000', '16000000-0000-4000-8000-00000000a100', 'RR-2026-001', 'ingredient', 'Rough rice', '16000000-0000-4000-8000-0000000000e1', 48000, 'lb', current_date - 3, 'released');
insert into public.forge_food_lots (id, organization_id, location_id, lot_number, lot_type, product_id, quantity, unit, produced_on, status) values
  ('16000000-0000-4000-8000-000000000402', '16000000-0000-4000-8000-00000000a000', '16000000-0000-4000-8000-00000000a100', 'FG-2026-001', 'finished', '16000000-0000-4000-8000-0000000000d1', 1200, 'cs', current_date - 1, 'released'),
  ('16000000-0000-4000-8000-000000000403', '16000000-0000-4000-8000-00000000a000', '16000000-0000-4000-8000-00000000a100', 'FG-2026-002', 'finished', '16000000-0000-4000-8000-0000000000d1', 800, 'cs', current_date, 'pending'),
  ('16000000-0000-4000-8000-000000000404', '16000000-0000-4000-8000-00000000a000', '16000000-0000-4000-8000-00000000a100', 'WIP-2026-001', 'wip', '16000000-0000-4000-8000-0000000000d1', 40000, 'lb', current_date - 2, 'released');
select pg_temp.expect_fail($$insert into public.forge_food_lots (organization_id, location_id, lot_number, lot_type, product_id, quantity, unit, produced_on) values ('16000000-0000-4000-8000-00000000b000', '16000000-0000-4000-8000-00000000b100', 'FG-2026-001', 'finished', '16000000-0000-4000-8000-0000000000d1', 1, 'cs', current_date)$$, 'one company', 'another company can''t point at this product');
select pg_temp.expect_fail($$update public.forge_food_lots set lot_number = 'FG-RENAMED' where id = '16000000-0000-4000-8000-000000000402'$$, 'can''t change', 'lot numbers are fixed');

-- Genealogy: rough rice -> WIP -> finished; no cycles
insert into public.forge_food_lot_links (organization_id, input_lot_id, output_lot_id, quantity) values
  ('16000000-0000-4000-8000-00000000a000', '16000000-0000-4000-8000-000000000401', '16000000-0000-4000-8000-000000000404', 46000),
  ('16000000-0000-4000-8000-00000000a000', '16000000-0000-4000-8000-000000000404', '16000000-0000-4000-8000-000000000402', 30000),
  ('16000000-0000-4000-8000-00000000a000', '16000000-0000-4000-8000-000000000404', '16000000-0000-4000-8000-000000000403', 10000);
select pg_temp.expect_fail($$insert into public.forge_food_lot_links (organization_id, input_lot_id, output_lot_id) values ('16000000-0000-4000-8000-00000000a000', '16000000-0000-4000-8000-000000000402', '16000000-0000-4000-8000-000000000401')$$, 'ingredient of itself', 'genealogy cycle refused');

-- Shipments: only released finished / WIP product
select pg_temp.expect_fail($$insert into public.forge_food_shipments (organization_id, lot_id, customer_name, shipped_on, quantity, unit) values ('16000000-0000-4000-8000-00000000a000', '16000000-0000-4000-8000-000000000403', 'Gulf Grocers', current_date, 10, 'cs')$$, 'released', 'pending lot can''t ship');
select pg_temp.expect_fail($$insert into public.forge_food_shipments (organization_id, lot_id, customer_name, shipped_on, quantity, unit) values ('16000000-0000-4000-8000-00000000a000', '16000000-0000-4000-8000-000000000401', 'Gulf Grocers', current_date, 10, 'lb')$$, 'released', 'ingredient lot can''t ship');
insert into public.forge_food_shipments (id, organization_id, lot_id, customer_name, shipped_on, quantity, unit) values
  ('16000000-0000-4000-8000-000000000801', '16000000-0000-4000-8000-00000000a000', '16000000-0000-4000-8000-000000000402', 'Gulf Grocers', current_date, 400, 'cs');
select pg_temp.expect_fail($$update public.forge_food_shipments set quantity = 1 where id = '16000000-0000-4000-8000-000000000801'$$, 'voided', 'shipment can''t be edited');

-- Monitoring: limits evaluated by the database, deviation + hold on a miss ---------------------------
insert into public.forge_food_monitoring_logs (id, organization_id, plan_id, control_id, location_id, numeric_value, within_limits, recorded_by) values
  ('16000000-0000-4000-8000-000000000901', '16000000-0000-4000-8000-00000000a000', '16000000-0000-4000-8000-0000000000f1', '16000000-0000-4000-8000-000000000301', '16000000-0000-4000-8000-00000000a100', 13.6, false, '16000000-0000-4000-8000-0000000000a3');
select pg_temp.check((select within_limits from public.forge_food_monitoring_logs where id = '16000000-0000-4000-8000-000000000901'), 'within_limits computed by the database (caller said false)');
select pg_temp.check(not exists (select 1 from public.forge_food_deviations where monitoring_log_id = '16000000-0000-4000-8000-000000000901'), 'in-limit reading opens no deviation');

select pg_temp.expect_fail($$insert into public.forge_food_monitoring_logs (organization_id, plan_id, control_id, location_id, passed) values ('16000000-0000-4000-8000-00000000a000', '16000000-0000-4000-8000-0000000000f1', '16000000-0000-4000-8000-000000000301', '16000000-0000-4000-8000-00000000a100', true)$$, 'measured value|check', 'numeric control needs a value');
select pg_temp.expect_fail($$insert into public.forge_food_monitoring_logs (organization_id, plan_id, control_id, location_id, numeric_value) values ('16000000-0000-4000-8000-00000000b000', '16000000-0000-4000-8000-0000000000f1', '16000000-0000-4000-8000-000000000301', '16000000-0000-4000-8000-00000000b100', 12)$$, 'one company', 'another company can''t log against this plan');

insert into public.forge_food_monitoring_logs (id, organization_id, plan_id, control_id, location_id, lot_id, passed, recorded_by, notes) values
  ('16000000-0000-4000-8000-000000000902', '16000000-0000-4000-8000-00000000a000', '16000000-0000-4000-8000-0000000000f1', '16000000-0000-4000-8000-000000000302', '16000000-0000-4000-8000-00000000a100', '16000000-0000-4000-8000-000000000403', false, '16000000-0000-4000-8000-0000000000a3', 'SS wand not rejected');
select pg_temp.check((select count(*) = 1 from public.forge_food_deviations d where d.monitoring_log_id = '16000000-0000-4000-8000-000000000902' and d.status = 'open' and d.disposition = 'hold' and d.deviation_number = 'FSD-000001'), 'failed CCP check opened deviation FSD-000001 with the lot on hold');
select pg_temp.check((select status = 'on_hold' and status_reason like 'Held by deviation%' from public.forge_food_lots where id = '16000000-0000-4000-8000-000000000403'), 'lot named on the reading went on hold');
select pg_temp.check((select count(*) = 1 from public.forge_food_deviation_lots dl join public.forge_food_deviations d on d.id = dl.deviation_id where d.monitoring_log_id = '16000000-0000-4000-8000-000000000902'), 'deviation lists the held lot');

-- Monitoring records: review once, by someone else; otherwise immutable
select pg_temp.expect_fail($$update public.forge_food_monitoring_logs set numeric_value = 12 where id = '16000000-0000-4000-8000-000000000901'$$, 'can''t be changed', 'reading can''t be edited');
select pg_temp.expect_fail($$update public.forge_food_monitoring_logs set reviewed_by = '16000000-0000-4000-8000-0000000000a3', reviewed_at = now() where id = '16000000-0000-4000-8000-000000000901'$$, 'check|reviewer', 'recorder can''t review own record');
update public.forge_food_monitoring_logs set reviewed_by = '16000000-0000-4000-8000-0000000000a2', reviewed_at = now() where id = '16000000-0000-4000-8000-000000000901';
select pg_temp.expect_fail($$update public.forge_food_monitoring_logs set reviewed_by = '16000000-0000-4000-8000-0000000000a1', reviewed_at = now() where id = '16000000-0000-4000-8000-000000000901'$$, 'can''t be changed', 'review recorded once');

-- Deviation closeout: corrected needs 117.150 fields; closer isn't the corrector; closed is final ------
select pg_temp.expect_fail($$update public.forge_food_deviations set status = 'corrected', corrected_by = '16000000-0000-4000-8000-0000000000a2', corrected_at = now() where monitoring_log_id = '16000000-0000-4000-8000-000000000902'$$, 'check|correction', 'corrected needs root cause, actions and disposition');
update public.forge_food_deviations
set status = 'corrected', root_cause = 'Reject arm air pressure low', corrective_action = 'Restored air supply, re-tested, re-ran held product', prevent_recurrence = 'Added air pressure check to pre-op',
    disposition = 'reworked', corrected_by = '16000000-0000-4000-8000-0000000000a2', corrected_at = now()
where monitoring_log_id = '16000000-0000-4000-8000-000000000902';
select pg_temp.expect_fail($$update public.forge_food_deviations set status = 'closed', closed_by = '16000000-0000-4000-8000-0000000000a2', closed_at = now() where monitoring_log_id = '16000000-0000-4000-8000-000000000902'$$, 'check|separation', 'corrector can''t close own deviation');
update public.forge_food_deviations set status = 'closed', closed_by = '16000000-0000-4000-8000-0000000000a1', closed_at = now() where monitoring_log_id = '16000000-0000-4000-8000-000000000902';
select pg_temp.expect_fail($$update public.forge_food_deviations set root_cause = 'changed' where monitoring_log_id = '16000000-0000-4000-8000-000000000902'$$, 'closed record', 'closed deviation is final');
select pg_temp.expect_fail($$update public.forge_food_deviations set status = 'open' where monitoring_log_id = '16000000-0000-4000-8000-000000000902'$$, 'closed record|can''t become', 'closed deviation can''t reopen');

-- Verification ------------------------------------------------------------------------------------
select pg_temp.expect_fail($$insert into public.forge_food_verifications (organization_id, plan_id, location_id, verification_type, performed_on, acceptable) values ('16000000-0000-4000-8000-00000000a000', '16000000-0000-4000-8000-0000000000f1', '16000000-0000-4000-8000-00000000a100', 'calibration', current_date, false)$$, 'check', 'unacceptable verification needs findings');
insert into public.forge_food_verifications (id, organization_id, plan_id, control_id, location_id, verification_type, performed_on, acceptable, performed_by) values
  ('16000000-0000-4000-8000-000000000a01', '16000000-0000-4000-8000-00000000a000', '16000000-0000-4000-8000-0000000000f1', '16000000-0000-4000-8000-000000000301', '16000000-0000-4000-8000-00000000a100', 'calibration', current_date, true, '16000000-0000-4000-8000-0000000000a2');
select pg_temp.expect_fail($$update public.forge_food_verifications set acceptable = false, findings = 'x' where id = '16000000-0000-4000-8000-000000000a01'$$, 'can''t be changed', 'verification record is final');

-- Management of change and plan revision --------------------------------------------------------------
select pg_temp.expect_fail($$insert into public.forge_food_changes (organization_id, change_number, location_id, title, change_type, description, reason, impact) values ('16000000-0000-4000-8000-00000000a000', 'MOC-X', '16000000-0000-4000-8000-00000000a100', 'x', 'equipment', 'x', 'x', 'high')$$, 'check', 'high-impact change needs a risk assessment');
insert into public.forge_food_changes (id, organization_id, change_number, location_id, plan_id, title, change_type, description, reason, impact, risk_assessment, requires_plan_revision, requested_by) values
  ('16000000-0000-4000-8000-000000000501', '16000000-0000-4000-8000-00000000a000', public.next_forge_food_number('16000000-0000-4000-8000-00000000a000', 'change'), '16000000-0000-4000-8000-00000000a100', '16000000-0000-4000-8000-0000000000f1',
   'Tighten dryer moisture limit to 13.5%', 'critical_limit', 'Lower the PC-MOIST-1 maximum', 'Mold risk in summer storage', 'high', 'Lower limit reduces mold growth', true, '16000000-0000-4000-8000-0000000000a1');
select pg_temp.expect_fail($$select public.forge_food_revise_plan('16000000-0000-4000-8000-00000000a000', '16000000-0000-4000-8000-0000000000f1', '16000000-0000-4000-8000-000000000501', '16000000-0000-4000-8000-0000000000a1')$$, 'must be approved', 'revision needs an approved change');
update public.forge_food_changes set status = 'submitted', submitted_at = now() where id = '16000000-0000-4000-8000-000000000501';
select pg_temp.expect_fail($$update public.forge_food_changes set title = 'Edited' where id = '16000000-0000-4000-8000-000000000501'$$, 'can''t be edited', 'submitted change frozen');
select pg_temp.expect_fail($$update public.forge_food_changes set status = 'approved', decided_by = '16000000-0000-4000-8000-0000000000a1', decided_at = now() where id = '16000000-0000-4000-8000-000000000501'$$, 'check|separation', 'requester can''t approve own change');
update public.forge_food_changes set status = 'approved', decided_by = '16000000-0000-4000-8000-0000000000a2', decided_at = now() where id = '16000000-0000-4000-8000-000000000501';
select pg_temp.expect_fail($$update public.forge_food_changes set status = 'implemented', implemented_by = '16000000-0000-4000-8000-0000000000a1', implemented_at = now() where id = '16000000-0000-4000-8000-000000000501'$$, 'must be approved', 'can''t implement before the revised plan is approved');

select public.forge_food_revise_plan('16000000-0000-4000-8000-00000000a000', '16000000-0000-4000-8000-0000000000f1', '16000000-0000-4000-8000-000000000501', '16000000-0000-4000-8000-0000000000a1');
select pg_temp.expect_fail($$select public.forge_food_revise_plan('16000000-0000-4000-8000-00000000a000', '16000000-0000-4000-8000-0000000000f1', '16000000-0000-4000-8000-000000000501', '16000000-0000-4000-8000-0000000000a1')$$, 'already', 'one revision per change');

create temporary table s16_rev as select * from public.forge_food_plans where plan_family_id = '16000000-0000-4000-8000-0000000000f1' and version = 2;
select pg_temp.check((select status = 'draft' and plan_number = 'FSP-000001' and change_id = '16000000-0000-4000-8000-000000000501' from s16_rev), 'revision is draft version 2 with the same number, linked to the change');
select pg_temp.check((select count(*) = 2 from public.forge_food_process_steps where plan_id = (select id from s16_rev)), 'steps copied');
select pg_temp.check((select count(*) = 2 from public.forge_food_controls where plan_id = (select id from s16_rev)), 'controls copied');
select pg_temp.check((select h.step_id = s.id from public.forge_food_hazards h join public.forge_food_process_steps s on s.plan_id = h.plan_id and s.sequence = 20 where h.plan_id = (select id from s16_rev)), 'hazard remapped to the copied step');
select pg_temp.check((select c.hazard_id = h.id from public.forge_food_controls c join public.forge_food_hazards h on h.plan_id = c.plan_id where c.plan_id = (select id from s16_rev) and c.code = 'CCP-1'), 'control remapped to the copied hazard');

update public.forge_food_controls set critical_max = 13.5 where plan_id = (select id from s16_rev) and code = 'PC-MOIST-1';
update public.forge_food_plans set status = 'in_review', submitted_by = '16000000-0000-4000-8000-0000000000a1', submitted_at = now() where id = (select id from s16_rev);
select public.forge_food_approve_plan('16000000-0000-4000-8000-00000000a000', (select id from s16_rev), '16000000-0000-4000-8000-0000000000a2', 36);
select pg_temp.check((select status = 'superseded' from public.forge_food_plans where id = '16000000-0000-4000-8000-0000000000f1'), 'version 1 superseded on approval of version 2');
select pg_temp.expect_fail($$insert into public.forge_food_monitoring_logs (organization_id, plan_id, control_id, location_id, numeric_value) values ('16000000-0000-4000-8000-00000000a000', '16000000-0000-4000-8000-0000000000f1', '16000000-0000-4000-8000-000000000301', '16000000-0000-4000-8000-00000000a100', 12)$$, 'approved plan', 'no monitoring against a superseded version');

insert into public.forge_food_monitoring_logs (organization_id, plan_id, control_id, location_id, numeric_value, recorded_by)
select '16000000-0000-4000-8000-00000000a000', p.id, c.id, '16000000-0000-4000-8000-00000000a100', 13.7, '16000000-0000-4000-8000-0000000000a3'
from s16_rev p join public.forge_food_controls c on c.plan_id = p.id and c.code = 'PC-MOIST-1';
select pg_temp.check((select count(*) = 1 from public.forge_food_deviations d join s16_rev p on p.id = d.plan_id where d.status = 'open' and d.disposition = 'pending'), '13.7% is now outside the revised 13.5% limit: deviation opened, no lot so disposition pending');

update public.forge_food_changes set status = 'implemented', implemented_by = '16000000-0000-4000-8000-0000000000a1', implemented_at = now() where id = '16000000-0000-4000-8000-000000000501';
select pg_temp.expect_fail($$update public.forge_food_changes set status = 'verified', verified_by = '16000000-0000-4000-8000-0000000000a2', verified_at = now() where id = '16000000-0000-4000-8000-000000000501'$$, 'check|verified', 'verifying needs notes');
update public.forge_food_changes set status = 'verified', verified_by = '16000000-0000-4000-8000-0000000000a2', verified_at = now(), verification_notes = 'Two weeks of readings at or under 13.5%' where id = '16000000-0000-4000-8000-000000000501';
select pg_temp.expect_fail($$update public.forge_food_changes set verification_notes = 'edited' where id = '16000000-0000-4000-8000-000000000501'$$, 'closed change', 'verified change is final');

-- Prerequisite programs, completions, environmental monitoring ------------------------------------
insert into public.forge_food_programs (id, organization_id, location_id, program_type, name) values
  ('16000000-0000-4000-8000-000000000601', '16000000-0000-4000-8000-00000000a000', '16000000-0000-4000-8000-00000000a100', 'sanitation', 'Master sanitation schedule'),
  ('16000000-0000-4000-8000-000000000602', '16000000-0000-4000-8000-00000000a000', '16000000-0000-4000-8000-00000000a100', 'environmental_monitoring', 'Packing room EMP');
select pg_temp.expect_fail($$insert into public.forge_food_emp_sites (organization_id, program_id, site_code, zone, description, tests, frequency_days, next_due_on) values ('16000000-0000-4000-8000-00000000a000', '16000000-0000-4000-8000-000000000601', 'Z1-01', 1, 'x', array['listeria_spp'], 7, current_date)$$, 'environmental monitoring program', 'swab sites only in an EMP program');
select pg_temp.expect_fail($$insert into public.forge_food_emp_sites (organization_id, program_id, site_code, zone, description, tests, frequency_days, next_due_on) values ('16000000-0000-4000-8000-00000000a000', '16000000-0000-4000-8000-000000000602', 'Z1-01', 1, 'x', array['atp'], 7, current_date)$$, 'check', 'ATP sites need the RLU limit');
insert into public.forge_food_emp_sites (id, organization_id, program_id, site_code, zone, description, tests, frequency_days, next_due_on) values
  ('16000000-0000-4000-8000-000000000701', '16000000-0000-4000-8000-00000000a000', '16000000-0000-4000-8000-000000000602', 'Z1-01', 1, 'Bagger discharge chute', array['listeria_spp'], 7, current_date);
select pg_temp.expect_fail($$insert into public.forge_food_emp_samples (organization_id, site_id, test) values ('16000000-0000-4000-8000-00000000a000', '16000000-0000-4000-8000-000000000701', 'salmonella')$$, 'site''s tests', 'sample test must be one of the site''s');
insert into public.forge_food_emp_samples (id, organization_id, site_id, test) values ('16000000-0000-4000-8000-000000000b01', '16000000-0000-4000-8000-00000000a000', '16000000-0000-4000-8000-000000000701', 'listeria_spp');
select pg_temp.expect_fail($$update public.forge_food_emp_samples set result = 'negative' where id = '16000000-0000-4000-8000-000000000b01'$$, 'check', 'a result needs its time');
update public.forge_food_emp_samples set result = 'negative', resulted_at = now(), resulted_by = '16000000-0000-4000-8000-0000000000a2' where id = '16000000-0000-4000-8000-000000000b01';
select pg_temp.expect_fail($$update public.forge_food_emp_samples set result = 'positive' where id = '16000000-0000-4000-8000-000000000b01'$$, 'resulted sample', 'resulted sample is final');

insert into public.forge_food_program_tasks (id, organization_id, program_id, name, frequency_days, next_due_on) values
  ('16000000-0000-4000-8000-000000000c01', '16000000-0000-4000-8000-00000000a000', '16000000-0000-4000-8000-000000000601', 'Clean and inspect huskers', 7, current_date);
insert into public.forge_food_task_completions (id, organization_id, task_id, completed_on, completed_by, passed) values
  ('16000000-0000-4000-8000-000000000c11', '16000000-0000-4000-8000-00000000a000', '16000000-0000-4000-8000-000000000c01', current_date, '16000000-0000-4000-8000-0000000000a3', true);
select pg_temp.expect_fail($$insert into public.forge_food_task_completions (organization_id, task_id, completed_on, passed) values ('16000000-0000-4000-8000-00000000a000', '16000000-0000-4000-8000-000000000c01', current_date, false)$$, 'check', 'failed completion needs notes');
select pg_temp.expect_fail($$update public.forge_food_task_completions set verified_by = '16000000-0000-4000-8000-0000000000a3', verified_at = now() where id = '16000000-0000-4000-8000-000000000c11'$$, 'check|separation', 'completer can''t verify own task');
select pg_temp.expect_fail($$update public.forge_food_task_completions set passed = false, notes = 'x' where id = '16000000-0000-4000-8000-000000000c11'$$, 'can''t be changed', 'completion is final');

-- Traces --------------------------------------------------------------------------------------------
insert into public.forge_food_trace_exercises (id, organization_id, trace_number, kind, start_lot_id, direction, target_minutes) values
  ('16000000-0000-4000-8000-000000000d01', '16000000-0000-4000-8000-00000000a000', public.next_forge_food_number('16000000-0000-4000-8000-00000000a000', 'trace'), 'mock', '16000000-0000-4000-8000-000000000401', 'forward', 120);
update public.forge_food_trace_exercises set completed_at = now(), summary = '{}'::jsonb, within_target = true where id = '16000000-0000-4000-8000-000000000d01';
select pg_temp.expect_fail($$update public.forge_food_trace_exercises set notes = 'x' where id = '16000000-0000-4000-8000-000000000d01'$$, 'closed record', 'completed trace is final');

-- No direct access for signed-in users -----------------------------------------------------------------
select pg_temp.check(not has_table_privilege('authenticated', 'public.forge_food_lots', 'select'), 'authenticated has no direct access to lots');
select pg_temp.check(not has_table_privilege('anon', 'public.forge_food_monitoring_logs', 'insert'), 'anon has no direct access to monitoring');
select pg_temp.check(not has_function_privilege('authenticated', 'public.forge_food_approve_plan(uuid, uuid, uuid, integer)', 'execute'), 'authenticated can''t call plan approval');
select pg_temp.check((select bool_and(relrowsecurity) from pg_class where relname like 'forge_food_%' and relkind = 'r' and relnamespace = 'public'::regnamespace), 'RLS on for every food safety table');
select pg_temp.check((select count(*) = 6 from public.forge_permission_registry where feature_key = 'food_safety'), 'six food safety permissions');

\echo 'All slice 16 guard checks passed (rolled back).'
rollback;
