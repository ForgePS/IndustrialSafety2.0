-- =============================================================================
-- Demo plant: Cypress Bend Rice Mill — Food Safety (slice 16).
-- Local development and sales-demo data only. Loaded after seed.sql, 10_cypress_bend_plant.sql (company,
-- Main Plant, admin and demo user), 15_sales_demo_owner.sql (second owner, who approves) and 35_* (assets, LOTO).
--
-- Everything goes in the way the application writes it, so the database guards run: the plan is drafted,
-- submitted by the admin and approved by the sales-demo owner; readings are checked against the limits by the
-- database, and the one out-of-limit moisture reading opens deviation FSD-000001 and holds its lot.
--
-- Id namespace 70000000-0000-4000-8000-xxxxxxxxxxxx:
--   products 0000000001NN, suppliers 0000000002NN, plan 000000000301, steps 0000000004NN, hazards 0000000005NN,
--   controls 0000000006NN, lots 0000000007NN, programs 0000000008NN, program tasks 0000000009NN,
--   EMP sites 0000000010NN, change 000000001101, trace 000000001201
-- =============================================================================

-- People and places
--   company 20000000-0000-4000-8000-000000000100   Main Plant 20000000-0000-4000-8000-000000000300
--   admin   20000000-0000-4000-8000-000000000001   demo user (employee) 20000000-0000-4000-8000-000000000002
--   sales demo owner 61000000-0000-4000-8000-000000000001

insert into public.forge_food_settings (organization_id) values ('20000000-0000-4000-8000-000000000100') on conflict do nothing;

-- -----------------------------------------------------------------------------
-- Products and suppliers
-- -----------------------------------------------------------------------------

insert into public.forge_food_products (id, organization_id, name, code, description, intended_use, allergens, shelf_life_days, created_by, updated_by)
values
  ('70000000-0000-4000-8000-000000000101', '20000000-0000-4000-8000-000000000100', 'Long Grain White Rice, 25 lb', 'LGW-25',
   'Milled, polished long grain white rice in 25 lb multiwall paper bags.', 'Cooked before eating by consumers and food service; general public.', '{}', 730,
   '20000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001'),
  ('70000000-0000-4000-8000-000000000102', '20000000-0000-4000-8000-000000000100', 'Parboiled Rice, 50 lb', 'PB-50',
   'Parboiled long grain rice in 50 lb poly-woven bags for food service.', 'Cooked before eating by food service; general public.', '{}', 730,
   '20000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001'),
  ('70000000-0000-4000-8000-000000000103', '20000000-0000-4000-8000-000000000100', 'Cajun Seasoned Rice Mix, 8 oz', 'CRM-08',
   'Long grain rice with a seasoning packet (dried cheese, wheat flour, soy sauce powder, spices).', 'Cooked before eating by consumers; general public.', array['milk', 'wheat', 'soybeans'], 540,
   '20000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001')
on conflict (id) do nothing;

insert into public.forge_food_suppliers (id, organization_id, name, contact_name, contact_email, materials, risk_level, status, status_reason, approved_on, next_review_on, created_by, updated_by)
values
  ('70000000-0000-4000-8000-000000000201', '20000000-0000-4000-8000-000000000100', 'Delta Rough Rice Growers Co-op', 'Marcy Thibodeaux', 'qa@deltaroughrice.example',
   'Rough (paddy) rice, long grain. COA with aflatoxin and pesticide screen per lot.', 'medium', 'approved', null, current_date - 120, current_date + 245,
   '20000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001'),
  ('70000000-0000-4000-8000-000000000202', '20000000-0000-4000-8000-000000000100', 'Bayou Packaging Supply', 'Luis Ortega', 'orders@bayoupack.example',
   'Multiwall paper and poly-woven bags, food-contact grade, letter of guarantee on file.', 'low', 'approved', null, current_date - 200, current_date + 165,
   '20000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001'),
  ('70000000-0000-4000-8000-000000000203', '20000000-0000-4000-8000-000000000100', 'Gulf Coast Seasonings', 'Renee Fontenot', 'quality@gulfseasonings.example',
   'Cajun seasoning blend (contains milk, wheat, soy).', 'high', 'conditional', 'Third-party audit certificate expires next month; COA and allergen statement required with every lot.', current_date - 30, current_date + 30,
   '20000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001')
