-- Slice 49 demo data: Human Resources at Cypress Bend Rice Mill. Dates move with the day the seed runs. Runs once per
-- database: when HR is already set up for the company, it leaves everything as it is.
do $$
declare
  v_org constant uuid := '20000000-0000-4000-8000-000000000100';
  v_admin constant uuid := '20000000-0000-4000-8000-000000000001';
  v_denise constant uuid := '61000000-0000-4000-8000-000000000001';
  v_user constant uuid := '20000000-0000-4000-8000-000000000600';
  v_p constant text := '60000000-0000-4000-8000-0000000030';
  v_today date := current_date;
  v_year integer := extract(year from current_date);
  v_vac uuid; v_sick uuid; v_fmla uuid; v_list uuid; v_job uuid; v_app uuid; v_case uuid; v_tpl uuid; v_plan uuid; v_id uuid;
  v_course uuid; v_monday date := current_date + ((8 - extract(isodow from current_date))::integer % 7);
  r record;
begin
  if exists (select 1 from public.forge_hr_settings where organization_id = v_org) or not exists (select 1 from public.forge_personnel where id = v_user) then
    return;
  end if;
  if v_monday = v_today then v_monday := v_today + 7; end if;
  perform public.forge_hr_ensure_defaults(v_org);

  -- Balances have been earned since January 1.
  update public.forge_hr_leave_types set accrual_start_on = make_date(v_year, 1, 1) where organization_id = v_org and accrual <> 'none';
  select id into v_vac from public.forge_hr_leave_types where organization_id = v_org and name = 'Vacation';
  select id into v_sick from public.forge_hr_leave_types where organization_id = v_org and name = 'Sick';
  select id into v_fmla from public.forge_hr_leave_types where organization_id = v_org and name = 'FMLA';
  perform public.forge_hr_run_accruals(v_org);

  insert into public.forge_hr_holidays (organization_id, name, holiday_on)
  values (v_org, 'New Year''s Day', make_date(v_year, 1, 1)), (v_org, 'Independence Day', make_date(v_year, 7, 4)), (v_org, 'Christmas Day', make_date(v_year, 12, 25)),
    (v_org, 'New Year''s Day', make_date(v_year + 1, 1, 1)), (v_org, 'Independence Day', make_date(v_year + 1, 7, 4)), (v_org, 'Christmas Day', make_date(v_year + 1, 12, 25))
  on conflict do nothing;

  -- Past, booked and waiting time off. HR's override skips the balance check so the seed runs on any day of the year.
  for r in
    select * from (values
      ('05', v_vac, v_monday, v_monday + 4, 'approved', null), ('11', v_vac, v_monday + 2, v_monday + 3, 'approved', null), ('16', v_sick, v_today, v_today, 'approved', null),
      ('07', v_vac, v_monday + 7, v_monday + 8, 'pending', 'Family trip'), ('19', v_vac, v_monday + 1, v_monday + 1, 'pending', 'Truck inspection'), ('10', v_vac, v_today - 45, v_today - 41, 'approved', null),
      ('06', v_sick, v_today - 20, v_today - 19, 'approved', null), ('22', v_vac, v_today - 70, v_today - 66, 'approved', null)
    ) as x(person, kind, from_on, to_on, status, note)
  loop
    begin
      v_id := public.forge_hr_request_leave(v_org, null, (v_p || r.person)::uuid, r.kind, r.from_on, r.to_on, null, r.note, true, true);
      if r.status = 'approved' then
        perform public.forge_hr_decide_leave(v_org, v_denise, v_id, true, null);
      end if;
    exception when invalid_parameter_value then null; -- the day falls on a weekend or holiday this time
    end;
  end loop;
  begin
    v_id := public.forge_hr_request_leave(v_org, '20000000-0000-4000-8000-000000000002', v_user, v_vac, v_monday + 14, v_monday + 16, null, 'Fishing with my son', true, true);
  exception when invalid_parameter_value then null;
  end;

  insert into public.forge_hr_absences (organization_id, personnel_id, reason, schedule, start_on, expected_return_on, is_protected, hours_allowed, certification_due_on, created_by)
  values (v_org, (v_p || '12')::uuid, 'fmla', 'intermittent', v_today - 40, null, true, 480, v_today + 10, v_denise);

  insert into public.forge_hr_attendance (organization_id, personnel_id, event_on, kind, minutes, excused, note, created_by) values
    (v_org, (v_p || '21')::uuid, v_today - 12, 'no_show', null, false, null, v_denise), (v_org, (v_p || '21')::uuid, v_today - 48, 'absent', null, false, null, v_denise),
    (v_org, (v_p || '21')::uuid, v_today - 90, 'late', 25, false, null, v_denise), (v_org, (v_p || '08')::uuid, v_today - 9, 'late', 15, false, null, v_denise),
    (v_org, (v_p || '08')::uuid, v_today - 33, 'late', 20, false, null, v_denise), (v_org, (v_p || '19')::uuid, v_today - 25, 'absent', null, false, null, v_denise),
    (v_org, (v_p || '23')::uuid, v_today - 6, 'left_early', 60, true, 'Child''s school called', v_denise);

  -- Onboarding: a move into the mill operator job, with a real course; offboarding: a seasonal employee.
  insert into public.forge_hr_checklists (organization_id, kind, name, description)
  values (v_org, 'onboarding', 'New mill operator', 'For people moving into or hired for the mill floor.') returning id into v_list;
  select id into v_course from public.forge_training_courses where organization_id = v_org and is_active order by title limit 1;
  insert into public.forge_hr_checklist_items (organization_id, checklist_id, title, detail, step_kind, owner, due_days, course_id, upload_category, sort_order) values
    (v_org, v_list, 'Walk the mill floor and exits', 'Exits, muster point, eyewash and first aid.', 'task', 'supervisor', 0, null, null, 10),
    (v_org, v_list, 'Issue hearing protection and dust mask', null, 'equipment', 'supervisor', 0, null, null, 20),
    (v_org, v_list, 'Read the mill operator handbook', null, 'task', 'employee', 2, null, null, 30),
    (v_org, v_list, 'Upload your forklift card', null, 'upload', 'employee', 5, null, 'certification', 40),
    (v_org, v_list, 'Shadow a lead operator for a full shift', null, 'task', 'employee', 7, null, null, 50),
    (v_org, v_list, '30-day check-in', null, 'task', 'supervisor', 30, null, null, 70);
  v_id := public.forge_hr_start_journey(v_org, v_denise, v_user, v_list, v_today - 3);
  update public.forge_hr_journey_steps set status = 'done', done_at = now(), done_on = v_today - 3, done_by = v_denise where journey_id = v_id and sort_order in (10, 20);
  select id into v_list from public.forge_hr_checklists where organization_id = v_org and kind = 'offboarding' and is_default;
  v_id := public.forge_hr_start_journey(v_org, v_denise, (v_p || '14')::uuid, v_list, v_today + 6, 'end_of_season', 'Harvest is finished.', true);

  -- Pay: every employee but one, so "No pay on file" has something to show.
  for r in select id, job_title, hire_date, employee_number from public.forge_personnel where organization_id = v_org and archived_at is null and id <> (v_p || '24')::uuid loop
    insert into public.forge_hr_pay (organization_id, personnel_id, effective_on, pay_type, rate, overtime_eligible, reason, created_by)
    values (v_org, r.id, greatest(r.hire_date, date '2024-01-01'), case when r.job_title ~* 'manager|coordinator' then 'salary' else 'hourly' end,
      case when r.job_title ~* 'manager' then 98000 when r.job_title ~* 'coordinator' then 58000 when r.job_title ~* 'supervisor' then 29.50 when r.job_title ~* 'electrician' then 31.25
        when r.job_title ~* 'maintenance' then 25.75 when r.job_title ~* 'driver' then 24.00 when r.job_title ~* 'QC' then 21.50 else 19.25 end,
      r.job_title !~* 'manager|coordinator', 'hire', null);
  end loop;
  insert into public.forge_hr_pay (organization_id, personnel_id, effective_on, pay_type, rate, reason, note, created_by) values
    (v_org, (v_p || '05')::uuid, v_today - 30, 'hourly', 20.50, 'merit', 'Annual review', v_admin), (v_org, (v_p || '18')::uuid, v_today - 62, 'hourly', 20.00, 'cost_of_living', null, v_admin);

  insert into public.forge_hr_benefit_plans (organization_id, kind, name, provider, waiting_days, employee_cost, employer_cost, payroll_code)
  values (v_org, 'medical', 'Health plan', 'Example Health', 60, 84.50, 310, 'MED') returning id into v_plan;
  insert into public.forge_hr_enrollments (organization_id, personnel_id, plan_id, coverage, employee_cost, employer_cost, start_on)
  select v_org, id, v_plan, case when right(id::text, 1) in ('3', '7') then 'family' else 'employee' end, case when right(id::text, 1) in ('3', '7') then 212 else 84.50 end, 310, greatest(hire_date, make_date(v_year, 1, 1))
  from public.forge_personnel where organization_id = v_org and archived_at is null and employment_type = 'full_time';
  insert into public.forge_hr_benefit_plans (organization_id, kind, name, provider, waiting_days, employee_cost, employer_cost, payroll_code)
  values (v_org, 'dental', 'Dental plan', 'Example Dental', 60, 14, 14, 'DEN') returning id into v_plan;
  insert into public.forge_hr_enrollments (organization_id, personnel_id, plan_id, coverage, employee_cost, employer_cost, start_on)
  select v_org, id, v_plan, 'employee', 14, 14, make_date(v_year, 1, 1) from public.forge_personnel where organization_id = v_org and archived_at is null and employment_type = 'full_time' and right(id::text, 1) in ('0', '2', '5', '6');

  -- Hiring
  insert into public.forge_hr_jobs (organization_id, job_number, title, position_id, department_id, location_id, hiring_manager_id, openings, pay_min, pay_max, description, target_start_on, opened_on, created_by)
  select v_org, public.forge_hr_next_number(v_org, 'JOB'), 'Maintenance Technician', '20000000-0000-4000-8000-000000002102', '20000000-0000-4000-8000-000000002002', location_id, id, 1, 24, 29,
    'Keeps dryers, conveyors and packaging lines running. Rotating weekends during harvest.', v_today + 30, v_today - 24, v_denise
  from public.forge_personnel where id = (v_p || '09')::uuid returning id into v_job;
  for r in select * from (values
      ('Andre', 'Batiste', 'referral', 'offer', 5), ('Lucy', 'Ortiz', 'job_board', 'interview', 4), ('Wade', 'Sonnier', 'walk_in', 'interview', null), ('Priya', 'Nair', 'job_board', 'screen', 4),
      ('Cole', 'Hanks', 'company_site', 'applied', null), ('Dana', 'Fruge', 'job_board', 'applied', null)
    ) as x(first_name, last_name, source, stage, rating)
  loop
    insert into public.forge_hr_applicants (organization_id, job_id, first_name, last_name, email, phone, source, stage, stage_at, rating, offer_pay_type, offer_rate, offer_start_on, offer_status, created_at)
    values (v_org, v_job, r.first_name, r.last_name, lower(r.first_name || '.' || r.last_name) || '@example.com', '555-0100', r.source, r.stage, now() - interval '3 days', r.rating,
      case when r.stage = 'offer' then 'hourly' end, case when r.stage = 'offer' then 26.50 end, case when r.stage = 'offer' then v_monday + 14 end, case when r.stage = 'offer' then 'sent' end, now() - interval '12 days')
    returning id into v_app;
    if r.stage = 'interview' then
      insert into public.forge_hr_interviews (organization_id, applicant_id, scheduled_at, place, interviewer_id) values (v_org, v_app, (v_monday + 1)::timestamp + interval '16 hours', 'Front office', (v_p || '09')::uuid);
    end if;
    insert into public.forge_hr_applicant_events (organization_id, applicant_id, kind, body) values (v_org, v_app, 'note', 'Applied for Maintenance Technician.');
  end loop;
  insert into public.forge_hr_jobs (organization_id, job_number, title, position_id, department_id, location_id, hiring_manager_id, openings, employment_type, pay_min, pay_max, target_start_on, opened_on, created_by)
  select v_org, public.forge_hr_next_number(v_org, 'JOB'), 'Packaging Operator', '60000000-0000-4000-8000-000000002110', '20000000-0000-4000-8000-000000002003', location_id, id, 2, 'full_time', 18, 21, v_today + 45, v_today - 6, v_denise
  from public.forge_personnel where id = (v_p || '04')::uuid;

  -- Reviews and goals
  select id into v_tpl from public.forge_hr_review_templates where organization_id = v_org and name = 'Annual review';
  insert into public.forge_hr_reviews (organization_id, personnel_id, reviewer_id, name, period_start, period_end, due_on, questions, status, manager_answers, overall, summary, manager_submitted_at, signed_name, signed_at)
  select v_org, p.id, coalesce(p.supervisor_personnel_id, (v_p || '01')::uuid), 'Annual review', v_today - 365, v_today, v_today + x.due, t.questions, x.status,
    case when x.status in ('shared', 'complete') then jsonb_build_object('safety', jsonb_build_object('rating', x.score), 'quality', jsonb_build_object('rating', x.score), 'dependability', jsonb_build_object('rating', 4),
      'teamwork', jsonb_build_object('rating', 4), 'knowledge', jsonb_build_object('rating', x.score), 'strengths', jsonb_build_object('text', 'Steady, careful and quick to help.'), 'growth', jsonb_build_object('text', 'Ready to train newer people.')) else '{}'::jsonb end,
    case when x.status in ('shared', 'complete') then round((3 * x.score + 8) / 5.0, 2) end, case when x.status in ('shared', 'complete') then 'A dependable year.' end,
    case when x.status in ('shared', 'complete') then now() end, case when x.status = 'complete' then p.first_name || ' ' || p.last_name end, case when x.status = 'complete' then now() end
  from (values ((v_p || '02')::uuid, 'manager', 9, 0), ((v_p || '16')::uuid, 'manager', -4, 0), ((v_p || '09')::uuid, 'complete', -10, 5), ((v_p || '03')::uuid, 'complete', -8, 4), ((v_p || '04')::uuid, 'shared', 5, 3), (v_user, 'self', 12, 0)) as x(person, status, due, score)
  join public.forge_personnel p on p.id = x.person
  cross join (select questions from public.forge_hr_review_templates where id = v_tpl) t;
  insert into public.forge_hr_goals (organization_id, personnel_id, title, detail, due_on, progress) values
    (v_org, v_user, 'Earn the forklift operator card', 'Finish the course and the hands-on check.', v_today + 60, 40), (v_org, (v_p || '02')::uuid, 'Close every open corrective action in 30 days', null, v_today + 90, 65);

  -- Cases
  insert into public.forge_hr_cases (organization_id, case_number, kind, title, detail, severity, source, reported_by_id, location_id, created_by)
  select v_org, public.forge_hr_next_number(v_org, 'ER'), 'pay', 'Overtime missing from my last check', 'I worked two extra hours on the dryer line and don''t see them on my stub.', 'normal', 'employee', id, location_id, auth_user_id
  from public.forge_personnel where id = v_user returning id into v_case;
  insert into public.forge_hr_case_people (organization_id, case_id, personnel_id, role) values (v_org, v_case, v_user, 'reported');
  insert into public.forge_hr_cases (organization_id, case_number, kind, title, detail, severity, source, created_at)
  values (v_org, public.forge_hr_next_number(v_org, 'ER'), 'complaint', 'Night shift break room', 'People keep getting yelled at for taking their full break on nights.', 'high', 'anonymous', now() - interval '4 days');

  insert into public.forge_hr_profiles (personnel_id, organization_id, i9_section1_on, i9_section2_on, w4_on, state_tax_on, direct_deposit_on, new_hire_reported_on)
  select id, v_org, hire_date, hire_date + 1, hire_date, hire_date, hire_date + 3, hire_date + 7 from public.forge_personnel where organization_id = v_org and archived_at is null and hire_date is not null
  on conflict (personnel_id) do nothing;
end;
$$;
