-- Slice 49: Human Resources.
--
-- HR on top of the personnel files 2.0 already has. It adds hiring, onboarding and offboarding, time off, leaves of
-- absence, attendance points, reviews and goals, employee relations cases, pay history, benefits, and a payroll export,
-- with My HR for employees and My Team for supervisors. It doesn't repeat what other modules do:
--   - People, departments, positions, supervisors and employment history stay in Personnel.
--   - Disciplinary actions stay in Personnel; attendance points only say when a step is due.
--   - Policies to read and sign stay in Document Control, courses in Training, issued equipment in Safety Supplies and
--     Assets. Onboarding steps point at them and complete when they do.
--
-- Rules kept here rather than in the pages:
--   - Nobody decides their own time off, changes their own pay, reviews themselves, or works a case that names them.
--   - The time-off ledger, pay history, case notes and locked payroll runs can't be edited or deleted.
--   - Points are never given for a day covered by approved protected leave.
--   - Every linked record must belong to the same company.
-- The server reads and writes these tables (service role) after checking the permission and the person's scope.

-- ---------------------------------------------------------------------------
-- Feature and plans
-- ---------------------------------------------------------------------------

insert into public.forge_feature_registry
  (feature_key, name, description, category, feature_type, platform_state, tenant_configurable, location_configurable, user_configurable, requires_entitlement, is_sensitive, sort_order)
values
  ('human_resources', 'Human Resources', 'Hiring, onboarding, time off, attendance, reviews, employee relations, pay, benefits and payroll export, with employee and supervisor self-service.', 'People', 'module', 'enabled', true, true, true, true, true, 104)
on conflict (feature_key) do update
set name = excluded.name, description = excluded.description, platform_state = excluded.platform_state, updated_at = now();

insert into public.forge_plan_entitlements (plan_id, feature_id, enabled)
select p.id, f.id, true
from public.forge_plans p
cross join public.forge_feature_registry f
where p.plan_key in ('internal-demo', 'enterprise') and f.feature_key = 'human_resources'
on conflict (plan_id, feature_id) do update set enabled = excluded.enabled;

-- ---------------------------------------------------------------------------
-- Settings and per-employee HR profile
-- ---------------------------------------------------------------------------

create table if not exists public.forge_hr_counters (
  organization_id uuid not null references public.organizations(id) on delete cascade,
  kind text not null check (kind ~ '^[A-Z]{2,5}$'),
  year integer not null,
  last_value integer not null default 0,
  primary key (organization_id, kind, year)
);

create table if not exists public.forge_hr_settings (
  organization_id uuid primary key references public.organizations(id) on delete cascade,
  workdays integer[] not null default '{1,2,3,4,5}' check (cardinality(workdays) between 1 and 7 and workdays <@ '{0,1,2,3,4,5,6}'::integer[]),
  hours_per_day numeric(4,2) not null default 8 check (hours_per_day > 0 and hours_per_day <= 24),
  pay_frequency text not null default 'biweekly' check (pay_frequency in ('weekly', 'biweekly', 'semimonthly', 'monthly')),
  pay_period_start date not null default current_date,
  attendance_months integer not null default 12 check (attendance_months between 1 and 24),
  points_late numeric(4,2) not null default 0.5 check (points_late between 0 and 20),
  points_left_early numeric(4,2) not null default 0.5 check (points_left_early between 0 and 20),
  points_absent numeric(4,2) not null default 1 check (points_absent between 0 and 20),
  points_no_show numeric(4,2) not null default 3 check (points_no_show between 0 and 20),
  step_coaching numeric(5,2) check (step_coaching > 0),
  step_verbal numeric(5,2) default 4 check (step_verbal > 0),
  step_written numeric(5,2) default 6 check (step_written > 0),
  step_final numeric(5,2) default 8 check (step_final > 0),
  step_termination numeric(5,2) default 10 check (step_termination > 0),
  updated_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now()
);

create table if not exists public.forge_hr_profiles (
  personnel_id uuid primary key references public.forge_personnel(id) on delete cascade,
  organization_id uuid not null references public.organizations(id) on delete cascade,
  workdays integer[] check (workdays is null or (cardinality(workdays) between 1 and 7 and workdays <@ '{0,1,2,3,4,5,6}'::integer[])),
  hours_per_day numeric(4,2) check (hours_per_day is null or (hours_per_day > 0 and hours_per_day <= 24)),
  i9_section1_on date,
  i9_section2_on date,
  i9_reverify_on date,
  w4_on date,
  state_tax_on date,
  direct_deposit_on date,
  new_hire_reported_on date,
  updated_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now()
);

comment on table public.forge_hr_profiles is
  'HR dates per employee. Records that a form was completed and when, never the numbers on it (no Social Security, ID or bank account numbers).';

-- ---------------------------------------------------------------------------
-- Time off
-- ---------------------------------------------------------------------------

create table if not exists public.forge_hr_leave_types (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  name text not null check (length(btrim(name)) between 1 and 80),
  color text not null default 'violet' check (color in ('violet', 'blue', 'green', 'amber', 'red', 'slate')),
  is_paid boolean not null default true,
  tracks_balance boolean not null default true,
  allow_negative boolean not null default false,
  is_protected boolean not null default false,
  accrual text not null default 'none' check (accrual in ('none', 'yearly', 'monthly')),
  accrual_start_on date not null default current_date,
  waiting_days integer not null default 0 check (waiting_days between 0 and 730),
  employment_types text[] not null default '{full_time}',
  max_balance numeric(7,2) check (max_balance is null or max_balance > 0),
  carryover_max numeric(7,2) check (carryover_max is null or carryover_max >= 0),
  notice_days integer not null default 0 check (notice_days between 0 and 365),
  payroll_code text check (payroll_code is null or length(payroll_code) <= 20),
  sort_order integer not null default 100,
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists forge_hr_leave_types_name_idx on public.forge_hr_leave_types (organization_id, lower(name)) where archived_at is null;

create table if not exists public.forge_hr_leave_tiers (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  leave_type_id uuid not null references public.forge_hr_leave_types(id) on delete cascade,
  min_years integer not null default 0 check (min_years between 0 and 60),
  hours_per_year numeric(7,2) not null check (hours_per_year >= 0 and hours_per_year <= 2080),
  unique (leave_type_id, min_years)
);

create table if not exists public.forge_hr_holidays (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  location_id uuid references public.locations(id) on delete cascade,
  holiday_on date not null,
  name text not null check (length(btrim(name)) between 1 and 80),
  hours numeric(4,2) not null default 8 check (hours >= 0 and hours <= 24),
  created_at timestamptz not null default now()
);

create unique index if not exists forge_hr_holidays_day_idx
  on public.forge_hr_holidays (organization_id, holiday_on, coalesce(location_id, '00000000-0000-0000-0000-000000000000'::uuid));

create table if not exists public.forge_hr_leave_requests (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  personnel_id uuid not null references public.forge_personnel(id) on delete cascade,
  leave_type_id uuid not null references public.forge_hr_leave_types(id) on delete restrict,
  start_on date not null,
  end_on date not null,
  partial_hours numeric(4,2) check (partial_hours is null or (partial_hours > 0 and partial_hours <= 24)),
  total_hours numeric(7,2) not null check (total_hours > 0),
  note text check (note is null or length(note) <= 2000),
  status text not null default 'pending' check (status in ('pending', 'approved', 'denied', 'canceled')),
  requested_by uuid references auth.users(id) on delete set null,
  decided_by uuid references auth.users(id) on delete set null,
  decided_at timestamptz,
  decision_note text check (decision_note is null or length(decision_note) <= 2000),
  canceled_by uuid references auth.users(id) on delete set null,
  canceled_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (end_on >= start_on),
  check (partial_hours is null or start_on = end_on)
);

create index if not exists forge_hr_leave_requests_person_idx on public.forge_hr_leave_requests (organization_id, personnel_id, start_on desc);
create index if not exists forge_hr_leave_requests_status_idx on public.forge_hr_leave_requests (organization_id, status, start_on);

create table if not exists public.forge_hr_leave_ledger (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  personnel_id uuid not null references public.forge_personnel(id) on delete cascade,
  leave_type_id uuid not null references public.forge_hr_leave_types(id) on delete restrict,
  entry_on date not null,
  hours numeric(7,2) not null,
  kind text not null check (kind in ('accrual', 'adjustment', 'used', 'returned', 'carryover_loss')),
  period_key text,
  request_id uuid references public.forge_hr_leave_requests(id) on delete cascade,
  note text check (note is null or length(note) <= 500),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  check (kind <> 'adjustment' or length(btrim(coalesce(note, ''))) > 0)
);

create index if not exists forge_hr_leave_ledger_person_idx on public.forge_hr_leave_ledger (organization_id, personnel_id, leave_type_id, entry_on);
create unique index if not exists forge_hr_leave_ledger_period_idx on public.forge_hr_leave_ledger (personnel_id, leave_type_id, period_key) where period_key is not null;

create table if not exists public.forge_hr_absences (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  personnel_id uuid not null references public.forge_personnel(id) on delete cascade,
  reason text not null check (reason in ('fmla', 'medical', 'workers_comp', 'parental', 'military', 'personal', 'other')),
  schedule text not null default 'continuous' check (schedule in ('continuous', 'reduced', 'intermittent')),
  start_on date not null,
  expected_return_on date,
  returned_on date,
  is_protected boolean not null default false,
  hours_allowed numeric(7,2) check (hours_allowed is null or hours_allowed > 0),
  certification_due_on date,
  certification_received_on date,
  wc_case_id uuid references public.forge_wc_cases(id) on delete set null,
  status text not null default 'open' check (status in ('open', 'ended', 'canceled')),
  notes text check (notes is null or length(notes) <= 4000),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (expected_return_on is null or expected_return_on >= start_on),
  check (returned_on is null or returned_on >= start_on),
  check (status <> 'ended' or returned_on is not null)
);

create index if not exists forge_hr_absences_person_idx on public.forge_hr_absences (organization_id, personnel_id, start_on desc);

create table if not exists public.forge_hr_attendance (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  personnel_id uuid not null references public.forge_personnel(id) on delete cascade,
  event_on date not null,
  kind text not null check (kind in ('late', 'left_early', 'absent', 'no_show')),
  minutes integer check (minutes is null or minutes between 1 and 1440),
  excused boolean not null default false,
  protected_leave boolean not null default false,
  note text check (note is null or length(note) <= 1000),
  points numeric(4,2) not null default 0,
  counts_until date not null,
  removed_at timestamptz,
  removed_by uuid references auth.users(id) on delete set null,
  removed_reason text check (removed_reason is null or length(removed_reason) <= 1000),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  check ((removed_at is null) = (removed_reason is null))
);

create index if not exists forge_hr_attendance_person_idx on public.forge_hr_attendance (organization_id, personnel_id, event_on desc);
create unique index if not exists forge_hr_attendance_once_idx on public.forge_hr_attendance (personnel_id, event_on, kind) where removed_at is null;

-- ---------------------------------------------------------------------------
-- Onboarding and offboarding
-- ---------------------------------------------------------------------------

create table if not exists public.forge_hr_checklists (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  kind text not null check (kind in ('onboarding', 'offboarding')),
  name text not null check (length(btrim(name)) between 1 and 120),
  description text check (description is null or length(description) <= 1000),
  is_default boolean not null default false,
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists forge_hr_checklists_default_idx on public.forge_hr_checklists (organization_id, kind) where is_default and archived_at is null;

create table if not exists public.forge_hr_checklist_items (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  checklist_id uuid not null references public.forge_hr_checklists(id) on delete cascade,
  title text not null check (length(btrim(title)) between 1 and 200),
  detail text check (detail is null or length(detail) <= 1000),
  step_kind text not null default 'task' check (step_kind in ('task', 'form', 'document', 'training', 'upload', 'equipment')),
  owner text not null default 'hr' check (owner in ('hr', 'supervisor', 'employee')),
  due_days integer not null default 0 check (due_days between -90 and 365),
  profile_field text check (profile_field in ('i9_section1_on', 'i9_section2_on', 'w4_on', 'state_tax_on', 'direct_deposit_on', 'new_hire_reported_on')),
  document_id uuid references public.forge_documents(id) on delete set null,
  course_id uuid references public.forge_training_courses(id) on delete set null,
  upload_category text,
  sort_order integer not null default 0,
  check (profile_field is null or step_kind = 'form')
);

create index if not exists forge_hr_checklist_items_list_idx on public.forge_hr_checklist_items (checklist_id, sort_order);

create table if not exists public.forge_hr_journeys (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  personnel_id uuid not null references public.forge_personnel(id) on delete cascade,
  checklist_id uuid references public.forge_hr_checklists(id) on delete set null,
  kind text not null check (kind in ('onboarding', 'offboarding')),
  name text not null,
  anchor_on date not null,
  separation_type text check (separation_type in ('voluntary', 'involuntary', 'retirement', 'layoff', 'end_of_season', 'other')),
  separation_reason text check (separation_reason is null or length(separation_reason) <= 2000),
  rehire_eligible boolean,
  status text not null default 'active' check (status in ('active', 'complete', 'canceled')),
  completed_at timestamptz,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (kind = 'onboarding' or separation_type is not null)
);

create unique index if not exists forge_hr_journeys_open_idx on public.forge_hr_journeys (personnel_id, kind) where status = 'active';
create index if not exists forge_hr_journeys_org_idx on public.forge_hr_journeys (organization_id, status, anchor_on);

create table if not exists public.forge_hr_journey_steps (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  journey_id uuid not null references public.forge_hr_journeys(id) on delete cascade,
  title text not null,
  detail text,
  step_kind text not null check (step_kind in ('task', 'form', 'document', 'training', 'upload', 'equipment')),
  owner text not null check (owner in ('hr', 'supervisor', 'employee')),
  due_on date not null,
  profile_field text,
  document_id uuid references public.forge_documents(id) on delete set null,
  course_id uuid references public.forge_training_courses(id) on delete set null,
  upload_category text,
  status text not null default 'open' check (status in ('open', 'done', 'skipped')),
  done_on date,
  done_at timestamptz,
  done_by uuid references auth.users(id) on delete set null,
  note text check (note is null or length(note) <= 1000),
  reminded_at timestamptz,
  sort_order integer not null default 0,
  check ((status = 'open') = (done_at is null)),
  check (status <> 'skipped' or length(btrim(coalesce(note, ''))) > 0)
);

create index if not exists forge_hr_journey_steps_idx on public.forge_hr_journey_steps (journey_id, sort_order);
create index if not exists forge_hr_journey_steps_open_idx on public.forge_hr_journey_steps (organization_id, due_on) where status = 'open';

-- ---------------------------------------------------------------------------
-- Hiring
-- ---------------------------------------------------------------------------

create table if not exists public.forge_hr_jobs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  job_number text not null,
  title text not null check (length(btrim(title)) between 1 and 160),
  position_id uuid references public.forge_positions(id) on delete set null,
  department_id uuid references public.forge_departments(id) on delete set null,
  location_id uuid references public.locations(id) on delete set null,
  hiring_manager_id uuid references public.forge_personnel(id) on delete set null,
  employment_type text not null default 'full_time',
  openings integer not null default 1 check (openings between 1 and 500),
  pay_type text not null default 'hourly' check (pay_type in ('hourly', 'salary')),
  pay_min numeric(12,2) check (pay_min is null or pay_min >= 0),
  pay_max numeric(12,2) check (pay_max is null or pay_max >= 0),
  description text check (description is null or length(description) <= 10000),
  target_start_on date,
  status text not null default 'open' check (status in ('draft', 'open', 'on_hold', 'filled', 'closed')),
  opened_on date not null default current_date,
  closed_on date,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, job_number),
  check (pay_min is null or pay_max is null or pay_max >= pay_min)
);