on conflict (id) do nothing;

-- -----------------------------------------------------------------------------
-- Food safety plan: drafted, submitted by the admin, approved by the sales-demo owner
-- -----------------------------------------------------------------------------

insert into public.forge_food_plans (id, organization_id, location_id, plan_family_id, version, plan_number, title, scope_description, pcqi_user_id, created_by, updated_by, created_at)
select '70000000-0000-4000-8000-000000000301', '20000000-0000-4000-8000-000000000100', '20000000-0000-4000-8000-000000000300', '70000000-0000-4000-8000-000000000301', 1,
  public.next_forge_food_number('20000000-0000-4000-8000-000000000100', 'plan'),
  'Cypress Bend milled rice food safety plan',
  'Receiving of rough rice, drying and storage, cleaning, hulling and milling, seasoning blend for rice mixes, packaging, metal detection and shipping at the Main Plant. Products are raw agricultural commodities further processed into shelf-stable milled rice, cooked by the consumer. Ambient dry storage and distribution.',
  '20000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', now() - interval '60 days'
where not exists (select 1 from public.forge_food_plans where id = '70000000-0000-4000-8000-000000000301');

insert into public.forge_food_plan_products (organization_id, plan_id, product_id)
select '20000000-0000-4000-8000-000000000100', '70000000-0000-4000-8000-000000000301', p.id
from public.forge_food_products p
where p.id in ('70000000-0000-4000-8000-000000000101', '70000000-0000-4000-8000-000000000102', '70000000-0000-4000-8000-000000000103')
  and exists (select 1 from public.forge_food_plans where id = '70000000-0000-4000-8000-000000000301' and status = 'draft')
on conflict do nothing;

insert into public.forge_food_process_steps (id, organization_id, plan_id, sequence, name, step_type, description)
select v.id::uuid, '20000000-0000-4000-8000-000000000100', '70000000-0000-4000-8000-000000000301', v.seq, v.name, v.step_type, v.descr
from (values
  ('70000000-0000-4000-8000-000000000401', 10, 'Receive rough rice', 'receiving', 'Truck sampled at the probe, graded and dumped at DC-1. Supplier COA checked before dumping.'),
  ('70000000-0000-4000-8000-000000000402', 20, 'Dry and store', 'storage', 'Column dryers bring rice to storage moisture; held in aerated bins.'),
  ('70000000-0000-4000-8000-000000000403', 30, 'Clean and destone', 'preparation', 'Scalper, aspirator and destoner remove foreign material.'),
  ('70000000-0000-4000-8000-000000000404', 40, 'Hull and mill', 'processing', 'Rubber-roll huskers, whiteners and polishers.'),
  ('70000000-0000-4000-8000-000000000405', 50, 'Blend seasoning (rice mixes)', 'processing', 'Seasoning packets filled on the dedicated mix line; allergen-containing.'),
  ('70000000-0000-4000-8000-000000000406', 60, 'Package and label', 'packaging', 'Baggers and label printers; allergen statement printed for mixes.'),
  ('70000000-0000-4000-8000-000000000407', 70, 'Metal detection', 'inspection', 'Every bag passes the metal detector with automatic reject.'),
  ('70000000-0000-4000-8000-000000000408', 80, 'Store and ship', 'shipping', 'Palletized, stretch-wrapped, shipped in clean, inspected trailers.')
) as v(id, seq, name, step_type, descr)
where exists (select 1 from public.forge_food_plans where id = '70000000-0000-4000-8000-000000000301' and status = 'draft')
on conflict (id) do nothing;

