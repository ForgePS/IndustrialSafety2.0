/**
 * Slice 49 (Human Resources): database contract checks. No direct access for anon or signed-in users; company links;
 * time off (hours, holidays, overlap, balance, next year, deciding your own, cancel); earned time added once and adding
 * up; protected attendance; kept records; pay for yourself; reviews; cases about yourself and anonymous reports; hiring;
 * onboarding with training; separation; payroll fill, lock and void; permissions and grants.
 *
 * Everything runs in one transaction that is rolled back, so the database is left as it was.
 * Run: node apps/web/tests/s49-hr-db.cjs   (local Supabase container, or SUPABASE_DB_URL)
 */
const path = require('path')

const { psql } = require(path.join(__dirname, '../../../scripts/portability/db.cjs'))

const sql = String.raw`
begin;
create function pg_temp.fails(p_sql text, p_like text, p_label text) returns void language plpgsql as $f$
begin
  begin
    execute p_sql;
  exception when others then
    if sqlerrm not ilike p_like then raise exception '% failed with the wrong message: %', p_label, sqlerrm; end if;
    raise notice 'ok - %', p_label;
    return;
  end;
  raise exception '% should have failed', p_label;
end $f$;
create function pg_temp.is(p_got anyelement, p_want anyelement, p_label text) returns void language plpgsql as $f$
begin
  if p_got is distinct from p_want then raise exception '%: got %, want %', p_label, p_got, p_want; end if;
  raise notice 'ok - %', p_label;
end $f$;

do $t$
declare
  org uuid; other uuid; boss_user uuid := gen_random_uuid(); emp_user uuid := gen_random_uuid();
  boss uuid; emp uuid; pat uuid; stranger uuid; loc uuid; course uuid;
  vac uuid; sick uuid; jury uuid; req uuid; j uuid; v uuid; run uuid; cid uuid; job uuid; app uuid; hired uuid; att uuid;
  d date; y integer; n numeric; t text;
begin
  insert into auth.users (id, email) values (boss_user, boss_user || '@example.com'), (emp_user, emp_user || '@example.com');
  insert into organizations (created_by, name, slug, timezone) values (boss_user, 'HR Test A', 'hr-test-a-' || substr(gen_random_uuid()::text, 1, 8), 'America/Chicago') returning id into org;
  insert into organizations (created_by, name, slug, timezone) values (boss_user, 'HR Test B', 'hr-test-b-' || substr(gen_random_uuid()::text, 1, 8), 'America/Chicago') returning id into other;
  insert into locations (organization_id, name, code) values (org, 'Plant', 'HRT') returning id into loc;
  insert into forge_personnel (organization_id, first_name, last_name, employment_type, hire_date, auth_user_id, location_id) values (org, 'Bo', 'Boss', 'full_time', date '2015-03-01', boss_user, loc) returning id into boss;
  insert into forge_personnel (organization_id, first_name, last_name, employment_type, hire_date, auth_user_id, supervisor_personnel_id, location_id) values (org, 'Em', 'Ploy', 'full_time', date '2020-06-15', emp_user, boss, loc) returning id into emp;
  insert into forge_personnel (organization_id, first_name, last_name, employment_type, hire_date, supervisor_personnel_id, location_id) values (org, 'Pat', 'Part', 'part_time', date '2021-06-15', boss, loc) returning id into pat;
  insert into forge_personnel (organization_id, first_name, last_name) values (other, 'Out', 'Sider') returning id into stranger;
  perform forge_hr_ensure_defaults(org); perform forge_hr_ensure_defaults(org);
  perform pg_temp.is((select count(*)::integer from forge_hr_checklists where organization_id = org), 2, 'starting setup is made once');
  select id into vac from forge_hr_leave_types where organization_id = org and name = 'Vacation';
  select id into sick from forge_hr_leave_types where organization_id = org and name = 'Sick';
  select id into jury from forge_hr_leave_types where organization_id = org and name = 'Jury duty';
  y := extract(year from forge_hr_today(org));

  -- company links
  perform pg_temp.fails(format('insert into forge_hr_goals (organization_id, personnel_id, title) values (%L, %L, ''x'')', org, stranger), '%isn''t in this company%', 'a goal for another company''s employee is refused');
  perform pg_temp.fails(format('insert into forge_hr_leave_ledger (organization_id, personnel_id, leave_type_id, entry_on, hours, kind, note) values (%L, %L, %L, current_date, 8, ''adjustment'', ''x'')', other, stranger, vac), '%isn''t in this company%', 'another company''s kind of time off is refused');

  -- earned time
  update forge_hr_leave_types set accrual_start_on = make_date(y, 1, 1) where organization_id = org and accrual <> 'none';
  perform forge_hr_run_accruals(org);
  perform pg_temp.is(forge_hr_run_accruals(org), 0, 'running earned time again adds nothing');
  perform pg_temp.is((select sum(hours) from forge_hr_leave_ledger where personnel_id = emp and leave_type_id = vac), 80::numeric, 'vacation follows years of service');
  perform pg_temp.is((select count(*)::integer from forge_hr_leave_ledger where personnel_id = pat and leave_type_id = vac), 0, 'part-time doesn''t earn full-time vacation');
  perform pg_temp.is((select sum(hours) from forge_hr_leave_ledger where personnel_id = emp and leave_type_id = sick), round(40 * extract(month from forge_hr_today(org)) / 12, 2), 'monthly time adds up to the year');

  -- asking (dates next year, from a Monday, so the test holds on any day)
  d := make_date(y + 1, 3, 1); d := d + ((8 - extract(isodow from d)::integer) % 7);
  insert into forge_hr_holidays (organization_id, name, holiday_on) values (org, 'Test day', d + 2);
  perform pg_temp.is(forge_hr_available_on(emp, vac, d), 40::numeric + 80, 'next year counts carryover plus next year''s time');
  req := forge_hr_request_leave(org, emp_user, emp, vac, d, d + 6, null, null, false, false);
  perform pg_temp.is((select total_hours from forge_hr_leave_requests where id = req), 32::numeric, 'weekends and holidays aren''t charged');
  perform pg_temp.fails(format('select forge_hr_request_leave(%L, %L, %L, %L, %L, %L, null, null, false, false)', org, emp_user, emp, vac, d + 1, d + 1), '%already time off%', 'overlapping days are refused');
  perform pg_temp.fails(format('select forge_hr_request_leave(%L, %L, %L, %L, %L, %L, null, null, false, false)', org, emp_user, emp, vac, d + 7, d + 32), '%are available%', 'more than the balance is refused');
  perform pg_temp.fails(format('select forge_hr_request_leave(%L, %L, %L, %L, %L, %L, null, null, false, false)', org, emp_user, emp, vac, d + 12, d + 12), '%already days off%', 'a day off can''t be asked for');
  perform pg_temp.fails(format('select forge_hr_request_leave(%L, %L, %L, %L, %L, %L, 9, null, false, false)', org, emp_user, emp, vac, d + 7, d + 7), '%no more than 8%', 'part of a day can''t be more than the day');
  perform pg_temp.fails(format('select forge_hr_request_leave(%L, %L, %L, %L, %L, %L, null, null, false, false)', org, emp_user, emp, vac, forge_hr_today(org) - 7, forge_hr_today(org) - 7), '%passed%', 'employees can''t ask for a past day');
  perform pg_temp.fails(format('select forge_hr_decide_leave(%L, %L, %L, true, null)', org, emp_user, req), '%your own%', 'nobody approves their own time off');
  perform pg_temp.fails(format('select forge_hr_decide_leave(%L, null, %L, true, null)', org, req), '%your own%', 'a decision needs a person');
  perform pg_temp.fails(format('select forge_hr_decide_leave(%L, %L, %L, false, '' '')', org, boss_user, req), '%why%', 'a denial needs a reason');
  perform forge_hr_decide_leave(org, boss_user, req, true, null);
  perform pg_temp.fails(format('select forge_hr_decide_leave(%L, %L, %L, false, ''x'')', org, boss_user, req), '%already been decided%', 'a request is decided once');
  perform pg_temp.is(forge_hr_available_on(emp, vac, d), 88::numeric, 'approved time comes out of next year');
  perform forge_hr_cancel_leave(org, emp_user, req, false);
  perform pg_temp.is(forge_hr_available_on(emp, vac, d), 120::numeric, 'canceling gives it back');
  perform pg_temp.fails(format('update forge_hr_leave_ledger set hours = 999 where personnel_id = %L', emp), '%kept as recorded%', 'the time off ledger can''t be edited');
  perform pg_temp.fails(format('delete from forge_hr_leave_ledger where personnel_id = %L', emp), '%can''t be deleted%', 'or deleted');

  -- attendance
  insert into forge_hr_attendance (organization_id, personnel_id, event_on, kind) values (org, emp, forge_hr_today(org) - 3, 'no_show') returning id into att;
  perform pg_temp.is((select points from forge_hr_attendance where id = att), 3::numeric, 'points come from the company''s settings');
  insert into forge_hr_absences (organization_id, personnel_id, reason, start_on, is_protected) values (org, pat, 'fmla', forge_hr_today(org) - 10, true) returning id into v;
  insert into forge_hr_attendance (organization_id, personnel_id, event_on, kind) values (org, pat, forge_hr_today(org) - 3, 'absent') returning id into cid;
  perform pg_temp.is((select points from forge_hr_attendance where id = cid), 0::numeric, 'protected leave never earns points');
  perform pg_temp.fails(format('insert into forge_hr_attendance (organization_id, personnel_id, event_on, kind) values (%L, %L, %L, ''late'')', org, emp, forge_hr_today(org) + 1), '%future%', 'no future attendance');
  perform pg_temp.fails(format('update forge_hr_attendance set points = 0 where id = %L', att), '%kept as recorded%', 'points can''t be edited');
  perform pg_temp.fails(format('update forge_hr_attendance set removed_at = now(), removed_reason = ''x'', removed_by = %L where id = %L', emp_user, att), '%your own%', 'nobody removes their own entry');
  update forge_hr_attendance set removed_at = now(), removed_reason = 'Entered twice', removed_by = boss_user where id = att;

  -- pay
  perform pg_temp.fails(format('insert into forge_hr_pay (organization_id, personnel_id, effective_on, pay_type, rate, reason, created_by) values (%L, %L, current_date, ''hourly'', 90, ''merit'', %L)', org, emp, emp_user), '%your own pay%', 'nobody changes their own pay');
  insert into forge_hr_pay (organization_id, personnel_id, effective_on, pay_type, rate, reason, created_by) values (org, emp, date '2020-06-15', 'hourly', 20, 'hire', boss_user) returning id into v;
  perform pg_temp.fails(format('update forge_hr_pay set rate = 21 where id = %L', v), '%can''t be changed%', 'pay history can''t be edited');
  perform pg_temp.fails(format('update forge_hr_pay set voided_at = now(), void_reason = ''x'', rate = 1 where id = %L', v), '%can''t be changed%', 'voiding changes nothing else');
  perform pg_temp.fails(format('delete from forge_hr_pay where id = %L', v), '%can''t be deleted%', 'or deleted');

  -- reviews
  perform pg_temp.fails(format('insert into forge_hr_reviews (organization_id, personnel_id, reviewer_id, name, period_start, period_end, due_on, questions) values (%L, %L, %L, ''x'', current_date, current_date, current_date, ''[]'')', org, emp, emp), '%check constraint%', 'nobody reviews themselves');
  insert into forge_hr_reviews (organization_id, personnel_id, reviewer_id, name, period_start, period_end, due_on, questions) values (org, emp, boss, 'R', current_date, current_date, current_date, '[{"key":"a","prompt":"A","kind":"rating"}]') returning id into v;
  perform pg_temp.fails(format('update forge_hr_reviews set status = ''complete'', signed_at = now(), signed_name = ''Em'' where id = %L', v), '%moves from%', 'a review can''t skip to signed');
  update forge_hr_reviews set status = 'manager' where id = v;
  perform pg_temp.fails(format('update forge_hr_reviews set self_answers = ''{"a":{"rating":5}}'' where id = %L', v), '%self-review has been submitted%', 'a sent self-review is fixed');
  update forge_hr_reviews set status = 'shared', manager_answers = '{"a":{"rating":4}}', overall = 4 where id = v;
  perform pg_temp.fails(format('update forge_hr_reviews set manager_answers = ''{"a":{"rating":1}}'', overall = 1 where id = %L', v), '%shared with the employee%', 'a shared review is fixed');
  update forge_hr_reviews set status = 'complete', signed_at = now(), signed_name = 'Em Ploy' where id = v;
  perform pg_temp.fails(format('update forge_hr_reviews set summary = ''x'' where id = %L', v), '%finished%', 'a signed review is fixed');

  -- cases
  perform pg_temp.fails(format('insert into forge_hr_cases (organization_id, case_number, kind, title, detail, source, reported_by_id) values (%L, ''X-1'', ''complaint'', ''t'', ''d'', ''anonymous'', %L)', org, emp), '%check constraint%', 'an anonymous report can''t hold a name');
  insert into forge_hr_cases (organization_id, case_number, kind, title, detail, assigned_to) values (org, forge_hr_next_number(org, 'ER'), 'complaint', 't', 'd', boss_user) returning id into cid;
  insert into forge_hr_case_people (organization_id, case_id, personnel_id, role) values (org, cid, boss, 'about');
  perform pg_temp.is((select assigned_to from forge_hr_cases where id = cid), null::uuid, 'naming the person working a case takes it off them');
  perform pg_temp.fails(format('update forge_hr_cases set assigned_to = %L where id = %L', boss_user, cid), '%about that person%', 'a case can''t go to the person it is about');
  perform pg_temp.fails(format('insert into forge_hr_case_notes (organization_id, case_id, body, created_by) values (%L, %L, ''x'', %L)', org, cid, boss_user), '%about you%', 'nor can they write on it');
  perform pg_temp.fails(format('update forge_hr_cases set detail = ''new'' where id = %L', cid), '%kept as written%', 'the original report can''t be edited');
  perform pg_temp.fails(format('update forge_hr_cases set status = ''closed'', closed_at = now() where id = %L', cid), '%check constraint%', 'closing needs an outcome');

  -- hiring and onboarding
  insert into forge_training_courses (organization_id, title) values (org, 'HR test course') returning id into course;
  select id into v from forge_hr_checklists where organization_id = org and kind = 'onboarding' and is_default;
  insert into forge_hr_checklist_items (organization_id, checklist_id, title, step_kind, owner, course_id) values (org, v, 'Course', 'training', 'employee', course);
  insert into forge_hr_jobs (organization_id, job_number, title, location_id, hiring_manager_id) values (org, forge_hr_next_number(org, 'JOB'), 'Operator', loc, boss) returning id into job;
  insert into forge_hr_applicants (organization_id, job_id, first_name, last_name) values (org, job, 'New', 'Hire') returning id into app;
  perform pg_temp.fails(format('select forge_hr_hire(%L, %L, %L, null, null)', org, boss_user, app), '%accepted offer%', 'hiring needs an accepted offer');
  update forge_hr_applicants set stage = 'offer', offer_pay_type = 'hourly', offer_rate = 19.5, offer_start_on = forge_hr_today(org), offer_status = 'accepted' where id = app;
  hired := forge_hr_hire(org, boss_user, app, 'HRT-1', v);
  perform pg_temp.is((select supervisor_personnel_id from forge_personnel where id = hired), boss, 'the new employee reports to the hiring manager');
  perform pg_temp.is((select rate from forge_hr_pay where personnel_id = hired), 19.5::numeric, 'and starts at the offered pay');
  perform pg_temp.is((select status from forge_hr_jobs where id = job), 'filled', 'the job is filled');
  perform pg_temp.is((select count(*)::integer from forge_training_assignments where personnel_id = hired and course_id = course), 1, 'onboarding assigns the course in Training');
  select id into j from forge_hr_journeys where personnel_id = hired;
  insert into forge_training_completions (organization_id, course_id, personnel_id, completed_at, result, approval_status) values (org, course, hired, now(), 'failed', 'approved');
  perform forge_hr_sync_steps(org);
  perform pg_temp.is((select status from forge_hr_journey_steps where journey_id = j and step_kind = 'training'), 'open', 'a failed course doesn''t finish the step');
  insert into forge_training_completions (organization_id, course_id, personnel_id, completed_at, result, approval_status) values (org, course, hired, now(), 'passed', 'approved');
  perform forge_hr_sync_steps(org);
  perform pg_temp.is((select status from forge_hr_journey_steps where journey_id = j and step_kind = 'training'), 'done', 'passing it does');
  select id into v from forge_hr_journey_steps where journey_id = j and profile_field = 'w4_on';
  perform forge_hr_finish_step(org, boss_user, v, 'done', forge_hr_today(org), null);
  perform pg_temp.is((select w4_on from forge_hr_profiles where personnel_id = hired), forge_hr_today(org), 'a form step dates the HR profile');
  perform forge_hr_finish_step(org, boss_user, v, 'open', null, null);
  perform pg_temp.is((select w4_on from forge_hr_profiles where personnel_id = hired), null::date, 'reopening it clears the date');
  perform pg_temp.fails(format('select forge_hr_finish_step(%L, %L, %L, ''skipped'', null, null)', org, boss_user, v), '%why%', 'skipping needs a reason');

  -- leaving
  select id into v from forge_hr_checklists where organization_id = org and kind = 'offboarding' and is_default;
  j := forge_hr_start_journey(org, boss_user, pat, v, forge_hr_today(org), 'voluntary', null, true);
  perform pg_temp.fails(format('select forge_hr_finish_separation(%L, %L, %L)', org, boss_user, j), '%every step%', 'employment ends after every step');
  for v in select id from forge_hr_journey_steps where journey_id = j loop perform forge_hr_finish_step(org, boss_user, v, 'done', null, null); end loop;
  perform forge_hr_finish_separation(org, boss_user, j);
  perform pg_temp.is((select employment_status || ' ' || termination_date from forge_personnel where id = pat), 'terminated ' || forge_hr_today(org), 'and shows on the personnel file');

  -- payroll: two weeks next year, one holiday, one approved day off
  d := d + 28;
  insert into forge_hr_holidays (organization_id, name, holiday_on) values (org, 'Pay test day', d);
  req := forge_hr_request_leave(org, emp_user, emp, vac, d + 1, d + 1, null, null, false, false);
  perform forge_hr_decide_leave(org, boss_user, req, true, null);
  run := forge_hr_payroll_start(org, boss_user, d, d + 13, d + 18);
  perform pg_temp.is((select regular_hours || '/' || holiday_hours || '/' || (leave -> 0 ->> 'code') || '/' || (leave -> 0 ->> 'hours') from forge_hr_payroll_lines where run_id = run and personnel_id = emp), '64.00/8.00/VAC/8.00', 'hours leave out time off and holidays');
  perform pg_temp.is((select flags from forge_hr_payroll_lines where run_id = run and personnel_id = boss), array['no_pay'], 'missing pay is flagged');
  perform pg_temp.is((select count(*)::integer from forge_hr_payroll_lines where run_id = run and personnel_id = pat), 0, 'people who left before are not on it');
  perform pg_temp.fails(format('select forge_hr_payroll_start(%L, %L, %L, %L, %L)', org, boss_user, d + 5, d + 18, d + 20), '%already covers%', 'periods can''t overlap');
  perform pg_temp.fails(format('select forge_hr_payroll_lock(%L, %L, %L)', org, boss_user, run), '%no pay on file%', 'a run with missing pay can''t lock');
  insert into forge_hr_pay (organization_id, personnel_id, effective_on, pay_type, rate, reason, created_by) values (org, boss, date '2020-01-01', 'salary', 90000, 'hire', emp_user);
  perform forge_hr_payroll_fill(org, run); perform forge_hr_payroll_lock(org, boss_user, run);
  perform pg_temp.fails(format('update forge_hr_payroll_lines set overtime_hours = 5 where run_id = %L', run), '%locked%', 'a locked run can''t be edited');
  perform pg_temp.fails(format('update forge_hr_payroll_runs set status = ''draft'' where id = %L', run), '%locked%', 'or reopened');
  perform pg_temp.fails(format('select forge_hr_cancel_leave(%L, %L, %L, true)', org, boss_user, req), '%locked payroll%', 'time off in a locked run can''t be canceled');
  update forge_hr_payroll_runs set status = 'voided', void_reason = 'Test' where id = run;
  perform pg_temp.is(forge_hr_payroll_start(org, boss_user, d, d + 13, d + 18) is not null, true, 'a voided period can start again');

  -- access
  select string_agg(table_name || ' ' || grantee, ', ') into t from information_schema.role_table_grants where table_name like 'forge\_hr\_%' and grantee in ('anon', 'authenticated');
  perform pg_temp.is(t, null::text, 'no direct access to HR tables');
  select string_agg(relname, ', ') into t from pg_class where relname like 'forge\_hr\_%' and relkind = 'r' and not relrowsecurity;
  perform pg_temp.is(t, null::text, 'row security is on for every HR table');
  select string_agg(p.oid::regprocedure::text, ', ') into t from pg_proc p where p.proname like 'forge\_hr\_%' and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'));
  perform pg_temp.is(t, null::text, 'no HR function can be called from a browser');
  select string_agg(permission_key, ', ') into t from forge_permission_registry where permission_key like 'hr.%' and not is_sensitive;
  perform pg_temp.is(t, null::text, 'every HR permission is sensitive, so Forge Support never gets one');

  -- roles for a new company
  insert into forge_tenant_roles (organization_id, role_key, name, is_system_role) values (org, 'company-owner', 'Owner', true), (org, 'company-administrator', 'Admin', true);
  select string_agg(p.permission_key, ',' order by p.permission_key) into t from forge_tenant_roles r join forge_tenant_role_permissions rp on rp.role_id = r.id join forge_permission_registry p on p.id = rp.permission_id where r.organization_id = org and r.role_key = 'company-owner' and p.permission_key like 'hr.%';
  perform pg_temp.is(t, 'hr.cases,hr.pay.manage,hr.pay.view', 'a new company''s owner gets cases and pay');
  perform pg_temp.is((select count(*)::integer from forge_tenant_roles r join forge_tenant_role_permissions rp on rp.role_id = r.id join forge_permission_registry p on p.id = rp.permission_id where r.organization_id = org and r.role_key = 'hr-manager' and p.permission_key like 'hr.%'), 10, 'and an HR Manager role with everything');
  select string_agg(p.permission_key, ',') into t from forge_role_templates rt join forge_role_template_permissions rp on rp.template_id = rt.id and rp.allowed join forge_permission_registry p on p.id = rp.permission_id where rt.template_key = 'company-admin' and (p.permission_key like 'hr.pay%' or p.permission_key = 'hr.cases');
  perform pg_temp.is(t, null::text, 'administrators don''t get cases or pay');

  -- removing a company takes its HR records with it
  delete from organizations where id = org;
  perform pg_temp.is((select count(*)::integer from forge_hr_leave_ledger where organization_id = org), 0, 'removing the company removes its HR records');
end $t$;
rollback;
`

try {
  psql(['-q', '-v', 'ON_ERROR_STOP=1', '-f', '-'], { input: sql })
  console.log(`HR database checks passed (${(sql.match(/perform pg_temp\.(is|fails)\(/g) || []).length}).`)
} catch (error) {
  console.error(
    String(error.stderr || error.message)
      .split('\n')
      .filter(line => /ERROR|DETAIL|CONTEXT/.test(line))
      .slice(0, 6)
      .join('\n') || error.message
  )
  process.exit(1)
}