create table if not exists public.forge_hr_applicants (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  job_id uuid not null references public.forge_hr_jobs(id) on delete cascade,
  first_name text not null check (length(btrim(first_name)) between 1 and 80),
  last_name text not null check (length(btrim(last_name)) between 1 and 80),
  email text check (email is null or length(email) <= 200),
  phone text check (phone is null or length(phone) <= 40),
  source text not null default 'other' check (source in ('referral', 'walk_in', 'job_board', 'company_site', 'agency', 'rehire', 'other')),
  stage text not null default 'applied' check (stage in ('applied', 'screen', 'interview', 'offer', 'hired', 'rejected', 'withdrawn')),
  stage_at timestamptz not null default now(),
  rating integer check (rating between 1 and 5),
  close_reason text check (close_reason is null or length(close_reason) <= 1000),
  offer_pay_type text check (offer_pay_type in ('hourly', 'salary')),
  offer_rate numeric(12,2) check (offer_rate is null or offer_rate > 0),
  offer_start_on date,
  offer_status text check (offer_status in ('sent', 'accepted', 'declined')),
  personnel_id uuid references public.forge_personnel(id) on delete set null,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (stage <> 'rejected' or length(btrim(coalesce(close_reason, ''))) > 0),
  check (stage <> 'hired' or offer_rate is not null)
);

create index if not exists forge_hr_applicants_job_idx on public.forge_hr_applicants (organization_id, job_id, stage);

create table if not exists public.forge_hr_interviews (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  applicant_id uuid not null references public.forge_hr_applicants(id) on delete cascade,
  scheduled_at timestamptz not null,
  place text check (place is null or length(place) <= 200),
  interviewer_id uuid references public.forge_personnel(id) on delete set null,
  status text not null default 'scheduled' check (status in ('scheduled', 'done', 'canceled')),
  score integer check (score between 1 and 5),
  recommendation text check (recommendation in ('hire', 'maybe', 'no')),
  notes text check (notes is null or length(notes) <= 4000),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  check (status <> 'done' or recommendation is not null)
);

create index if not exists forge_hr_interviews_idx on public.forge_hr_interviews (organization_id, applicant_id, scheduled_at);

create table if not exists public.forge_hr_applicant_events (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  applicant_id uuid not null references public.forge_hr_applicants(id) on delete cascade,
  kind text not null check (kind in ('note', 'stage', 'interview', 'offer')),
  body text not null check (length(btrim(body)) between 1 and 4000),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);

create index if not exists forge_hr_applicant_events_idx on public.forge_hr_applicant_events (applicant_id, created_at desc);

-- ---------------------------------------------------------------------------
-- Reviews and goals
-- ---------------------------------------------------------------------------