insert into public.forge_food_hazards (id, organization_id, plan_id, step_id, hazard_type, description, severity, likelihood, requires_control, justification)
select v.id::uuid, '20000000-0000-4000-8000-000000000100', '70000000-0000-4000-8000-000000000301', v.step::uuid, v.htype, v.descr, v.sev, v.lik, v.req, v.just
from (values
  ('70000000-0000-4000-8000-000000000501', '70000000-0000-4000-8000-000000000401', 'chemical', 'Aflatoxin and pesticide residues above action levels in incoming rough rice', 'high', 'medium', true,
   'Hazard is controlled at the supplier (growing and storage). Supply-chain control: COA per lot with aflatoxin and pesticide screen; approved suppliers only.'),
  ('70000000-0000-4000-8000-000000000502', '70000000-0000-4000-8000-000000000402', 'biological', 'Mold growth and mycotoxin formation if stored too wet', 'high', 'medium', true,
   'Rice above 14% moisture supports mold growth in storage. Drying to a maximum exit moisture prevents it.'),
  ('70000000-0000-4000-8000-000000000503', '70000000-0000-4000-8000-000000000403', 'physical', 'Stones and field debris', 'medium', 'low', false,
   'Destoner and aspirator are GMP equipment under preventive maintenance; downstream metal detection does not cover stones but the stone hazard is low after cleaning (no complaints in 5 years).'),
  ('70000000-0000-4000-8000-000000000504', '70000000-0000-4000-8000-000000000405', 'allergen', 'Milk, wheat and soy cross-contact from seasoning into plain rice products', 'high', 'medium', true,
   'Seasoning line shares the packaging room with plain rice baggers. Changeover cleaning and verification are needed.'),
  ('70000000-0000-4000-8000-000000000505', '70000000-0000-4000-8000-000000000406', 'allergen', 'Undeclared allergens from wrong label or packaging', 'high', 'low', true,
   'Mislabeling is the leading cause of allergen recalls. Label check at every run start and roll change.'),
  ('70000000-0000-4000-8000-000000000506', '70000000-0000-4000-8000-000000000407', 'physical', 'Metal fragments from husker, whitener and polisher wear', 'high', 'medium', true,
   'Milling equipment sheds metal. Metal detection with automatic reject is the CCP.')
) as v(id, step, htype, descr, sev, lik, req, just)
where exists (select 1 from public.forge_food_plans where id = '70000000-0000-4000-8000-000000000301' and status = 'draft')
on conflict (id) do nothing;

insert into public.forge_food_controls (id, organization_id, plan_id, step_id, hazard_id, control_type, code, name, measure_type, parameter, unit, critical_min, critical_max,
  monitoring_procedure, frequency_minutes, corrective_action_procedure, verification_procedure)
select v.id::uuid, '20000000-0000-4000-8000-000000000100', '70000000-0000-4000-8000-000000000301', v.step::uuid, v.hazard::uuid, v.ctype, v.code, v.name, v.mtype, v.param, v.unit, v.cmin, v.cmax,
  v.mon, v.freq, v.ca, v.ver
from (values
  ('70000000-0000-4000-8000-000000000601', '70000000-0000-4000-8000-000000000401', '70000000-0000-4000-8000-000000000501', 'supply_chain', 'SC-1', 'Supplier COA review', 'pass_fail', null, null, null::numeric, null::numeric,
   'Receiving clerk checks the COA for each load: aflatoxin under 20 ppb and pesticide screen passing. No COA or failing COA = fail.', 1440,
   'Reject the load or hold it unloaded; notify QA; request the supplier''s investigation.', 'QA reviews COA records weekly; annual supplier verification sampling.'),
  ('70000000-0000-4000-8000-000000000602', '70000000-0000-4000-8000-000000000402', '70000000-0000-4000-8000-000000000502', 'process', 'PC-MOIST-1', 'Dryer exit moisture', 'numeric', 'Moisture at dryer exit', '%', null::numeric, 14.0::numeric,
   'Dryer operator takes a sample at the dryer discharge every 2 hours and reads it on the calibrated moisture meter.', 120,
   'Divert to the wet bin and redry; hold rice dried since the last good reading; investigate dryer settings.', 'Moisture meter checked daily against the reference sample; QA reviews dryer logs weekly.'),
  ('70000000-0000-4000-8000-000000000603', '70000000-0000-4000-8000-000000000407', '70000000-0000-4000-8000-000000000506', 'ccp', 'CCP-1', 'Metal detector (Fe 1.5 mm, NFe 2.0 mm, SS 2.5 mm)', 'pass_fail', null, null, null::numeric, null::numeric,
   'Packaging lead passes the Fe, NFe and SS test wands through the detector at the leading, middle and trailing edge of a bag at start-up and every hour; all must be rejected.', 60,
   'Stop the line. Hold all product since the last passing check, re-run it through a working detector, repair and re-test the detector, record the disposition.',
   'QA reviews CCP-1 records daily; detector sensitivity validated by the manufacturer annually; supervisor observes a check weekly.'),
  ('70000000-0000-4000-8000-000000000604', '70000000-0000-4000-8000-000000000405', '70000000-0000-4000-8000-000000000504', 'allergen', 'ALG-1', 'Allergen changeover clean and verification', 'pass_fail', null, null, null::numeric, null::numeric,
   'After a seasoning run, sanitation cleans the shared bagger; QA inspects visually and swabs with an allergen test (milk) before plain rice starts.', 1440,
   'Re-clean and re-test; hold plain rice packed since the changeover.', 'Monthly allergen swab trend review; annual validation of the changeover clean.'),
  ('70000000-0000-4000-8000-000000000605', '70000000-0000-4000-8000-000000000406', '70000000-0000-4000-8000-000000000505', 'allergen', 'ALG-2', 'Label check', 'pass_fail', null, null, null::numeric, null::numeric,
   'Packaging lead checks the label and allergen statement against the product spec at each run start and every roll change.', 240,
   'Stop, segregate and relabel or destroy mislabeled packages since the last good check.', 'QA reviews label checks daily.')
) as v(id, step, hazard, ctype, code, name, mtype, param, unit, cmin, cmax, mon, freq, ca, ver)
where exists (select 1 from public.forge_food_plans where id = '70000000-0000-4000-8000-000000000301' and status = 'draft')
on conflict (id) do nothing;

update public.forge_food_plans
set status = 'in_review', submitted_by = '20000000-0000-4000-8000-000000000001', submitted_at = now() - interval '45 days', updated_at = now()
where id = '70000000-0000-4000-8000-000000000301' and status = 'draft';

select public.forge_food_approve_plan('20000000-0000-4000-8000-000000000100', '70000000-0000-4000-8000-000000000301', '61000000-0000-4000-8000-000000000001', 36)
where exists (select 1 from public.forge_food_plans where id = '70000000-0000-4000-8000-000000000301' and status = 'in_review');

-- -----------------------------------------------------------------------------
-- Lots, genealogy and shipments
-- -----------------------------------------------------------------------------

insert into public.forge_food_lots (id, organization_id, location_id, lot_number, lot_type, product_id, material_name, supplier_id, supplier_lot_number, quantity, unit, produced_on, expires_on, status, status_reason, created_by, updated_by)
values
  ('70000000-0000-4000-8000-000000000701', '20000000-0000-4000-8000-000000000100', '20000000-0000-4000-8000-000000000300', 'RR-2611-014', 'ingredient', null, 'Rough rice, long grain', '70000000-0000-4000-8000-000000000201', 'DRG-44817', 52000, 'lb', current_date - 20, null, 'released', null, '20000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001'),
  ('70000000-0000-4000-8000-000000000702', '20000000-0000-4000-8000-000000000100', '20000000-0000-4000-8000-000000000300', 'RR-2611-015', 'ingredient', null, 'Rough rice, long grain', '70000000-0000-4000-8000-000000000201', 'DRG-44832', 49800, 'lb', current_date - 12, null, 'released', null, '20000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001'),
  ('70000000-0000-4000-8000-000000000703', '20000000-0000-4000-8000-000000000100', '20000000-0000-4000-8000-000000000300', 'PK-2611-003', 'packaging', null, '25 lb multiwall paper bags', '70000000-0000-4000-8000-000000000202', 'BPS-7781', 4000, 'bags', current_date - 25, null, 'released', null, '20000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001'),
  ('70000000-0000-4000-8000-000000000704', '20000000-0000-4000-8000-000000000100', '20000000-0000-4000-8000-000000000300', 'WIP-2611-07', 'wip', '70000000-0000-4000-8000-000000000101', null, null, null, 33500, 'lb', current_date - 15, null, 'released', null, '20000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001'),
  ('70000000-0000-4000-8000-000000000705', '20000000-0000-4000-8000-000000000100', '20000000-0000-4000-8000-000000000300', 'FG-2611-07A', 'finished', '70000000-0000-4000-8000-000000000101', null, null, null, 1300, 'bags', current_date - 14, current_date + 716, 'released', null, '20000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001'),
  ('70000000-0000-4000-8000-000000000706', '20000000-0000-4000-8000-000000000100', '20000000-0000-4000-8000-000000000300', 'SEAS-2611-02', 'ingredient', null, 'Cajun seasoning blend', '70000000-0000-4000-8000-000000000203', 'GCS-0921', 600, 'lb', current_date - 9, current_date + 300, 'released', null, '20000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001'),
  ('70000000-0000-4000-8000-000000000707', '20000000-0000-4000-8000-000000000100', '20000000-0000-4000-8000-000000000300', 'WIP-2612-02', 'wip', '70000000-0000-4000-8000-000000000101', null, null, null, 31000, 'lb', current_date - 2, null, 'pending', null, '20000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001'),
  ('70000000-0000-4000-8000-000000000708', '20000000-0000-4000-8000-000000000100', '20000000-0000-4000-8000-000000000300', 'FG-2612-01', 'finished', '70000000-0000-4000-8000-000000000103', null, null, null, 2400, 'cases', current_date - 1, current_date + 539, 'pending', null, '20000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001')