create table if not exists public.forge_hr_review_templates (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  name text not null check (length(btrim(name)) between 1 and 120),
  questions jsonb not null check (jsonb_typeof(questions) = 'array' and jsonb_array_length(questions) between 1 and 40),
  self_review boolean not null default true,
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.forge_hr_review_cycles (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  name text not null check (length(btrim(name)) between 1 and 120),
  period_start date not null,
  period_end date not null,
  due_on date not null,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  check (period_end >= period_start)
);

create table if not exists public.forge_hr_reviews (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  cycle_id uuid references public.forge_hr_review_cycles(id) on delete set null,
  personnel_id uuid not null references public.forge_personnel(id) on delete cascade,
  reviewer_id uuid not null references public.forge_personnel(id) on delete restrict,
  name text not null,
  period_start date not null,
  period_end date not null,
  due_on date not null,
  questions jsonb not null check (jsonb_typeof(questions) = 'array'),
  self_answers jsonb not null default '{}'::jsonb,
  manager_answers jsonb not null default '{}'::jsonb,
  overall numeric(3,2) check (overall between 1 and 5),
  summary text check (summary is null or length(summary) <= 6000),
  status text not null default 'self' check (status in ('self', 'manager', 'shared', 'complete', 'canceled')),
  self_submitted_at timestamptz,
  manager_submitted_at timestamptz,
  signed_name text check (signed_name is null or length(signed_name) <= 160),
  signed_at timestamptz,
  employee_comment text check (employee_comment is null or length(employee_comment) <= 4000),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (reviewer_id <> personnel_id),
  check (status <> 'complete' or (signed_at is not null and length(btrim(coalesce(signed_name, ''))) > 0))
);

create index if not exists forge_hr_reviews_person_idx on public.forge_hr_reviews (organization_id, personnel_id, due_on desc);
create index if not exists forge_hr_reviews_reviewer_idx on public.forge_hr_reviews (organization_id, reviewer_id, status);
create unique index if not exists forge_hr_reviews_cycle_idx on public.forge_hr_reviews (cycle_id, personnel_id) where cycle_id is not null and status <> 'canceled';

create table if not exists public.forge_hr_goals (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  personnel_id uuid not null references public.forge_personnel(id) on delete cascade,
  title text not null check (length(btrim(title)) between 1 and 200),
  detail text check (detail is null or length(detail) <= 2000),
  due_on date,
  progress integer not null default 0 check (progress between 0 and 100),
  status text not null default 'active' check (status in ('active', 'done', 'dropped')),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists forge_hr_goals_person_idx on public.forge_hr_goals (organization_id, personnel_id, status);

-- ---------------------------------------------------------------------------
-- Employee relations cases
-- ---------------------------------------------------------------------------

create table if not exists public.forge_hr_cases (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  case_number text not null,
  kind text not null check (kind in ('question', 'complaint', 'harassment', 'investigation', 'accommodation', 'grievance', 'pay', 'other')),
  title text not null check (length(btrim(title)) between 1 and 200),
  detail text not null check (length(btrim(detail)) between 1 and 10000),
  severity text not null default 'normal' check (severity in ('low', 'normal', 'high', 'urgent')),
  source text not null default 'hr' check (source in ('hr', 'employee', 'anonymous')),
  reported_by_id uuid references public.forge_personnel(id) on delete set null,
  location_id uuid references public.locations(id) on delete set null,
  assigned_to uuid references auth.users(id) on delete set null,
  status text not null default 'open' check (status in ('open', 'working', 'closed')),
  due_on date,
  outcome text check (outcome in ('answered', 'substantiated', 'unsubstantiated', 'inconclusive', 'granted', 'denied', 'withdrawn')),
  resolution text check (resolution is null or length(resolution) <= 6000),
  closed_at timestamptz,
  closed_by uuid references auth.users(id) on delete set null,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, case_number),
  check (source <> 'anonymous' or (reported_by_id is null and created_by is null)),
  check ((status = 'closed') = (closed_at is not null)),
  check (status <> 'closed' or (outcome is not null and length(btrim(coalesce(resolution, ''))) > 0))
);

create index if not exists forge_hr_cases_idx on public.forge_hr_cases (organization_id, status, created_at desc);

create table if not exists public.forge_hr_case_people (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  case_id uuid not null references public.forge_hr_cases(id) on delete cascade,
  personnel_id uuid not null references public.forge_personnel(id) on delete cascade,
  role text not null check (role in ('about', 'reported', 'witness')),
  created_at timestamptz not null default now(),
  unique (case_id, personnel_id, role)
);

create table if not exists public.forge_hr_case_notes (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  case_id uuid not null references public.forge_hr_cases(id) on delete cascade,
  kind text not null default 'note' check (kind in ('note', 'interview', 'action', 'status')),
  body text not null check (length(btrim(body)) between 1 and 10000),
  shared boolean not null default false,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);

create index if not exists forge_hr_case_notes_idx on public.forge_hr_case_notes (case_id, created_at);

-- ---------------------------------------------------------------------------
-- Files
-- ---------------------------------------------------------------------------

create table if not exists public.forge_hr_files (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  personnel_id uuid references public.forge_personnel(id) on delete cascade,
  applicant_id uuid references public.forge_hr_applicants(id) on delete cascade,
  case_id uuid references public.forge_hr_cases(id) on delete cascade,
  step_id uuid references public.forge_hr_journey_steps(id) on delete set null,
  category text not null check (category in ('offer', 'tax', 'i9', 'license', 'certification', 'medical', 'review', 'policy', 'resume', 'case', 'other')),
  name text not null check (length(btrim(name)) between 1 and 200),
  storage_path text not null unique,
  content_type text not null,
  size_bytes integer not null check (size_bytes > 0),
  expires_on date,
  expiry_noticed_at timestamptz,
  employee_can_see boolean not null default false,
  uploaded_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  archived_at timestamptz,
  archived_by uuid references auth.users(id) on delete set null,
  check (num_nonnulls(personnel_id, applicant_id, case_id) = 1)
);

create index if not exists forge_hr_files_person_idx on public.forge_hr_files (organization_id, personnel_id) where archived_at is null;
create index if not exists forge_hr_files_expiry_idx on public.forge_hr_files (organization_id, expires_on) where archived_at is null and expires_on is not null;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('forge-hr', 'forge-hr', false, 15728640, array['application/pdf', 'image/jpeg', 'image/png', 'image/webp',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

-- ---------------------------------------------------------------------------
-- Pay, benefits and payroll
-- ---------------------------------------------------------------------------

create table if not exists public.forge_hr_pay (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  personnel_id uuid not null references public.forge_personnel(id) on delete cascade,
  effective_on date not null,
  pay_type text not null check (pay_type in ('hourly', 'salary')),
  rate numeric(12,2) not null check (rate > 0),
  overtime_eligible boolean not null default true,
  reason text not null check (reason in ('hire', 'merit', 'promotion', 'market', 'cost_of_living', 'transfer', 'correction', 'other')),
  note text check (note is null or length(note) <= 1000),
  voided_at timestamptz,
  voided_by uuid references auth.users(id) on delete set null,
  void_reason text check (void_reason is null or length(void_reason) <= 1000),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  check ((voided_at is null) = (void_reason is null))
);

create unique index if not exists forge_hr_pay_day_idx on public.forge_hr_pay (personnel_id, effective_on) where voided_at is null;

create table if not exists public.forge_hr_benefit_plans (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  kind text not null check (kind in ('medical', 'dental', 'vision', 'life', 'disability', 'retirement', 'hsa', 'other')),
  name text not null check (length(btrim(name)) between 1 and 120),
  provider text check (provider is null or length(provider) <= 120),
  waiting_days integer not null default 0 check (waiting_days between 0 and 365),
  employee_cost numeric(10,2) not null default 0 check (employee_cost >= 0),
  employer_cost numeric(10,2) not null default 0 check (employer_cost >= 0),
  payroll_code text check (payroll_code is null or length(payroll_code) <= 20),
  notes text check (notes is null or length(notes) <= 1000),
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.forge_hr_enrollments (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  personnel_id uuid not null references public.forge_personnel(id) on delete cascade,
  plan_id uuid not null references public.forge_hr_benefit_plans(id) on delete restrict,
  coverage text not null default 'employee' check (coverage in ('employee', 'employee_spouse', 'employee_children', 'family', 'waived')),
  employee_cost numeric(10,2) not null default 0 check (employee_cost >= 0),
  employer_cost numeric(10,2) not null default 0 check (employer_cost >= 0),
  start_on date not null,
  end_on date,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (end_on is null or end_on >= start_on)
);

create unique index if not exists forge_hr_enrollments_open_idx on public.forge_hr_enrollments (personnel_id, plan_id) where end_on is null;

create table if not exists public.forge_hr_payroll_runs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  run_number text not null,
  period_start date not null,
  period_end date not null,
  pay_on date not null,
  status text not null default 'draft' check (status in ('draft', 'locked', 'voided')),
  locked_at timestamptz,
  locked_by uuid references auth.users(id) on delete set null,
  void_reason text check (void_reason is null or length(void_reason) <= 1000),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (organization_id, run_number),
  check (period_end >= period_start and period_end - period_start <= 31),
  check (pay_on >= period_start)
);

create unique index if not exists forge_hr_payroll_runs_period_idx on public.forge_hr_payroll_runs (organization_id, period_start) where status <> 'voided';

create table if not exists public.forge_hr_payroll_lines (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  run_id uuid not null references public.forge_hr_payroll_runs(id) on delete cascade,
  personnel_id uuid not null references public.forge_personnel(id) on delete cascade,
  employee_number text,
  employee_name text not null,
  pay_type text check (pay_type in ('hourly', 'salary')),
  rate numeric(12,2),
  overtime_eligible boolean not null default true,
  regular_hours numeric(6,2) not null default 0 check (regular_hours between 0 and 744),
  overtime_hours numeric(6,2) not null default 0 check (overtime_hours between 0 and 744),
  holiday_hours numeric(6,2) not null default 0 check (holiday_hours between 0 and 744),
  leave jsonb not null default '[]'::jsonb,
  deductions jsonb not null default '[]'::jsonb,
  flags text[] not null default '{}',
  unique (run_id, personnel_id)
);

-- ---------------------------------------------------------------------------
-- Helpers and guards
-- ---------------------------------------------------------------------------

create or replace function public.forge_hr_today(p_org uuid)
returns date
language sql
stable
security definer
set search_path = public
as $$
  select (now() at time zone coalesce((select nullif(timezone, '') from public.organizations where id = p_org), 'America/Chicago'))::date
$$;

create or replace function public.forge_hr_next_number(p_org uuid, p_kind text)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_year integer := extract(year from public.forge_hr_today(p_org))::integer;
  v_n integer;
begin
  insert into public.forge_hr_counters (organization_id, kind, year, last_value) values (p_org, p_kind, v_year, 1)
  on conflict (organization_id, kind, year) do update set last_value = public.forge_hr_counters.last_value + 1
  returning last_value into v_n;
  return p_kind || '-' || v_year || '-' || lpad(v_n::text, 4, '0');
end;
$$;

/** Whether a sign-in belongs to this employee. */
create or replace function public.forge_hr_is_self(p_user uuid, p_personnel uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select p_user is not null and exists (select 1 from public.forge_personnel where id = p_personnel and auth_user_id = p_user)
$$;

-- Every linked record belongs to the row's company, and a row never moves to another company.
create or replace function public.forge_hr_company_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row jsonb := to_jsonb(new);
  v_link record;
  v_found boolean;
begin
  if tg_op = 'UPDATE' and new.organization_id <> old.organization_id then
    raise exception 'An HR record can''t move to another company.' using errcode = '23514';
  end if;
  for v_link in
    select * from (values
      ('personnel_id', 'forge_personnel'), ('reviewer_id', 'forge_personnel'), ('hiring_manager_id', 'forge_personnel'),
      ('interviewer_id', 'forge_personnel'), ('reported_by_id', 'forge_personnel'), ('location_id', 'locations'),
      ('department_id', 'forge_departments'), ('position_id', 'forge_positions'), ('leave_type_id', 'forge_hr_leave_types'),
      ('request_id', 'forge_hr_leave_requests'), ('checklist_id', 'forge_hr_checklists'), ('journey_id', 'forge_hr_journeys'),
      ('step_id', 'forge_hr_journey_steps'), ('document_id', 'forge_documents'), ('course_id', 'forge_training_courses'),
      ('job_id', 'forge_hr_jobs'), ('applicant_id', 'forge_hr_applicants'), ('cycle_id', 'forge_hr_review_cycles'),
      ('case_id', 'forge_hr_cases'), ('plan_id', 'forge_hr_benefit_plans'), ('run_id', 'forge_hr_payroll_runs'), ('wc_case_id', 'forge_wc_cases')
    ) as links(col, tbl)
  loop
    if nullif(v_row ->> v_link.col, '') is not null then
      execute format('select exists (select 1 from %I where id = $1 and organization_id = $2)', v_link.tbl)
        into v_found using (v_row ->> v_link.col)::uuid, new.organization_id;
      if not v_found then
        raise exception 'That record isn''t in this company.' using errcode = '23514';
      end if;
    end if;
  end loop;
  if v_row ? 'updated_at' then
    new.updated_at := now();
  end if;
  return new;
end;
$$;

-- Kept as recorded: no changes and no deletes, except when the whole company is removed.
create or replace function public.forge_hr_keep_record()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'DELETE' then
    if exists (select 1 from public.organizations where id = old.organization_id) then
      raise exception 'This HR record can''t be deleted.' using errcode = '23514';
    end if;
    return old;
  end if;
  if tg_table_name = 'forge_hr_pay' then
    if old.voided_at is null and new.voided_at is not null
      and (to_jsonb(new) - '{voided_at,voided_by,void_reason}'::text[]) = (to_jsonb(old) - '{voided_at,voided_by,void_reason}'::text[]) then
      return new;
    end if;
    raise exception 'Pay history can''t be changed. Void the entry and add the right one.' using errcode = '23514';
  end if;
  -- Removing a sign-in only clears who wrote the row.
  if (to_jsonb(new) - 'created_by') = (to_jsonb(old) - 'created_by') and new.created_by is null then
    return new;
  end if;
  raise exception 'This HR record is kept as recorded.' using errcode = '23514';
end;
$$;

create or replace function public.forge_hr_no_delete()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if exists (select 1 from public.organizations where id = old.organization_id) then
    raise exception 'HR records are archived or canceled, not deleted.' using errcode = '23514';
  end if;
  return old;
end;
$$;

create or replace function public.forge_hr_pay_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if public.forge_hr_is_self(coalesce(new.voided_by, new.created_by), new.personnel_id) then
    raise exception 'You can''t change your own pay. Ask someone else with pay access.' using errcode = '42501';
  end if;
  return new;
end;
$$;

create or replace function public.forge_hr_attendance_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_settings public.forge_hr_settings%rowtype;
begin
  if tg_op = 'UPDATE' then
    if old.removed_at is not null
      or (to_jsonb(new) - '{removed_at,removed_by,removed_reason,created_by}'::text[]) <> (to_jsonb(old) - '{removed_at,removed_by,removed_reason,created_by}'::text[]) then
      raise exception 'Attendance entries are kept as recorded. Remove it with a reason and add the right one.' using errcode = '23514';
    end if;
    if new.removed_at is not null and public.forge_hr_is_self(new.removed_by, new.personnel_id) then
      raise exception 'You can''t remove your own attendance entry.' using errcode = '42501';
    end if;
    return new;
  end if;

  if new.event_on > public.forge_hr_today(new.organization_id) then
    raise exception 'The date can''t be in the future.' using errcode = '23514';
  end if;
  select * into v_settings from public.forge_hr_settings where organization_id = new.organization_id;

  if exists (
    select 1 from public.forge_hr_leave_requests r join public.forge_hr_leave_types t on t.id = r.leave_type_id
    where r.personnel_id = new.personnel_id and r.status = 'approved' and t.is_protected and new.event_on between r.start_on and r.end_on
  ) or exists (
    select 1 from public.forge_hr_absences a
    where a.personnel_id = new.personnel_id and a.status <> 'canceled' and a.is_protected and a.schedule = 'continuous'
      and new.event_on >= a.start_on and new.event_on < coalesce(a.returned_on, 'infinity'::date)
  ) then
    new.protected_leave := true;
  elsif new.kind in ('absent', 'no_show') and exists (
    select 1 from public.forge_hr_leave_requests r
    where r.personnel_id = new.personnel_id and r.status = 'approved' and r.partial_hours is null and new.event_on between r.start_on and r.end_on
  ) then
    raise exception 'This person has approved time off that day.' using errcode = '23514';
  end if;

  new.points := case
    when new.excused or new.protected_leave then 0
    when new.kind = 'late' then coalesce(v_settings.points_late, 0.5)
    when new.kind = 'left_early' then coalesce(v_settings.points_left_early, 0.5)
    when new.kind = 'absent' then coalesce(v_settings.points_absent, 1)
    else coalesce(v_settings.points_no_show, 3)
  end;
  new.counts_until := (new.event_on + make_interval(months => coalesce(v_settings.attendance_months, 12)))::date;
  return new;
end;
$$;

create or replace function public.forge_hr_review_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if old.status in ('complete', 'canceled') then
    raise exception 'This review is finished and can''t be changed.' using errcode = '23514';
  end if;
  if new.personnel_id <> old.personnel_id or new.questions <> old.questions then
    raise exception 'A review keeps its person and questions.' using errcode = '23514';
  end if;
  if new.self_answers <> old.self_answers and old.status <> 'self' then
    raise exception 'The self-review has been submitted.' using errcode = '23514';
  end if;
  if (new.manager_answers <> old.manager_answers or new.summary is distinct from old.summary or new.overall is distinct from old.overall) and old.status = 'shared' then
    raise exception 'This review has been shared with the employee and can''t be changed.' using errcode = '23514';
  end if;
  if new.status <> old.status and not (
    (old.status = 'self' and new.status in ('manager', 'canceled')) or (old.status = 'manager' and new.status in ('shared', 'canceled'))
    or (old.status = 'shared' and new.status in ('complete', 'canceled'))
  ) then
    raise exception 'A review moves from self-review to manager review, shared and signed.' using errcode = '23514';
  end if;
  return new;
end;
$$;

/** Whether a case is about the person with this sign-in. They never see, work or decide it. */
create or replace function public.forge_hr_case_conflict(p_case uuid, p_user uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select p_user is not null and exists (
    select 1 from public.forge_hr_case_people cp join public.forge_personnel p on p.id = cp.personnel_id
    where cp.case_id = p_case and cp.role = 'about' and p.auth_user_id = p_user
  )
$$;

create or replace function public.forge_hr_case_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_table_name = 'forge_hr_case_notes' then
    if public.forge_hr_case_conflict(new.case_id, new.created_by) then
      raise exception 'This case is about you, so someone else has to work it.' using errcode = '42501';
    end if;
    return new;
  end if;
  if tg_table_name = 'forge_hr_case_people' then
    if new.role = 'about' then
      update public.forge_hr_cases c set assigned_to = null
      where c.id = new.case_id and c.assigned_to = (select auth_user_id from public.forge_personnel where id = new.personnel_id);
    end if;
    return new;
  end if;
  if public.forge_hr_case_conflict(new.id, new.assigned_to) or public.forge_hr_case_conflict(new.id, new.closed_by) then
    raise exception 'This case is about that person, so someone else has to work it.' using errcode = '42501';
  end if;
  if tg_op = 'UPDATE' and (new.detail <> old.detail or new.source <> old.source or new.case_number <> old.case_number) then
    raise exception 'The original report is kept as written. Add a note instead.' using errcode = '23514';
  end if;
  return new;
end;
$$;

create or replace function public.forge_hr_payroll_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_status text;
begin
  if tg_table_name = 'forge_hr_payroll_runs' then
    if tg_op = 'DELETE' then
      if exists (select 1 from public.organizations where id = old.organization_id) then
        raise exception 'Payroll runs are voided, not deleted.' using errcode = '23514';
      end if;
      return old;
    end if;
    if old.status = 'voided' or (old.status = 'locked' and new.status <> 'voided' and new.locked_by is not distinct from old.locked_by)
      or (old.status = 'locked' and (new.period_start <> old.period_start or new.period_end <> old.period_end or new.pay_on <> old.pay_on)) then
      raise exception 'A locked payroll run can''t be changed. Void it and start again.' using errcode = '23514';
    end if;
    if new.status = 'voided' and length(btrim(coalesce(new.void_reason, ''))) = 0 then
      raise exception 'Enter why the run is voided.' using errcode = '23514';
    end if;
    return new;
  end if;
  select status into v_status from public.forge_hr_payroll_runs where id = coalesce(new.run_id, old.run_id);
  if v_status is not null and v_status <> 'draft' and exists (select 1 from public.organizations where id = coalesce(new.organization_id, old.organization_id)) then
    raise exception 'A locked payroll run can''t be changed. Void it and start again.' using errcode = '23514';
  end if;
  return coalesce(new, old);
end;
$$;

do $$
declare
  t text;
begin
  foreach t in array array['forge_hr_profiles', 'forge_hr_leave_types', 'forge_hr_leave_tiers', 'forge_hr_holidays', 'forge_hr_leave_requests',
    'forge_hr_leave_ledger', 'forge_hr_absences', 'forge_hr_attendance', 'forge_hr_checklists', 'forge_hr_checklist_items', 'forge_hr_journeys',
    'forge_hr_journey_steps', 'forge_hr_jobs', 'forge_hr_applicants', 'forge_hr_interviews', 'forge_hr_applicant_events', 'forge_hr_review_templates',
    'forge_hr_review_cycles', 'forge_hr_reviews', 'forge_hr_goals', 'forge_hr_cases', 'forge_hr_case_people', 'forge_hr_case_notes', 'forge_hr_files',
    'forge_hr_pay', 'forge_hr_benefit_plans', 'forge_hr_enrollments', 'forge_hr_payroll_runs', 'forge_hr_payroll_lines']
  loop
    execute format('drop trigger if exists %I on public.%I', t || '_company', t);
    execute format('create trigger %I before insert or update on public.%I for each row execute function public.forge_hr_company_guard()', t || '_company', t);
  end loop;

  foreach t in array array['forge_hr_leave_ledger', 'forge_hr_applicant_events', 'forge_hr_case_notes', 'forge_hr_pay'] loop
    execute format('drop trigger if exists %I on public.%I', t || '_keep', t);
    execute format('create trigger %I before update or delete on public.%I for each row execute function public.forge_hr_keep_record()', t || '_keep', t);
  end loop;

  foreach t in array array['forge_hr_leave_requests', 'forge_hr_absences', 'forge_hr_attendance', 'forge_hr_journeys', 'forge_hr_jobs',
    'forge_hr_applicants', 'forge_hr_reviews', 'forge_hr_cases', 'forge_hr_files', 'forge_hr_enrollments'] loop
    execute format('drop trigger if exists %I on public.%I', t || '_no_delete', t);
    execute format('create trigger %I before delete on public.%I for each row execute function public.forge_hr_no_delete()', t || '_no_delete', t);
  end loop;
end;
$$;

drop trigger if exists forge_hr_pay_self on public.forge_hr_pay;
create trigger forge_hr_pay_self before insert or update on public.forge_hr_pay for each row execute function public.forge_hr_pay_guard();
drop trigger if exists forge_hr_attendance_rules on public.forge_hr_attendance;
create trigger forge_hr_attendance_rules before insert or update on public.forge_hr_attendance for each row execute function public.forge_hr_attendance_guard();
drop trigger if exists forge_hr_reviews_rules on public.forge_hr_reviews;
create trigger forge_hr_reviews_rules before update on public.forge_hr_reviews for each row execute function public.forge_hr_review_guard();
drop trigger if exists forge_hr_cases_rules on public.forge_hr_cases;
create trigger forge_hr_cases_rules before insert or update on public.forge_hr_cases for each row execute function public.forge_hr_case_guard();
drop trigger if exists forge_hr_case_notes_rules on public.forge_hr_case_notes;
create trigger forge_hr_case_notes_rules before insert on public.forge_hr_case_notes for each row execute function public.forge_hr_case_guard();
drop trigger if exists forge_hr_case_people_rules on public.forge_hr_case_people;
create trigger forge_hr_case_people_rules after insert on public.forge_hr_case_people for each row execute function public.forge_hr_case_guard();
drop trigger if exists forge_hr_payroll_runs_rules on public.forge_hr_payroll_runs;
create trigger forge_hr_payroll_runs_rules before update or delete on public.forge_hr_payroll_runs for each row execute function public.forge_hr_payroll_guard();
drop trigger if exists forge_hr_payroll_lines_rules on public.forge_hr_payroll_lines;
create trigger forge_hr_payroll_lines_rules before insert or update or delete on public.forge_hr_payroll_lines for each row execute function public.forge_hr_payroll_guard();

-- ---------------------------------------------------------------------------
-- Time off workflow
-- ---------------------------------------------------------------------------

/** Scheduled hours in a span: the person's workdays times their day length, leaving out company holidays. */
create or replace function public.forge_hr_scheduled_hours(p_org uuid, p_personnel uuid, p_from date, p_to date)
returns numeric
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(count(*) * max(s.hours), 0)
  from (
    select coalesce(pr.workdays, st.workdays, '{1,2,3,4,5}'::integer[]) as days, coalesce(pr.hours_per_day, st.hours_per_day, 8) as hours, p.location_id
    from public.forge_personnel p
    left join public.forge_hr_profiles pr on pr.personnel_id = p.id
    left join public.forge_hr_settings st on st.organization_id = p.organization_id
    where p.id = p_personnel and p.organization_id = p_org
  ) s
  cross join generate_series(p_from::timestamp, p_to::timestamp, interval '1 day') d
  where extract(dow from d)::integer = any (s.days)
    and not exists (
      select 1 from public.forge_hr_holidays h
      where h.organization_id = p_org and h.holiday_on = d::date and (h.location_id is null or h.location_id = s.location_id)
    )
$$;

/** Hours a year this person earns of a leave type on a date (by years of service), or 0 when they don't qualify yet. */
create or replace function public.forge_hr_annual_hours(p_personnel uuid, p_type uuid, p_on date)
returns numeric
language sql
stable
security definer
set search_path = public
as $$
  select coalesce((
    select tier.hours_per_year
    from public.forge_personnel p
    join public.forge_hr_leave_types t on t.id = p_type
    join public.forge_hr_leave_tiers tier on tier.leave_type_id = t.id
    where p.id = p_personnel and p.hire_date is not null and p.hire_date + t.waiting_days <= p_on
      and coalesce(p.employment_type, 'full_time') = any (t.employment_types)
      and tier.min_years <= extract(year from age(p_on, p.hire_date))
    order by tier.min_years desc
    limit 1
  ), 0)
$$;

/** Hours available: everything entered through the end of this year, less requests still waiting this year. */
create or replace function public.forge_hr_available_on(p_personnel uuid, p_type uuid, p_on date, p_except uuid default null)
returns numeric
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_type public.forge_hr_leave_types%rowtype;
  v_today date;
  v_year_end date;
  v_total numeric;
  v_months integer;
begin
  select * into v_type from public.forge_hr_leave_types where id = p_type;
  v_today := public.forge_hr_today(v_type.organization_id);
  v_year_end := make_date(extract(year from v_today)::integer, 12, 31);

  select coalesce(sum(hours), 0) into v_total from public.forge_hr_leave_ledger
  where personnel_id = p_personnel and leave_type_id = p_type and entry_on <= v_year_end;
  v_total := v_total - coalesce((
    select sum(total_hours) from public.forge_hr_leave_requests
    where personnel_id = p_personnel and leave_type_id = p_type and status = 'pending' and start_on <= v_year_end and id is distinct from p_except), 0);

  -- What will be earned by then, so a trip next summer can be asked for now.
  if v_type.accrual = 'monthly' and p_on > v_today then
    v_months := (extract(month from least(p_on, v_year_end)) - extract(month from v_today))::integer;
    v_total := v_total + greatest(v_months, 0) * public.forge_hr_annual_hours(p_personnel, p_type, least(p_on, v_year_end)) / 12;
  end if;
  if p_on > v_year_end then
    v_total := least(v_total, coalesce(v_type.carryover_max, v_total));
    v_total := v_total + case v_type.accrual
      when 'yearly' then public.forge_hr_annual_hours(p_personnel, p_type, v_year_end + 1)
      when 'monthly' then public.forge_hr_annual_hours(p_personnel, p_type, p_on) * extract(month from p_on) / 12
      else 0 end;
    v_total := v_total + coalesce((
      select sum(hours) from public.forge_hr_leave_ledger
      where personnel_id = p_personnel and leave_type_id = p_type and entry_on > v_year_end and kind in ('used', 'returned', 'adjustment')), 0);
    v_total := v_total - coalesce((
      select sum(total_hours) from public.forge_hr_leave_requests
      where personnel_id = p_personnel and leave_type_id = p_type and status = 'pending' and start_on > v_year_end and id is distinct from p_except), 0);
  end if;
  return round(v_total, 2);
end;
$$;

create or replace function public.forge_hr_request_leave(
  p_org uuid, p_actor uuid, p_personnel uuid, p_type uuid, p_start date, p_end date, p_partial numeric, p_note text, p_by_hr boolean, p_override boolean
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_type public.forge_hr_leave_types%rowtype;
  v_hours numeric;
  v_available numeric;
  v_today date := public.forge_hr_today(p_org);
  v_id uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended('hr-leave:' || p_personnel::text, 0));
  select * into v_type from public.forge_hr_leave_types where id = p_type and organization_id = p_org and archived_at is null;
  if v_type.id is null then
    raise exception 'Choose a kind of time off.' using errcode = '22023';
  end if;
  if p_start is null or p_end is null or p_end < p_start then
    raise exception 'The last day must be on or after the first day.' using errcode = '22023';
  end if;
  if p_end - p_start > 366 or extract(year from p_end) > extract(year from v_today) + 1 then
    raise exception 'Time off can be asked for up to the end of next year.' using errcode = '22023';
  end if;
  if not p_by_hr and p_start < v_today then
    raise exception 'That date has passed. Ask HR to enter it.' using errcode = '22023';
  end if;
  if not p_by_hr and p_start < v_today + v_type.notice_days then
    raise exception '% needs % days'' notice. Talk to your supervisor or HR.', v_type.name, v_type.notice_days using errcode = '22023';
  end if;
  if exists (
    select 1 from public.forge_hr_leave_requests
    where personnel_id = p_personnel and status in ('pending', 'approved') and start_on <= p_end and end_on >= p_start
      and (partial_hours is null or p_partial is null)
  ) then
    raise exception 'There is already time off on some of those days.' using errcode = '23505';
  end if;

  v_hours := public.forge_hr_scheduled_hours(p_org, p_personnel, p_start, p_end);
  if v_hours <= 0 then
    raise exception 'Those days are already days off or holidays.' using errcode = '22023';
  end if;
  if p_partial is not null then
    if p_start <> p_end or p_partial <= 0 or p_partial > v_hours then
      raise exception 'Part of a day must be one day and no more than % hours.', trim_scale(v_hours) using errcode = '22023';
    end if;
    v_hours := p_partial;
  end if;

  if v_type.tracks_balance and not v_type.allow_negative and not (p_by_hr and p_override) then
    v_available := public.forge_hr_available_on(p_personnel, p_type, p_start);
    if v_hours > v_available then
      raise exception 'This takes % hours of %, and % are available.', trim_scale(v_hours), v_type.name, trim_scale(greatest(v_available, 0)) using errcode = '22023';
    end if;
  end if;

  insert into public.forge_hr_leave_requests (organization_id, personnel_id, leave_type_id, start_on, end_on, partial_hours, total_hours, note, requested_by)
  values (p_org, p_personnel, p_type, p_start, p_end, p_partial, v_hours, nullif(btrim(coalesce(p_note, '')), ''), p_actor)
  returning id into v_id;
  return v_id;
end;
$$;

create or replace function public.forge_hr_decide_leave(p_org uuid, p_actor uuid, p_request uuid, p_approve boolean, p_note text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_request public.forge_hr_leave_requests%rowtype;
  v_tracks boolean;
begin
  select * into v_request from public.forge_hr_leave_requests where id = p_request and organization_id = p_org for update;
  if v_request.id is null then
    raise exception 'Request not found.' using errcode = 'P0002';
  end if;
  if v_request.status <> 'pending' then
    raise exception 'This request has already been decided.' using errcode = '23514';
  end if;
  if p_actor is null or public.forge_hr_is_self(p_actor, v_request.personnel_id) then
    raise exception 'You can''t decide your own time off.' using errcode = '42501';
  end if;
  if not p_approve and length(btrim(coalesce(p_note, ''))) = 0 then
    raise exception 'Tell the employee why it was denied.' using errcode = '22023';
  end if;
  update public.forge_hr_leave_requests
  set status = case when p_approve then 'approved' else 'denied' end, decided_by = p_actor, decided_at = now(), decision_note = nullif(btrim(coalesce(p_note, '')), '')
  where id = p_request;
  select tracks_balance into v_tracks from public.forge_hr_leave_types where id = v_request.leave_type_id;
  if p_approve and v_tracks then
    insert into public.forge_hr_leave_ledger (organization_id, personnel_id, leave_type_id, entry_on, hours, kind, request_id, created_by)
    values (p_org, v_request.personnel_id, v_request.leave_type_id, v_request.start_on, -v_request.total_hours, 'used', p_request, p_actor);
  end if;
end;
$$;

create or replace function public.forge_hr_cancel_leave(p_org uuid, p_actor uuid, p_request uuid, p_by_hr boolean)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_request public.forge_hr_leave_requests%rowtype;
begin
  select * into v_request from public.forge_hr_leave_requests where id = p_request and organization_id = p_org for update;
  if v_request.id is null or v_request.status not in ('pending', 'approved') then
    raise exception 'Only waiting or approved time off can be canceled.' using errcode = '23514';
  end if;
  if not p_by_hr and v_request.start_on <= public.forge_hr_today(p_org) and v_request.status = 'approved' then
    raise exception 'This time off has started. Ask HR to change it.' using errcode = '23514';
  end if;
  if v_request.status = 'approved' and exists (
    select 1 from public.forge_hr_payroll_runs
    where organization_id = p_org and status = 'locked' and period_start <= v_request.end_on and period_end >= v_request.start_on
  ) then
    raise exception 'This time off is in a locked payroll run. Correct the balance with an adjustment instead.' using errcode = '23514';
  end if;
  update public.forge_hr_leave_requests set status = 'canceled', canceled_by = p_actor, canceled_at = now() where id = p_request;
  if v_request.status = 'approved' and exists (select 1 from public.forge_hr_leave_ledger where request_id = p_request and kind = 'used') then
    insert into public.forge_hr_leave_ledger (organization_id, personnel_id, leave_type_id, entry_on, hours, kind, request_id, created_by)
    values (p_org, v_request.personnel_id, v_request.leave_type_id, v_request.start_on, v_request.total_hours, 'returned', p_request, p_actor);
  end if;
end;
$$;

/** Adds time earned that hasn't been added yet. Safe to run any number of times: each period is entered once. */
create or replace function public.forge_hr_run_accruals(p_org uuid)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_today date := public.forge_hr_today(p_org);
  v_year integer := extract(year from v_today)::integer;
  v_jan date := make_date(v_year, 1, 1);
  v_row record;
  v_month date;
  v_from date;
  v_hours numeric;
  v_balance numeric;
  v_count integer := 0;
begin
  perform pg_advisory_xact_lock(hashtextextended('hr-accrual:' || p_org::text, 0));
  for v_row in
    select p.id as personnel_id, p.hire_date, t.id as type_id, t.accrual, t.accrual_start_on, t.waiting_days, t.max_balance, t.carryover_max
    from public.forge_personnel p
    join public.forge_hr_leave_types t on t.organization_id = p.organization_id and t.archived_at is null and t.accrual <> 'none' and t.tracks_balance
    where p.organization_id = p_org and p.archived_at is null and p.hire_date is not null and p.employment_status in ('active', 'leave')
      and coalesce(p.employment_type, 'full_time') = any (t.employment_types)
  loop
    -- What can't be carried into the new year.
    if v_row.carryover_max is not null and v_jan > v_row.accrual_start_on
      and not exists (select 1 from public.forge_hr_leave_ledger where personnel_id = v_row.personnel_id and leave_type_id = v_row.type_id and period_key = 'carry-' || v_year) then
      select coalesce(sum(hours), 0) into v_balance from public.forge_hr_leave_ledger
      where personnel_id = v_row.personnel_id and leave_type_id = v_row.type_id and entry_on < v_jan;
      insert into public.forge_hr_leave_ledger (organization_id, personnel_id, leave_type_id, entry_on, hours, kind, period_key, note)
      values (p_org, v_row.personnel_id, v_row.type_id, v_jan, least(0, v_row.carryover_max - v_balance), 'carryover_loss', 'carry-' || v_year, 'Over the yearly carryover limit');
    end if;

    v_from := greatest(v_row.hire_date + v_row.waiting_days, v_row.accrual_start_on);
    if v_row.accrual = 'yearly' then
      v_month := greatest(v_jan, v_row.hire_date + v_row.waiting_days);
      if v_month <= v_today and v_month >= v_row.accrual_start_on
        and not exists (select 1 from public.forge_hr_leave_ledger where personnel_id = v_row.personnel_id and leave_type_id = v_row.type_id and period_key = v_year::text) then
        v_hours := public.forge_hr_annual_hours(v_row.personnel_id, v_row.type_id, v_month);
        -- A partial first year earns the months that are left.
        v_hours := round(v_hours * (13 - extract(month from v_month)) / 12, 2);
        select coalesce(sum(hours), 0) into v_balance from public.forge_hr_leave_ledger where personnel_id = v_row.personnel_id and leave_type_id = v_row.type_id and entry_on <= v_month;
        insert into public.forge_hr_leave_ledger (organization_id, personnel_id, leave_type_id, entry_on, hours, kind, period_key)
        values (p_org, v_row.personnel_id, v_row.type_id, v_month, least(v_hours, greatest(0, coalesce(v_row.max_balance, 'infinity'::numeric) - v_balance)), 'accrual', v_year::text);
        v_count := v_count + 1;
      end if;
    else
      for v_month in
        select d::date from generate_series(date_trunc('month', greatest(v_from, v_jan)::timestamp), date_trunc('month', v_today::timestamp), interval '1 month') d
        where d::date >= v_from
      loop
        if not exists (select 1 from public.forge_hr_leave_ledger where personnel_id = v_row.personnel_id and leave_type_id = v_row.type_id and period_key = to_char(v_month, 'YYYY-MM')) then
          -- Twelve months add up to the year exactly: 3.33 and 3.34, not twelve times 3.33.
          v_hours := public.forge_hr_annual_hours(v_row.personnel_id, v_row.type_id, v_month);
          v_hours := round(v_hours * extract(month from v_month) / 12, 2) - round(v_hours * (extract(month from v_month) - 1) / 12, 2);
          select coalesce(sum(hours), 0) into v_balance from public.forge_hr_leave_ledger where personnel_id = v_row.personnel_id and leave_type_id = v_row.type_id and entry_on <= v_month;
          insert into public.forge_hr_leave_ledger (organization_id, personnel_id, leave_type_id, entry_on, hours, kind, period_key)
          values (p_org, v_row.personnel_id, v_row.type_id, v_month, least(v_hours, greatest(0, coalesce(v_row.max_balance, 'infinity'::numeric) - v_balance)), 'accrual', to_char(v_month, 'YYYY-MM'));
          v_count := v_count + 1;
        end if;
      end loop;
    end if;
  end loop;
  return v_count;
end;
$$;

-- ---------------------------------------------------------------------------
-- Onboarding and offboarding workflow
-- ---------------------------------------------------------------------------

/** Completes document and training steps once Document Control or Training shows them done, then finished onboardings. */
create or replace function public.forge_hr_sync_steps(p_org uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.forge_hr_journey_steps s
  set status = 'done', done_at = now(), done_on = found.day
  from (
    select st.id, min(a.acknowledged_at)::date as day
    from public.forge_hr_journey_steps st
    join public.forge_hr_journeys j on j.id = st.journey_id and j.status = 'active'
    join public.forge_personnel p on p.id = j.personnel_id
    join public.forge_documents d on d.id = st.document_id
    join public.forge_document_acknowledgments a on a.version_id = d.current_version_id and (a.personnel_id = p.id or a.user_id = p.auth_user_id)
    where st.organization_id = p_org and st.status = 'open' and st.step_kind = 'document'
    group by st.id
  ) found
  where s.id = found.id;

  update public.forge_hr_journey_steps s
  set status = 'done', done_at = now(), done_on = found.day
  from (
    select st.id, max(c.completed_at)::date as day
    from public.forge_hr_journey_steps st
    join public.forge_hr_journeys j on j.id = st.journey_id and j.status = 'active'
    join public.forge_training_completions c on c.course_id = st.course_id and c.personnel_id = j.personnel_id
    where st.organization_id = p_org and st.status = 'open' and st.step_kind = 'training'
      and c.result <> 'failed' and c.approval_status <> 'rejected' and c.archived_at is null and (c.expires_at is null or c.expires_at >= current_date)
    group by st.id
  ) found
  where s.id = found.id;

  update public.forge_hr_journeys j
  set status = 'complete', completed_at = now()
  where j.organization_id = p_org and j.status = 'active' and j.kind = 'onboarding'
    and not exists (select 1 from public.forge_hr_journey_steps where journey_id = j.id and status = 'open');
end;
$$;

create or replace function public.forge_hr_start_journey(
  p_org uuid, p_actor uuid, p_personnel uuid, p_checklist uuid, p_anchor date, p_separation_type text default null, p_reason text default null, p_rehire boolean default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_list public.forge_hr_checklists%rowtype;
  v_id uuid;
begin
  select * into v_list from public.forge_hr_checklists where id = p_checklist and organization_id = p_org and archived_at is null;
  if v_list.id is null then
    raise exception 'Choose a checklist.' using errcode = '22023';
  end if;
  if p_anchor is null then
    raise exception 'Enter the date.' using errcode = '22023';
  end if;
  if exists (select 1 from public.forge_hr_journeys where personnel_id = p_personnel and kind = v_list.kind and status = 'active') then
    raise exception 'This person already has one in progress.' using errcode = '23505';
  end if;
  insert into public.forge_hr_journeys (organization_id, personnel_id, checklist_id, kind, name, anchor_on, separation_type, separation_reason, rehire_eligible, created_by)
  values (p_org, p_personnel, v_list.id, v_list.kind, v_list.name, p_anchor,
    case when v_list.kind = 'offboarding' then coalesce(p_separation_type, 'other') end, nullif(btrim(coalesce(p_reason, '')), ''), p_rehire, p_actor)
  returning id into v_id;

  insert into public.forge_hr_journey_steps (organization_id, journey_id, title, detail, step_kind, owner, due_on, profile_field, document_id, course_id, upload_category, sort_order)
  select p_org, v_id, title, detail, step_kind, owner, p_anchor + due_days, profile_field, document_id, course_id, upload_category, sort_order
  from public.forge_hr_checklist_items where checklist_id = v_list.id;

  -- Courses become real training assignments, unless one is already open.
  insert into public.forge_training_assignments (organization_id, course_id, personnel_id, due_date, assigned_by, notes)
  select distinct on (i.course_id) p_org, i.course_id, p_personnel, p_anchor + i.due_days, p_actor, v_list.name
  from public.forge_hr_checklist_items i
  where i.checklist_id = v_list.id and i.step_kind = 'training' and i.course_id is not null
    and not exists (select 1 from public.forge_training_assignments a where a.personnel_id = p_personnel and a.course_id = i.course_id and a.status in ('assigned', 'in_progress', 'overdue'))
    and not exists (select 1 from public.forge_training_completions c where c.personnel_id = p_personnel and c.course_id = i.course_id and c.result <> 'failed' and c.approval_status <> 'rejected' and c.archived_at is null and (c.expires_at is null or c.expires_at >= current_date))
  order by i.course_id, i.due_days;

  perform public.forge_hr_sync_steps(p_org);
  return v_id;
end;
$$;

create or replace function public.forge_hr_finish_step(p_org uuid, p_actor uuid, p_step uuid, p_status text, p_done_on date, p_note text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_step public.forge_hr_journey_steps%rowtype;
  v_personnel uuid;
begin
  select s.* into v_step from public.forge_hr_journey_steps s join public.forge_hr_journeys j on j.id = s.journey_id
  where s.id = p_step and s.organization_id = p_org and j.status = 'active' for update of s;
  if v_step.id is null then
    raise exception 'That step is no longer open.' using errcode = 'P0002';
  end if;
  if p_status not in ('open', 'done', 'skipped') then
    raise exception 'Unknown step status.' using errcode = '22023';
  end if;
  if p_status = 'skipped' and length(btrim(coalesce(p_note, ''))) = 0 then
    raise exception 'Enter why this step is skipped.' using errcode = '22023';
  end if;
  if p_done_on > public.forge_hr_today(p_org) then
    raise exception 'The date can''t be in the future.' using errcode = '22023';
  end if;
  select personnel_id into v_personnel from public.forge_hr_journeys where id = v_step.journey_id;
  update public.forge_hr_journey_steps
  set status = p_status, done_at = case when p_status = 'open' then null else now() end, done_by = case when p_status = 'open' then null else p_actor end,
      done_on = case when p_status = 'done' then coalesce(p_done_on, public.forge_hr_today(p_org)) end, note = nullif(btrim(coalesce(p_note, '')), '')
  where id = p_step;

  -- A form step stamps its date on the employee's HR profile.
  if v_step.profile_field is not null and p_status in ('done', 'open') then
    insert into public.forge_hr_profiles (personnel_id, organization_id) values (v_personnel, p_org) on conflict (personnel_id) do nothing;
    execute format('update public.forge_hr_profiles set %I = $1, updated_by = $2 where personnel_id = $3', v_step.profile_field)
      using case when p_status = 'done' then coalesce(p_done_on, public.forge_hr_today(p_org)) end, p_actor, v_personnel;
  end if;
  perform public.forge_hr_sync_steps(p_org);
end;
$$;

/** Ends employment once the offboarding steps are finished and the last day has come. */
create or replace function public.forge_hr_finish_separation(p_org uuid, p_actor uuid, p_journey uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_journey public.forge_hr_journeys%rowtype;
begin
  select * into v_journey from public.forge_hr_journeys where id = p_journey and organization_id = p_org and kind = 'offboarding' and status = 'active' for update;
  if v_journey.id is null then
    raise exception 'This offboarding is not open.' using errcode = 'P0002';
  end if;
  if public.forge_hr_is_self(p_actor, v_journey.personnel_id) then
    raise exception 'Someone else has to finish your own offboarding.' using errcode = '42501';
  end if;
  if v_journey.anchor_on > public.forge_hr_today(p_org) then
    raise exception 'The last day hasn''t come yet.' using errcode = '23514';
  end if;
  if exists (select 1 from public.forge_hr_journey_steps where journey_id = p_journey and status = 'open') then
    raise exception 'Finish or skip every step first.' using errcode = '23514';
  end if;
  update public.forge_personnel set employment_status = 'terminated', termination_date = v_journey.anchor_on, updated_by = p_actor where id = v_journey.personnel_id;
  update public.forge_hr_enrollments set end_on = greatest(start_on, v_journey.anchor_on) where personnel_id = v_journey.personnel_id and end_on is null;
  update public.forge_hr_journeys set status = 'complete', completed_at = now() where id = p_journey;
end;
$$;

-- ---------------------------------------------------------------------------
-- Hiring workflow
-- ---------------------------------------------------------------------------

/** Turns an applicant with an accepted offer into an employee: personnel file, starting pay and onboarding. */
create or replace function public.forge_hr_hire(p_org uuid, p_actor uuid, p_applicant uuid, p_employee_number text, p_checklist uuid)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_app public.forge_hr_applicants%rowtype;
  v_job public.forge_hr_jobs%rowtype;
  v_personnel uuid;
begin
  select * into v_app from public.forge_hr_applicants where id = p_applicant and organization_id = p_org for update;
  if v_app.id is null or v_app.stage <> 'offer' or v_app.offer_status is distinct from 'accepted' then
    raise exception 'Record an accepted offer first.' using errcode = '23514';
  end if;
  select * into v_job from public.forge_hr_jobs where id = v_app.job_id for update;

  insert into public.forge_personnel (organization_id, first_name, last_name, employee_number, employment_status, employment_type, job_title, email, phone,
    hire_date, location_id, department_id, position_id, supervisor_personnel_id, created_by, updated_by)
  values (p_org, btrim(v_app.first_name), btrim(v_app.last_name), nullif(btrim(coalesce(p_employee_number, '')), ''), 'active', v_job.employment_type, v_job.title,
    v_app.email, v_app.phone, v_app.offer_start_on, v_job.location_id, v_job.department_id, v_job.position_id, v_job.hiring_manager_id, p_actor, p_actor)
  returning id into v_personnel;

  insert into public.forge_hr_pay (organization_id, personnel_id, effective_on, pay_type, rate, overtime_eligible, reason, note, created_by)
  values (p_org, v_personnel, v_app.offer_start_on, v_app.offer_pay_type, v_app.offer_rate, v_app.offer_pay_type = 'hourly', 'hire', 'From offer, ' || v_job.job_number, p_actor);

  update public.forge_hr_applicants set stage = 'hired', stage_at = now(), personnel_id = v_personnel where id = p_applicant;
  insert into public.forge_hr_applicant_events (organization_id, applicant_id, kind, body, created_by) values (p_org, p_applicant, 'stage', 'Hired', p_actor);
  if (select count(*) from public.forge_hr_applicants where job_id = v_job.id and stage = 'hired') >= v_job.openings then
    update public.forge_hr_jobs set status = 'filled', closed_on = public.forge_hr_today(p_org) where id = v_job.id;
  end if;
  if p_checklist is not null then
    perform public.forge_hr_start_journey(p_org, p_actor, v_personnel, p_checklist, v_app.offer_start_on);
  end if;
  return v_personnel;
end;
$$;

-- ---------------------------------------------------------------------------
-- Payroll export
-- ---------------------------------------------------------------------------

/** Fills a draft run: scheduled hours less time off, holidays, approved time off by kind, pay on file and benefit deductions. */
create or replace function public.forge_hr_payroll_fill(p_org uuid, p_run uuid)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_run public.forge_hr_payroll_runs%rowtype;
  v_count integer;
begin
  select * into v_run from public.forge_hr_payroll_runs where id = p_run and organization_id = p_org for update;
  if v_run.id is null or v_run.status <> 'draft' then
    raise exception 'Only a draft run can be filled.' using errcode = '23514';
  end if;
  delete from public.forge_hr_payroll_lines where run_id = p_run;

  insert into public.forge_hr_payroll_lines (organization_id, run_id, personnel_id, employee_number, employee_name, pay_type, rate, overtime_eligible,
    regular_hours, holiday_hours, leave, deductions, flags)
  select p_org, p_run, e.id, e.employee_number, e.last_name || ', ' || e.first_name, pay.pay_type, pay.rate, coalesce(pay.overtime_eligible, true),
    greatest(0, public.forge_hr_scheduled_hours(p_org, e.id, e.from_on, e.to_on) - coalesce(l.hours, 0) - coalesce(away.hours, 0)),
    case when coalesce(e.employment_type, 'full_time') = 'full_time' and away.hours is null then coalesce(h.hours, 0) else 0 end,
    coalesce(l.items, '[]'::jsonb), coalesce(d.items, '[]'::jsonb),
    array_remove(array[
      case when pay.rate is null then 'no_pay' end,
      case when e.hire_date between v_run.period_start and v_run.period_end then 'new_hire' end,
      case when e.termination_date between v_run.period_start and v_run.period_end then 'leaving' end,
      case when pay.effective_on > v_run.period_start and pay.reason <> 'hire' then 'pay_change' end,
      case when away.hours is not null then 'on_leave' end
    ], null)
  from (
    select p.*, greatest(v_run.period_start, coalesce(p.hire_date, v_run.period_start)) as from_on, least(v_run.period_end, coalesce(p.termination_date, v_run.period_end)) as to_on
    from public.forge_personnel p
    where p.organization_id = p_org and p.archived_at is null and coalesce(p.employment_type, 'full_time') <> 'contractor'
      and coalesce(p.hire_date, v_run.period_start) <= v_run.period_end
      and (p.employment_status in ('active', 'leave') or p.termination_date >= v_run.period_start)
  ) e
  left join lateral (
    select * from public.forge_hr_pay where personnel_id = e.id and voided_at is null and effective_on <= v_run.period_end order by effective_on desc limit 1
  ) pay on true
  left join lateral (
    select sum(x.hours) as hours, jsonb_agg(jsonb_build_object('code', x.code, 'name', x.name, 'paid', x.is_paid, 'hours', x.hours) order by x.name) filter (where x.hours > 0) as items
    from (
      select t.name, t.is_paid, coalesce(nullif(t.payroll_code, ''), upper(left(regexp_replace(t.name, '[^a-zA-Z]', '', 'g'), 4))) as code,
        sum(coalesce(r.partial_hours, public.forge_hr_scheduled_hours(p_org, e.id, greatest(r.start_on, e.from_on), least(r.end_on, e.to_on)))) as hours
      from public.forge_hr_leave_requests r join public.forge_hr_leave_types t on t.id = r.leave_type_id
      where r.personnel_id = e.id and r.status = 'approved' and r.start_on <= e.to_on and r.end_on >= e.from_on
      group by t.id, t.name, t.is_paid, t.payroll_code
    ) x
  ) l on true
  left join lateral (
    -- Days on a continuous leave of absence that aren't already covered by approved time off.
    select nullif(sum(greatest(0, public.forge_hr_scheduled_hours(p_org, e.id, day::date, day::date))), 0) as hours
    from generate_series(e.from_on::timestamp, e.to_on::timestamp, interval '1 day') day
    where exists (
      select 1 from public.forge_hr_absences a
      where a.personnel_id = e.id and a.status <> 'canceled' and a.schedule = 'continuous' and day::date >= a.start_on and day::date < coalesce(a.returned_on, 'infinity'::date)
    ) and not exists (
      select 1 from public.forge_hr_leave_requests r where r.personnel_id = e.id and r.status = 'approved' and day::date between r.start_on and r.end_on
    )
  ) away on true
  left join lateral (
    select sum(hol.hours) as hours from public.forge_hr_holidays hol
    where hol.organization_id = p_org and hol.holiday_on between e.from_on and e.to_on and (hol.location_id is null or hol.location_id = e.location_id)
  ) h on true
  left join lateral (
    select jsonb_agg(jsonb_build_object('code', coalesce(nullif(pl.payroll_code, ''), upper(left(pl.kind, 4))), 'name', pl.name, 'amount', en.employee_cost) order by pl.name) as items
    from public.forge_hr_enrollments en join public.forge_hr_benefit_plans pl on pl.id = en.plan_id
    where en.personnel_id = e.id and en.coverage <> 'waived' and en.employee_cost > 0 and en.start_on <= v_run.period_end and (en.end_on is null or en.end_on >= v_run.period_start)
  ) d on true;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

create or replace function public.forge_hr_payroll_start(p_org uuid, p_actor uuid, p_start date, p_end date, p_pay_on date)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
begin
  if exists (select 1 from public.forge_hr_payroll_runs where organization_id = p_org and status <> 'voided' and period_start <= p_end and period_end >= p_start) then
    raise exception 'Another payroll run already covers some of those days.' using errcode = '23505';
  end if;
  insert into public.forge_hr_payroll_runs (organization_id, run_number, period_start, period_end, pay_on, created_by)
  values (p_org, public.forge_hr_next_number(p_org, 'PAY'), p_start, p_end, p_pay_on, p_actor)
  returning id into v_id;
  perform public.forge_hr_payroll_fill(p_org, v_id);
  return v_id;
end;
$$;

create or replace function public.forge_hr_payroll_lock(p_org uuid, p_actor uuid, p_run uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_missing integer;
begin
  perform 1 from public.forge_hr_payroll_runs where id = p_run and organization_id = p_org and status = 'draft' for update;
  if not found then
    raise exception 'This run is not a draft.' using errcode = '23514';
  end if;
  select count(*) into v_missing from public.forge_hr_payroll_lines where run_id = p_run and rate is null and regular_hours + overtime_hours + holiday_hours > 0;
  if v_missing > 0 then
    raise exception '% people have hours but no pay on file. Add their pay, then refresh the run.', v_missing using errcode = '23514';
  end if;
  update public.forge_hr_payroll_runs set status = 'locked', locked_at = now(), locked_by = p_actor where id = p_run;
end;
$$;

-- ---------------------------------------------------------------------------
-- Starting setup for a company (made the first time HR is opened; everything can be changed)
-- ---------------------------------------------------------------------------

create or replace function public.forge_hr_ensure_defaults(p_org uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_today date := public.forge_hr_today(p_org);
  v_next_year date := make_date(extract(year from v_today)::integer + 1, 1, 1);
  v_id uuid;
begin
  insert into public.forge_hr_settings (organization_id, pay_period_start) values (p_org, v_today - extract(dow from v_today)::integer)
  on conflict (organization_id) do nothing;
  if not found then
    return;
  end if;

  -- Earned time starts next January 1; balances until then are entered on the Balances page.
  insert into public.forge_hr_leave_types (organization_id, name, color, is_paid, tracks_balance, accrual, accrual_start_on, waiting_days, employment_types, max_balance, carryover_max, notice_days, payroll_code, sort_order)
  values (p_org, 'Vacation', 'violet', true, true, 'yearly', v_next_year, 90, '{full_time}', null, 40, 7, 'VAC', 10) returning id into v_id;
  insert into public.forge_hr_leave_tiers (organization_id, leave_type_id, min_years, hours_per_year) values (p_org, v_id, 0, 40), (p_org, v_id, 2, 80), (p_org, v_id, 10, 120);
  insert into public.forge_hr_leave_types (organization_id, name, color, is_paid, tracks_balance, accrual, accrual_start_on, employment_types, max_balance, carryover_max, payroll_code, sort_order)
  values (p_org, 'Sick', 'blue', true, true, 'monthly', v_next_year, '{full_time,part_time}', 80, 40, 'SICK', 20) returning id into v_id;
  insert into public.forge_hr_leave_tiers (organization_id, leave_type_id, min_years, hours_per_year) values (p_org, v_id, 0, 40);
  insert into public.forge_hr_leave_types (organization_id, name, color, is_paid, tracks_balance, is_protected, payroll_code, sort_order) values
    (p_org, 'Bereavement', 'slate', true, false, false, 'BER', 30),
    (p_org, 'Jury duty', 'green', true, false, true, 'JURY', 40),
    (p_org, 'Military', 'green', false, false, true, 'MIL', 50),
    (p_org, 'FMLA', 'amber', false, false, true, 'FMLA', 60),
    (p_org, 'Unpaid time off', 'slate', false, false, false, 'LWOP', 70);

  insert into public.forge_hr_checklists (organization_id, kind, name, description, is_default)
  values (p_org, 'onboarding', 'New employee', 'Hiring paperwork, first-day safety and the first 90 days.', true) returning id into v_id;
  insert into public.forge_hr_checklist_items (organization_id, checklist_id, title, detail, step_kind, owner, due_days, profile_field, upload_category, sort_order) values
    (p_org, v_id, 'Form I-9, Section 1', 'The employee completes this no later than the first day of work.', 'form', 'hr', 0, 'i9_section1_on', null, 10),
    (p_org, v_id, 'Form I-9, Section 2', 'Look at the original documents within three business days of the first day of work.', 'form', 'hr', 3, 'i9_section2_on', null, 20),
    (p_org, v_id, 'Form W-4', 'Federal tax withholding.', 'form', 'hr', 0, 'w4_on', null, 30),
    (p_org, v_id, 'State tax withholding form', 'Use the form for the state the employee works in.', 'form', 'hr', 0, 'state_tax_on', null, 40),
    (p_org, v_id, 'Direct deposit set up with payroll', 'Give bank details straight to payroll. Don''t store them here.', 'form', 'hr', 5, 'direct_deposit_on', null, 50),
    (p_org, v_id, 'New hire reported to the state', 'Federal law allows up to 20 days. Some states allow less.', 'form', 'hr', 15, 'new_hire_reported_on', null, 60),
    (p_org, v_id, 'Emergency contacts on file', 'Add them on the personnel file.', 'task', 'hr', 0, null, null, 70),
    (p_org, v_id, 'Upload licenses and certifications', 'Driver''s license, forklift card or other credentials for the job.', 'upload', 'employee', 5, null, 'license', 80),
    (p_org, v_id, 'Read the employee handbook', 'Link the handbook from Document Control to collect a signature here.', 'task', 'employee', 5, null, null, 90),
    (p_org, v_id, 'Safety orientation and emergency exits', 'Walk the work area, exits, muster point, eyewash and first aid.', 'task', 'supervisor', 0, null, null, 100),
    (p_org, v_id, 'Issue PPE', 'Record it in Safety Supplies so it shows on the personnel file.', 'equipment', 'supervisor', 0, null, null, 110),
    (p_org, v_id, 'One-week check-in', null, 'task', 'supervisor', 7, null, null, 120),
    (p_org, v_id, '30-day check-in', null, 'task', 'supervisor', 30, null, null, 130),
    (p_org, v_id, '90-day review', 'Start it under Reviews.', 'task', 'supervisor', 90, null, null, 140);

  insert into public.forge_hr_checklists (organization_id, kind, name, description, is_default)
  values (p_org, 'offboarding', 'Leaving the company', 'Company property, access, final pay and benefits.', true) returning id into v_id;
  insert into public.forge_hr_checklist_items (organization_id, checklist_id, title, detail, step_kind, owner, due_days, sort_order) values
    (p_org, v_id, 'Exit interview', null, 'task', 'hr', -1, 10),
    (p_org, v_id, 'Collect PPE, tools and issued equipment', 'Return each item in Safety Supplies or Assets.', 'equipment', 'supervisor', 0, 20),
    (p_org, v_id, 'Collect keys, badge and lockout locks', null, 'task', 'supervisor', 0, 30),
    (p_org, v_id, 'Turn off sign-ins', 'Remove Forge access and any company accounts.', 'task', 'hr', 0, 40),
    (p_org, v_id, 'Final pay sent to payroll', 'Deadlines depend on the state and on who ended the employment.', 'task', 'hr', 0, 50),
    (p_org, v_id, 'Benefits continuation (COBRA) notice', 'If the company''s health plan is covered by COBRA or a state continuation law.', 'task', 'hr', 14, 60);

  insert into public.forge_hr_review_templates (organization_id, name, self_review, questions) values
    (p_org, 'Annual review', true, '[
      {"key":"safety","prompt":"Safety","help":"Follows procedures, wears PPE, reports hazards and near misses.","kind":"rating"},
      {"key":"quality","prompt":"Quality of work","help":"Accurate, complete and to standard.","kind":"rating"},
      {"key":"dependability","prompt":"Dependability","help":"On time, prepared and follows through.","kind":"rating"},
      {"key":"teamwork","prompt":"Teamwork","help":"Works well with others and shares what they know.","kind":"rating"},
      {"key":"knowledge","prompt":"Job knowledge","help":"Knows the equipment, the process and the job.","kind":"rating"},
      {"key":"strengths","prompt":"What went well this year?","kind":"text"},
      {"key":"growth","prompt":"What should improve or be learned next?","kind":"text"}]'::jsonb),
    (p_org, '90-day review', false, '[
      {"key":"safety","prompt":"Safety","help":"Follows procedures, wears PPE, reports hazards.","kind":"rating"},
      {"key":"learning","prompt":"Learning the job","help":"Picking up the work at the expected pace.","kind":"rating"},
      {"key":"dependability","prompt":"Attendance and dependability","kind":"rating"},
      {"key":"support","prompt":"What support or training is needed?","kind":"text"}]'::jsonb);
end;
$$;

-- ---------------------------------------------------------------------------
-- Access: the server only
-- ---------------------------------------------------------------------------

do $$
declare
  r record;
begin
  for r in select c.oid::regclass as rel from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.oid = (select relnamespace from pg_class where oid = 'public.forge_personnel'::regclass) and c.relkind = 'r' and c.relname like 'forge\_hr\_%'
  loop
    execute format('alter table %s enable row level security', r.rel);
    execute format('revoke all on %s from anon, authenticated', r.rel);
    execute format('grant all on %s to service_role', r.rel);
  end loop;
  for r in select p.oid::regprocedure as fn from pg_proc p
    where p.pronamespace = (select relnamespace from pg_class where oid = 'public.forge_personnel'::regclass) and p.proname like 'forge\_hr\_%'
  loop
    execute format('revoke all on function %s from public, anon, authenticated', r.fn);
    execute format('grant execute on function %s to service_role', r.fn);
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------
-- Permissions, roles and menu
-- ---------------------------------------------------------------------------

insert into public.forge_permission_registry
  (permission_key, feature_key, name, description, permission_group, action, tenant_assignable, tenant_can_scope, default_scope, is_sensitive, requires_confirmation, audit_use, danger_level, sort_order)
values
  ('hr.self', 'human_resources', 'Use My HR', 'Ask for time off, sign reviews, finish onboarding steps, see your own pay and files, and contact HR.', 'Human Resources', 'self', true, false, 'own', true, false, false, 'normal', 10),
  ('hr.team', 'human_resources', 'Use My Team', 'For people who report to you: approve time off, write reviews, set goals and finish onboarding steps.', 'Human Resources', 'team', true, false, 'assigned', true, false, true, 'normal', 20),
  ('hr.view', 'human_resources', 'Open Human Resources', 'Open the HR area and see employees, onboarding, and who is out.', 'Human Resources', 'view', true, true, 'organization', true, false, false, 'sensitive', 30),
  ('hr.manage', 'human_resources', 'Manage HR Records', 'Run onboarding and offboarding, keep HR files, and (company-wide) change HR settings.', 'Human Resources', 'manage', true, true, 'organization', true, false, true, 'sensitive', 40),
  ('hr.time_off', 'human_resources', 'Manage Time Off and Attendance', 'Decide time off, adjust balances, track leaves of absence and record attendance.', 'Human Resources', 'time_off', true, true, 'organization', true, false, true, 'sensitive', 50),
  ('hr.hiring', 'human_resources', 'Manage Hiring', 'Post jobs, move applicants, record offers (including pay) and hire.', 'Human Resources', 'hiring', true, true, 'organization', true, false, true, 'sensitive', 60),
  ('hr.performance', 'human_resources', 'Manage Reviews and Goals', 'Start review cycles and see everyone''s reviews and goals.', 'Human Resources', 'performance', true, true, 'organization', true, false, true, 'sensitive', 70),
  ('hr.cases', 'human_resources', 'Work HR Cases', 'See and work employee relations cases. A case about the person themselves is never shown to them.', 'Human Resources', 'cases', true, true, 'organization', true, true, true, 'critical', 80),
  ('hr.pay.view', 'human_resources', 'See Pay and Benefits', 'See pay history, benefits and payroll runs.', 'Human Resources', 'pay_view', true, true, 'organization', true, true, true, 'critical', 90),
  ('hr.pay.manage', 'human_resources', 'Manage Pay, Benefits and Payroll', 'Change pay, manage benefits, and (company-wide) run and export payroll.', 'Human Resources', 'pay_manage', true, true, 'organization', true, true, true, 'critical', 100)
on conflict (permission_key) do update
set feature_key = excluded.feature_key, name = excluded.name, description = excluded.description, permission_group = excluded.permission_group,
    action = excluded.action, tenant_can_scope = excluded.tenant_can_scope, default_scope = excluded.default_scope,
    is_sensitive = excluded.is_sensitive, danger_level = excluded.danger_level, sort_order = excluded.sort_order, updated_at = now();

-- HR Manager is added to someone's other roles. Company administrators don't get cases, pay or benefits; the owner and HR do.
insert into public.forge_role_templates (template_key, name, description, sort_order)
values ('hr-manager', 'HR Manager', 'Runs Human Resources: hiring, onboarding, time off, reviews, cases, pay and benefits.', 45)
on conflict (template_key) do nothing;

create temporary table hr_grants on commit drop as
select * from (values
  ('read-only', 'hr.self', 'own'), ('standard-user', 'hr.self', 'own'), ('supervisor', 'hr.self', 'own'), ('safety-manager', 'hr.self', 'own'), ('company-admin', 'hr.self', 'own'),
  ('supervisor', 'hr.team', 'assigned'), ('safety-manager', 'hr.team', 'assigned'), ('company-admin', 'hr.team', 'assigned'),
  ('company-admin', 'hr.view', 'organization'), ('company-admin', 'hr.manage', 'organization'), ('company-admin', 'hr.time_off', 'organization'),
  ('company-admin', 'hr.hiring', 'organization'), ('company-admin', 'hr.performance', 'organization'),
  ('hr-manager', 'hr.self', 'own'), ('hr-manager', 'hr.team', 'assigned'), ('hr-manager', 'hr.view', 'organization'), ('hr-manager', 'hr.manage', 'organization'),
  ('hr-manager', 'hr.time_off', 'organization'), ('hr-manager', 'hr.hiring', 'organization'), ('hr-manager', 'hr.performance', 'organization'),
  ('hr-manager', 'hr.cases', 'organization'), ('hr-manager', 'hr.pay.view', 'organization'), ('hr-manager', 'hr.pay.manage', 'organization'),
  ('hr-manager', 'personnel.view', 'organization'), ('hr-manager', 'personnel.create', 'organization'), ('hr-manager', 'personnel.edit', 'organization'),
  ('hr-manager', 'personnel.view_sensitive', 'organization'), ('hr-manager', 'personnel.edit_sensitive', 'organization'),
  ('hr-manager', 'personnel.discipline.view', 'organization'), ('hr-manager', 'personnel.discipline.manage', 'organization')
) as v(template_key, permission_key, scope);

insert into public.forge_role_template_permissions (template_id, permission_id, allowed, scope)
select rt.id, p.id, true, g.scope
from hr_grants g
join public.forge_role_templates rt on rt.template_key = g.template_key
join public.forge_permission_registry p on p.permission_key = g.permission_key
on conflict (template_id, permission_id) do update set allowed = true, scope = excluded.scope;

/** The HR Manager role, the owner's cases and pay access, and location administrators' HR access, for a company. */
create or replace function public.forge_hr_company_roles(p_org uuid)
returns void
language sql
security definer
set search_path = public
as $$
  insert into public.forge_tenant_roles (organization_id, role_key, name, description, sort_order, is_system_role, is_active)
  values (p_org, 'hr-manager', 'HR Manager', 'Runs Human Resources. Give it to someone along with their other roles.', 45, true, true)
  on conflict do nothing;

  insert into public.forge_tenant_role_permissions (role_id, permission_id, allowed, scope)
  select r.id, rtp.permission_id, true, coalesce(rtp.scope, 'organization')
  from public.forge_tenant_roles r
  join public.forge_role_templates t on t.template_key = 'hr-manager'
  join public.forge_role_template_permissions rtp on rtp.template_id = t.id and rtp.allowed
  where r.organization_id = p_org and r.role_key = 'hr-manager'
  on conflict (role_id, permission_id) do nothing;

  insert into public.forge_tenant_role_permissions (role_id, permission_id, allowed, scope)
  select r.id, p.id, true, 'organization'
  from public.forge_tenant_roles r
  join public.forge_permission_registry p on p.permission_key in ('hr.cases', 'hr.pay.view', 'hr.pay.manage')
  where r.organization_id = p_org and r.role_key = 'company-owner'
  on conflict (role_id, permission_id) do nothing;

  -- Location administrators run HR at their own locations.
  insert into public.forge_tenant_role_permissions (role_id, permission_id, allowed, scope)
  select r.id, p.id, true, 'location'
  from public.forge_tenant_roles r
  join public.forge_permission_registry p on p.permission_key in ('hr.view', 'hr.manage', 'hr.time_off', 'hr.hiring')
  where r.organization_id = p_org and r.role_key = 'location-administrator'
  on conflict (role_id, permission_id) do nothing;
$$;

-- New companies get them when their owner role is made.
create or replace function public.forge_hr_new_company_roles()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.forge_hr_company_roles(new.organization_id);
  return null;
end;
$$;

drop trigger if exists forge_hr_new_company_roles on public.forge_tenant_roles;
create trigger forge_hr_new_company_roles after insert on public.forge_tenant_roles
  for each row when (new.role_key = 'company-owner') execute function public.forge_hr_new_company_roles();

revoke all on function public.forge_hr_company_roles(uuid) from public, anon, authenticated;
revoke all on function public.forge_hr_new_company_roles() from public, anon, authenticated;
grant execute on function public.forge_hr_company_roles(uuid) to service_role;

insert into public.forge_tenant_role_permissions (role_id, permission_id, allowed, scope)
select r.id, p.id, true, v.scope
from (values
  ('read-only', 'hr.self', 'own'), ('employee', 'hr.self', 'own'), ('supervisor', 'hr.self', 'own'), ('location-administrator', 'hr.self', 'own'),
  ('company-administrator', 'hr.self', 'own'), ('company-owner', 'hr.self', 'own'),
  ('supervisor', 'hr.team', 'assigned'), ('location-administrator', 'hr.team', 'assigned'), ('company-administrator', 'hr.team', 'assigned'), ('company-owner', 'hr.team', 'assigned'),
  ('company-administrator', 'hr.view', 'organization'), ('company-administrator', 'hr.manage', 'organization'), ('company-administrator', 'hr.time_off', 'organization'),
  ('company-administrator', 'hr.hiring', 'organization'), ('company-administrator', 'hr.performance', 'organization'),
  ('company-owner', 'hr.view', 'organization'), ('company-owner', 'hr.manage', 'organization'), ('company-owner', 'hr.time_off', 'organization'),
  ('company-owner', 'hr.hiring', 'organization'), ('company-owner', 'hr.performance', 'organization')
) as v(role_key, permission_key, scope)
join public.forge_tenant_roles r on r.role_key = v.role_key
join public.forge_permission_registry p on p.permission_key = v.permission_key
on conflict (role_id, permission_id) do update set allowed = true, scope = excluded.scope;

select public.forge_hr_company_roles(organization_id) from public.forge_tenant_roles where role_key = 'company-owner';

insert into public.forge_experience_elements
  (element_key, feature_id, element_type, name, default_label, default_description, route, component_key, category, sort_order, platform_enabled, protection_level, tenant_edit_mode, location_edit_mode, user_edit_mode, can_hide, can_rename, can_reorder, can_duplicate, can_delete, settings)
select v.element_key, f.id, 'menu', v.label, v.label, v.description, v.route, 'human_resources', 'People & Training', v.sort_order, true,
  'configurable', 'presentation', 'presentation', 'preference', true, true, true, false, false,
  jsonb_build_object('route_live', true, 'required_permission', v.permission)
from (values
  ('nav.hr', 'Human Resources', 'Hiring, onboarding, time off, reviews, cases, pay and benefits.', '/hr', 104, 'hr.view'),
  ('nav.my_team', 'My Team', 'Time off, reviews and onboarding for the people who report to you.', '/my-team', 105, 'hr.team'),
  ('nav.my_hr', 'My HR', 'Your time off, onboarding, reviews, files and pay.', '/my-hr', 106, 'hr.self')
) as v(element_key, label, description, route, sort_order, permission)
join public.forge_feature_registry f on f.feature_key = 'human_resources'
on conflict (element_key) do update
set feature_id = excluded.feature_id, route = excluded.route, category = excluded.category, default_description = excluded.default_description,
    sort_order = excluded.sort_order, settings = coalesce(public.forge_experience_elements.settings, '{}'::jsonb) || excluded.settings, updated_at = now();