on conflict (id) do nothing;

insert into public.forge_food_lot_links (organization_id, input_lot_id, output_lot_id, quantity, created_by)
values
  ('20000000-0000-4000-8000-000000000100', '70000000-0000-4000-8000-000000000701', '70000000-0000-4000-8000-000000000704', 52000, '20000000-0000-4000-8000-000000000001'),
  ('20000000-0000-4000-8000-000000000100', '70000000-0000-4000-8000-000000000704', '70000000-0000-4000-8000-000000000705', 32500, '20000000-0000-4000-8000-000000000001'),
  ('20000000-0000-4000-8000-000000000100', '70000000-0000-4000-8000-000000000703', '70000000-0000-4000-8000-000000000705', 1300, '20000000-0000-4000-8000-000000000001'),
  ('20000000-0000-4000-8000-000000000100', '70000000-0000-4000-8000-000000000702', '70000000-0000-4000-8000-000000000707', 49800, '20000000-0000-4000-8000-000000000001'),
  ('20000000-0000-4000-8000-000000000100', '70000000-0000-4000-8000-000000000704', '70000000-0000-4000-8000-000000000708', 900, '20000000-0000-4000-8000-000000000001'),
  ('20000000-0000-4000-8000-000000000100', '70000000-0000-4000-8000-000000000706', '70000000-0000-4000-8000-000000000708', 150, '20000000-0000-4000-8000-000000000001')
on conflict (input_lot_id, output_lot_id) do nothing;

insert into public.forge_food_shipments (organization_id, lot_id, customer_name, shipped_on, quantity, unit, reference, destination, created_by)
select '20000000-0000-4000-8000-000000000100', '70000000-0000-4000-8000-000000000705', v.customer, current_date - v.ago, v.qty, 'bags', v.ref, v.dest, '20000000-0000-4000-8000-000000000001'
from (values
  ('Gulf Coast Grocers DC', 10, 640, 'BOL-118402', 'Lafayette, LA'),
  ('Acadiana Food Bank', 8, 200, 'BOL-118419', 'Lafayette, LA'),
  ('Bayou Restaurant Supply', 6, 380, 'BOL-118455', 'Baton Rouge, LA')
) as v(customer, ago, qty, ref, dest)
where not exists (select 1 from public.forge_food_shipments where lot_id = '70000000-0000-4000-8000-000000000705');

-- -----------------------------------------------------------------------------
-- Monitoring: two weeks of in-limit readings by the demo user, reviewed by the admin; one wet reading today
-- -----------------------------------------------------------------------------

insert into public.forge_food_monitoring_logs (organization_id, plan_id, control_id, location_id, recorded_at, recorded_by, numeric_value, passed)
select '20000000-0000-4000-8000-000000000100', '70000000-0000-4000-8000-000000000301', c.id, '20000000-0000-4000-8000-000000000300',
  date_trunc('hour', now()) - make_interval(hours => h.n * c.step_hours),
  '20000000-0000-4000-8000-000000000002',
  case when c.measure_type = 'numeric' then round((12.6 + ((h.n * 37) % 11) / 10.0)::numeric, 1) end,
  case when c.measure_type = 'pass_fail' then true end
from (values
  ('70000000-0000-4000-8000-000000000602'::uuid, 'numeric', 2),
  ('70000000-0000-4000-8000-000000000603'::uuid, 'pass_fail', 1),
  ('70000000-0000-4000-8000-000000000605'::uuid, 'pass_fail', 4),
  ('70000000-0000-4000-8000-000000000601'::uuid, 'pass_fail', 24),
  ('70000000-0000-4000-8000-000000000604'::uuid, 'pass_fail', 24)
) as c(id, measure_type, step_hours)
cross join generate_series(1, 14) as h(n)
where not exists (select 1 from public.forge_food_monitoring_logs where plan_id = '70000000-0000-4000-8000-000000000301');

-- Records older than a day have been reviewed by the admin (not the person who recorded them).
update public.forge_food_monitoring_logs
set reviewed_by = '20000000-0000-4000-8000-000000000001', reviewed_at = recorded_at + interval '20 hours'
where plan_id = '70000000-0000-4000-8000-000000000301' and reviewed_at is null and recorded_at < now() - interval '1 day' and within_limits;

-- 14.6% on the WIP lot: the database opens FSD-000001 and holds WIP-2612-02.
insert into public.forge_food_monitoring_logs (organization_id, plan_id, control_id, location_id, lot_id, recorded_at, recorded_by, numeric_value, notes)
select '20000000-0000-4000-8000-000000000100', '70000000-0000-4000-8000-000000000301', '70000000-0000-4000-8000-000000000602', '20000000-0000-4000-8000-000000000300',
  '70000000-0000-4000-8000-000000000707', now() - interval '3 hours', '20000000-0000-4000-8000-000000000002', 14.6, 'Dryer 2 burner tripped overnight.'
where not exists (select 1 from public.forge_food_monitoring_logs where lot_id = '70000000-0000-4000-8000-000000000707');

update public.forge_food_deviations
set immediate_action = 'Diverted dryer 2 discharge to the wet bin; WIP-2612-02 held.', updated_at = now()
where plan_id = '70000000-0000-4000-8000-000000000301' and status = 'open' and immediate_action is null;

-- -----------------------------------------------------------------------------
-- Prerequisite programs
-- -----------------------------------------------------------------------------

insert into public.forge_food_programs (id, organization_id, location_id, program_type, name, description, owner_user_id, created_by, updated_by)
values
  ('70000000-0000-4000-8000-000000000801', '20000000-0000-4000-8000-000000000100', '20000000-0000-4000-8000-000000000300', 'sanitation', 'Master sanitation schedule',
   'Every cleaning task in the mill and packing room with its frequency, SSOP and lockout.', '20000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001'),
  ('70000000-0000-4000-8000-000000000802', '20000000-0000-4000-8000-000000000100', '20000000-0000-4000-8000-000000000300', 'environmental_monitoring', 'Packing room environmental monitoring',
   'Listeria spp. and ATP swabbing of the packing room by zone.', '20000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001'),
  ('70000000-0000-4000-8000-000000000803', '20000000-0000-4000-8000-000000000100', '20000000-0000-4000-8000-000000000300', 'pest_control', 'Pest control',
   'Contracted monthly service; stored-product insect traps and rodent stations.', '20000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001')
on conflict (id) do nothing;

insert into public.forge_food_program_tasks (id, organization_id, program_id, name, area, procedure, frequency_days, next_due_on, asset_id, loto_procedure_id, requires_verification, created_by)
values
  ('70000000-0000-4000-8000-000000000901', '20000000-0000-4000-8000-000000000100', '70000000-0000-4000-8000-000000000801', 'Clean and sanitize bagger hopper and discharge chute', 'Packing room',
   'Lock out the bagger. Dry clean with brushes and HEPA vacuum; wipe food-contact surfaces with quat sanitizer at 200 ppm; air dry; pre-op inspection.', 7, current_date + 2,
   null, (select id from public.forge_loto_procedures where organization_id = '20000000-0000-4000-8000-000000000100' order by procedure_number limit 1), true, '20000000-0000-4000-8000-000000000001'),
  ('70000000-0000-4000-8000-000000000902', '20000000-0000-4000-8000-000000000100', '70000000-0000-4000-8000-000000000801', 'Vacuum and inspect elevator boots for grain buildup', 'Receiving',
   'Lock out the leg; open boot doors; remove buildup; inspect for insect activity.', 14, current_date - 1,
   null, null, false, '20000000-0000-4000-8000-000000000001'),
  ('70000000-0000-4000-8000-000000000903', '20000000-0000-4000-8000-000000000100', '70000000-0000-4000-8000-000000000803', 'Monthly pest control service and trap review', 'Whole site',
   'Contractor services stations; QA reviews the report and trap counts.', 30, current_date + 11,
   null, null, false, '20000000-0000-4000-8000-000000000001')
on conflict (id) do nothing;

insert into public.forge_food_task_completions (organization_id, task_id, completed_on, completed_by, passed, pre_op_check, notes, verified_by, verified_at)
select '20000000-0000-4000-8000-000000000100', '70000000-0000-4000-8000-000000000901', current_date - 5, '20000000-0000-4000-8000-000000000002', true, true, 'Pre-op passed; no residue.', '20000000-0000-4000-8000-000000000001', now() - interval '5 days'
where not exists (select 1 from public.forge_food_task_completions where task_id = '70000000-0000-4000-8000-000000000901');

insert into public.forge_food_emp_sites (id, organization_id, program_id, site_code, zone, description, tests, frequency_days, next_due_on, atp_limit, created_by)
values
  ('70000000-0000-4000-8000-000000001001', '20000000-0000-4000-8000-000000000100', '70000000-0000-4000-8000-000000000802', 'Z1-01', 1, 'Bagger discharge chute', array['listeria_spp', 'atp'], 7, current_date + 3, 150, '20000000-0000-4000-8000-000000000001'),
  ('70000000-0000-4000-8000-000000001002', '20000000-0000-4000-8000-000000000100', '70000000-0000-4000-8000-000000000802', 'Z2-03', 2, 'Bagger frame and controls', array['listeria_spp'], 7, current_date + 3, null, '20000000-0000-4000-8000-000000000001'),
  ('70000000-0000-4000-8000-000000001003', '20000000-0000-4000-8000-000000000100', '70000000-0000-4000-8000-000000000802', 'Z3-07', 3, 'Floor drain by palletizer', array['listeria_spp'], 14, current_date + 9, null, '20000000-0000-4000-8000-000000000001')
on conflict (id) do nothing;

insert into public.forge_food_emp_samples (organization_id, site_id, test, sampled_at, sampled_by, lab_reference, result, value, resulted_at, resulted_by)
select '20000000-0000-4000-8000-000000000100', v.site::uuid, v.test, now() - v.ago::interval, '20000000-0000-4000-8000-000000000002', v.lab, v.result, v.val, case when v.result <> 'pending' then now() - v.ago::interval + interval '2 days' end,
  case when v.result <> 'pending' then '20000000-0000-4000-8000-000000000001'::uuid end
from (values
  ('70000000-0000-4000-8000-000000001001', 'atp', '4 days', null, 'negative', 62.0),
  ('70000000-0000-4000-8000-000000001001', 'listeria_spp', '4 days', 'ACL-55821', 'negative', null),
  ('70000000-0000-4000-8000-000000001002', 'listeria_spp', '4 days', 'ACL-55822', 'negative', null),
  ('70000000-0000-4000-8000-000000001003', 'listeria_spp', '5 days', 'ACL-55823', 'pending', null)
) as v(site, test, ago, lab, result, val)
where not exists (select 1 from public.forge_food_emp_samples where site_id = '70000000-0000-4000-8000-000000001001');

-- -----------------------------------------------------------------------------
-- Change control: a limit change waiting for approval
-- -----------------------------------------------------------------------------

insert into public.forge_food_changes (id, organization_id, change_number, location_id, plan_id, title, change_type, description, reason, risk_assessment, impact, requires_plan_revision, target_date, status, requested_by, submitted_at)
select '70000000-0000-4000-8000-000000001101', '20000000-0000-4000-8000-000000000100', public.next_forge_food_number('20000000-0000-4000-8000-000000000100', 'change'), '20000000-0000-4000-8000-000000000300',
  '70000000-0000-4000-8000-000000000301', 'Lower dryer exit moisture limit to 13.5% for summer storage', 'critical_limit',
  'Change PC-MOIST-1 critical maximum from 14.0% to 13.5% from June through September.',
  'Two bins showed mold odor last August at 13.8–14.0%. Warmer storage needs a lower moisture margin.',
  'Lower limit reduces mold growth and mycotoxin risk; no new hazards; more drying time (energy) and possible fissuring; validate with 4 weeks of storage checks.',
  'high', true, current_date + 30, 'submitted', '20000000-0000-4000-8000-000000000001', now() - interval '1 day'
where not exists (select 1 from public.forge_food_changes where id = '70000000-0000-4000-8000-000000001101');

-- -----------------------------------------------------------------------------
-- A completed mock recall from the first rough rice lot
-- -----------------------------------------------------------------------------

insert into public.forge_food_trace_exercises (id, organization_id, trace_number, kind, start_lot_id, direction, started_at, started_by, completed_at, completed_by, lot_ids, summary, target_minutes, within_target, notes)
select '70000000-0000-4000-8000-000000001201', '20000000-0000-4000-8000-000000000100', public.next_forge_food_number('20000000-0000-4000-8000-000000000100', 'trace'), 'mock',
  '70000000-0000-4000-8000-000000000701', 'forward', now() - interval '4 days 2 hours', '20000000-0000-4000-8000-000000000001', now() - interval '4 days 1 hour 22 minutes', '20000000-0000-4000-8000-000000000001',
  array['70000000-0000-4000-8000-000000000701', '70000000-0000-4000-8000-000000000704', '70000000-0000-4000-8000-000000000705', '70000000-0000-4000-8000-000000000708']::uuid[],
  jsonb_build_object(
    'lotCount', 4, 'lotsInPlant', 4, 'shipmentCount', 3, 'minutes', 38, 'withinTarget', true, 'hidden_lots', 0,
    'customers', jsonb_build_array(
      jsonb_build_object('customer', 'Acadiana Food Bank', 'shipments', 1, 'quantities', jsonb_build_object('bags', 200)),
      jsonb_build_object('customer', 'Bayou Restaurant Supply', 'shipments', 1, 'quantities', jsonb_build_object('bags', 380)),
      jsonb_build_object('customer', 'Gulf Coast Grocers DC', 'shipments', 1, 'quantities', jsonb_build_object('bags', 640))
    ),
    'lots', jsonb_build_array(
      jsonb_build_object('id', '70000000-0000-4000-8000-000000000701', 'lot_number', 'RR-2611-014', 'lot_type', 'ingredient', 'status', 'released', 'depth', 0),
      jsonb_build_object('id', '70000000-0000-4000-8000-000000000704', 'lot_number', 'WIP-2611-07', 'lot_type', 'wip', 'status', 'released', 'depth', 1),
      jsonb_build_object('id', '70000000-0000-4000-8000-000000000705', 'lot_number', 'FG-2611-07A', 'lot_type', 'finished', 'status', 'released', 'depth', 2),
      jsonb_build_object('id', '70000000-0000-4000-8000-000000000708', 'lot_number', 'FG-2612-01', 'lot_type', 'finished', 'status', 'pending', 'depth', 2)
    )
  ),
  120, true, 'Annual mock recall. All three customers identified from the BOLs in 38 minutes.'
where not exists (select 1 from public.forge_food_trace_exercises where id = '70000000-0000-4000-8000-000000001201');

insert into public.forge_food_activity (organization_id, resource_type, resource_id, activity_type, message, actor_user_id, created_at)
select v.org::uuid, v.rtype, v.rid::uuid, v.atype, v.msg, v.actor::uuid, v.at
from (values
  ('20000000-0000-4000-8000-000000000100', 'plan', '70000000-0000-4000-8000-000000000301', 'approved', 'Version 1 approved. Monitoring now runs against this version.', '61000000-0000-4000-8000-000000000001', now() - interval '44 days'),
  ('20000000-0000-4000-8000-000000000100', 'change', '70000000-0000-4000-8000-000000001101', 'submitted', 'draft → submitted.', '20000000-0000-4000-8000-000000000001', now() - interval '1 day'),
  ('20000000-0000-4000-8000-000000000100', 'trace', '70000000-0000-4000-8000-000000001201', 'completed', 'Completed in 38 minutes (within the 120-minute target): 4 lots, 3 customers.', '20000000-0000-4000-8000-000000000001', now() - interval '4 days 1 hour 22 minutes')
) as v(org, rtype, rid, atype, msg, actor, at)
where not exists (select 1 from public.forge_food_activity where resource_id = '70000000-0000-4000-8000-000000001201');
