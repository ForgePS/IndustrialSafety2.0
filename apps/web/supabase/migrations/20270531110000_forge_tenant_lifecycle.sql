-- Forge Admin: company lifecycle (create, suspend, reactivate, archive, restore) and the delete safeguard.
--
-- Each change runs as the staff member (p_actor), who must be an active forge_owner or forge_creator
-- (deletion steps: forge_owner). Every change needs a reason and is written to forge_creator_audit_log,
-- which is both Forge's staff log and the company's activity log.
--
-- Members only reach companies whose status is 'active' (lib/forgeTenantCompanies.ts), so suspending or
-- archiving takes effect straight away. Nothing is deleted by either.
--
-- Deleting is the only step that removes data:
--   1. the company must be archived;
--   2. an export must have been recorded in the last 30 days (forge_tenant_record_export);
--   3. an owner asks; a 30-day cooling-off starts;
--   4. a different owner approves;
--   5. after the cooling-off, an owner runs it. The organization row is deleted and every company table
--      goes with it (their organization_id foreign keys cascade), in one transaction.
-- Restoring the company, or cancelling, stops it at any point before step 5.

alter table public.organizations
  add column if not exists previous_status text,
  add column if not exists status_reason text,
  add column if not exists status_changed_at timestamptz,
  add column if not exists status_changed_by uuid references auth.users(id) on delete set null;

-- One row per company. No foreign key to organizations: the row is kept after a deletion as the record.
create table if not exists public.forge_tenant_deletion_requests (
  organization_id uuid primary key,
  organization_name text not null,
  status text not null check (status in ('pending', 'approved', 'cancelled', 'deleted')),
  reason text not null,
  requested_by uuid references auth.users(id) on delete set null,
  requested_at timestamptz not null default now(),
  delete_after timestamptz not null,
  export_at timestamptz not null,
  approved_by uuid references auth.users(id) on delete set null,
  approved_at timestamptz,
  cancelled_by uuid references auth.users(id) on delete set null,
  cancelled_at timestamptz,
  cancel_reason text,
  deleted_by uuid references auth.users(id) on delete set null,
  deleted_at timestamptz,
  updated_at timestamptz not null default now()
);

alter table public.forge_tenant_deletion_requests enable row level security;
-- No policies: only the security definer functions below (and the service role) read or write it.
revoke all on public.forge_tenant_deletion_requests from anon, authenticated;

-- ------------------------------------------------------------------ helpers

create or replace function public.forge_tenant_staff_role(p_actor uuid)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select case platform_role when 'forge_owner' then 'owner' when 'forge_creator' then 'creator' end
  from public.forge_platform_users
  where user_id = p_actor and is_active = true and platform_role in ('forge_owner', 'forge_creator');
$$;

create or replace function public.forge_tenant_require_staff(p_actor uuid, p_owner_only boolean default false)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_role text := public.forge_tenant_staff_role(p_actor);
begin
  if v_role is null or (p_owner_only and v_role <> 'owner') then
    raise exception '%', case when p_owner_only then 'Only a Forge owner can do that.' else 'Forge owner or creator access is required.' end
      using errcode = '42501';
  end if;
  return v_role;
end;
$$;

create or replace function public.forge_tenant_require_reason(p_reason text)
returns text
language plpgsql
immutable
as $$
declare
  v_reason text := left(btrim(coalesce(p_reason, '')), 500);
begin
  if char_length(v_reason) < 8 then
    raise exception 'Give a reason (at least 8 characters).' using errcode = '22023';
  end if;
  return v_reason;
end;
$$;

create or replace function public.forge_tenant_log(p_org uuid, p_actor uuid, p_action text, p_reason text, p_before jsonb, p_after jsonb)
returns void
language sql
security definer
set search_path = public
as $$
  insert into public.forge_creator_audit_log (actor_user_id, organization_id, action, entity_type, entity_id, before_value, after_value, reason)
  values (p_actor, p_org, p_action, 'organization', p_org::text, p_before, p_after, p_reason);
$$;

-- ------------------------------------------------------------------ status changes

create or replace function public.forge_tenant_set_status(p_org uuid, p_actor uuid, p_action text, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_reason text;
  v_org public.organizations%rowtype;
  v_next text;
begin
  perform public.forge_tenant_require_staff(p_actor);
  v_reason := public.forge_tenant_require_reason(p_reason);

  select * into v_org from public.organizations where id = p_org for update;
  if not found then
    raise exception 'Company not found.' using errcode = 'P0002';
  end if;

  if p_action = 'suspend' and v_org.status in ('active', 'inactive') then
    v_next := 'suspended';
  elsif p_action = 'reactivate' and v_org.status = 'suspended' then
    v_next := 'active';
  elsif p_action = 'archive' and v_org.status in ('active', 'inactive', 'suspended') then
    v_next := 'archived';
  elsif p_action = 'restore' and v_org.status = 'archived' then
    v_next := case when v_org.previous_status in ('active', 'inactive') then v_org.previous_status else 'active' end;
  elsif p_action in ('suspend', 'reactivate', 'archive', 'restore') then
    raise exception 'This company is %, so that change can''t be made.', v_org.status using errcode = '55000';
  else
    raise exception 'Unknown change.' using errcode = '22023';
  end if;

  update public.organizations set
    previous_status = case
      when p_action = 'suspend' then v_org.status
      when p_action = 'archive' then case when v_org.status = 'suspended' then coalesce(v_org.previous_status, 'active') else v_org.status end
      else previous_status end,
    status = v_next,
    suspended_at = case when p_action = 'suspend' then now() when p_action = 'reactivate' then null else suspended_at end,
    archived_at = case when p_action = 'archive' then now() when p_action = 'restore' then null else archived_at end,
    status_reason = v_reason,
    status_changed_at = now(),
    status_changed_by = p_actor,
    updated_at = now()
  where id = p_org;

  -- Bringing a company back ends any deletion on its way.
  if p_action = 'restore' then
    update public.forge_tenant_deletion_requests
      set status = 'cancelled', cancelled_by = p_actor, cancelled_at = now(), cancel_reason = 'Company restored', updated_at = now()
    where organization_id = p_org and status in ('pending', 'approved');
  end if;

  perform public.forge_tenant_log(
    p_org, p_actor,
    'tenant.' || case p_action when 'suspend' then 'suspended' when 'reactivate' then 'reactivated' when 'archive' then 'archived' else 'restored' end,
    v_reason, jsonb_build_object('status', v_org.status), jsonb_build_object('status', v_next));

  return jsonb_build_object('organization_id', p_org, 'status', v_next);
end;
$$;

-- ------------------------------------------------------------------ guided setup

-- The same company the Creator Console makes (app/(back)/admin/creator/tenants/actions.ts createTenant):
-- the organization, the six system roles with their template permissions, and a subscription when a
-- plan is given. One transaction, so a failure leaves nothing behind.
create or replace function public.forge_tenant_create(p_actor uuid, p_input jsonb, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_reason text;
  v_name text := left(btrim(coalesce(p_input->>'name', '')), 160);
  v_slug text;
  v_email text := lower(nullif(btrim(coalesce(p_input->>'primaryContactEmail', '')), ''));
  v_billing text := lower(nullif(btrim(coalesce(p_input->>'billingContactEmail', '')), ''));
  v_plan uuid;
  v_sub_status text := coalesce(nullif(p_input->>'subscriptionStatus', ''), 'onboarding');
  v_org uuid;
begin
  perform public.forge_tenant_require_staff(p_actor);
  v_reason := public.forge_tenant_require_reason(p_reason);

  if char_length(v_name) < 2 then
    raise exception 'Give the company''s name.' using errcode = '22023';
  end if;
  v_slug := regexp_replace(regexp_replace(lower(coalesce(nullif(btrim(p_input->>'slug'), ''), v_name)), '[^a-z0-9]+', '-', 'g'), '^-+|-+$', '', 'g');
  if v_slug = '' then
    raise exception 'Give a web address name (letters and numbers).' using errcode = '22023';
  end if;
  if exists (select 1 from public.organizations where slug = v_slug) then
    raise exception 'The address name "%" is already in use. Choose a different one.', v_slug using errcode = '23505';
  end if;
  if v_email is not null and v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' or v_billing is not null and v_billing !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
    raise exception 'That email address is not valid.' using errcode = '22023';
  end if;
  if v_sub_status not in ('trial', 'onboarding', 'active') then
    raise exception 'A new company starts on a trial, onboarding or active.' using errcode = '22023';
  end if;
  if nullif(p_input->>'planId', '') is not null then
    select id into v_plan from public.forge_plans where id = (p_input->>'planId')::uuid and status = 'active';
    if v_plan is null then
      raise exception 'That plan is not available.' using errcode = '22023';
    end if;
  end if;

  insert into public.organizations (
    name, legal_name, slug, customer_number, primary_contact_name, primary_contact_email, billing_contact_email,
    phone, website, timezone, locale, status, status_reason, status_changed_at, status_changed_by, created_by
  ) values (
    v_name,
    nullif(btrim(coalesce(p_input->>'legalName', '')), ''),
    v_slug,
    nullif(btrim(coalesce(p_input->>'customerNumber', '')), ''),
    nullif(btrim(coalesce(p_input->>'primaryContactName', '')), ''),
    v_email,
    v_billing,
    nullif(btrim(coalesce(p_input->>'phone', '')), ''),
    nullif(btrim(coalesce(p_input->>'website', '')), ''),
    coalesce(nullif(p_input->>'timezone', ''), 'America/Chicago'),
    coalesce(nullif(p_input->>'locale', ''), 'en-US'),
    'active', v_reason, now(), p_actor, p_actor
  ) returning id into v_org;

  with roles(role_key, name, description, sort_order, template_key) as (
    values
      ('company-owner', 'Company Owner', 'Full tenant ownership and company administration.', 10, 'company-admin'),
      ('company-administrator', 'Company Administrator', 'Company-wide administration within Forge Creator policy.', 20, 'company-admin'),
      ('location-administrator', 'Location Administrator', 'Administration limited to assigned Locations.', 30, 'supervisor'),
      ('supervisor', 'Supervisor', 'Operational supervisor with assigned personnel scope.', 40, 'supervisor'),
      ('employee', 'Employee', 'Standard employee access.', 50, 'standard-user'),
      ('read-only', 'Read Only', 'Read-only access to explicitly permitted modules.', 60, 'read-only')
  ), created as (
    insert into public.forge_tenant_roles (organization_id, role_key, name, description, sort_order, is_system_role, is_active)
    select v_org, role_key, name, description, sort_order, true, true from roles
    returning id, role_key
  )
  insert into public.forge_tenant_role_permissions (role_id, permission_id, allowed, scope, constraints)
  select created.id, rtp.permission_id, true, coalesce(rtp.scope, 'organization'), coalesce(rtp.constraints, '{}'::jsonb)
  from created
  join roles on roles.role_key = created.role_key
  join public.forge_role_templates t on t.template_key = roles.template_key
  join public.forge_role_template_permissions rtp on rtp.template_id = t.id and rtp.allowed;

  if v_plan is not null then
    insert into public.forge_subscriptions (organization_id, plan_id, status, starts_at)
    values (v_org, v_plan, v_sub_status, now());
  end if;

  perform public.forge_tenant_log(v_org, p_actor, 'tenant.created', v_reason, null,
    jsonb_build_object('name', v_name, 'slug', v_slug, 'plan_id', v_plan, 'subscription_status', case when v_plan is null then null else v_sub_status end));

  return jsonb_build_object('organization_id', v_org, 'slug', v_slug, 'status', 'active');
end;
$$;

-- ------------------------------------------------------------------ export and deletion

-- Forge Admin writes the export file itself (every company table, as JSON) and records it here.
create or replace function public.forge_tenant_record_export(p_org uuid, p_actor uuid, p_path text, p_counts jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.forge_tenant_require_staff(p_actor);
  if not exists (select 1 from public.organizations where id = p_org) then
    raise exception 'Company not found.' using errcode = 'P0002';
  end if;
  perform public.forge_tenant_log(p_org, p_actor, 'tenant.exported', null, null,
    jsonb_build_object('path', left(coalesce(p_path, ''), 500), 'counts', coalesce(p_counts, '{}'::jsonb)));
  return jsonb_build_object('ok', true, 'exported_at', now());
end;
$$;

-- Every table holding company rows (an organization_id column), for the export.
create or replace function public.forge_tenant_export_tables()
returns setof text
language sql
stable
security definer
set search_path = public
as $$
  select c.table_name::text
  from information_schema.columns c
  join information_schema.tables t on t.table_schema = c.table_schema and t.table_name = c.table_name and t.table_type = 'BASE TABLE'
  where c.table_schema = 'public' and c.column_name = 'organization_id'
    and c.table_name not in ('forge_creator_audit_log', 'forge_tenant_deletion_requests')
  order by 1;
$$;

create or replace function public.forge_tenant_recent_export(p_org uuid)
returns timestamptz
language sql
stable
security definer
set search_path = public
as $$
  select max(created_at) from public.forge_creator_audit_log
  where organization_id = p_org and action = 'tenant.exported' and created_at > now() - interval '30 days';
$$;

create or replace function public.forge_tenant_deletion_view(p_org uuid)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'organization_id', p_org,
    'status', coalesce(r.status, 'none'),
    'reason', r.reason,
    'requested_by', r.requested_by,
    'requested_at', r.requested_at,
    'approved_by', r.approved_by,
    'approved_at', r.approved_at,
    'delete_after', r.delete_after,
    'export_at', r.export_at,
    'cancelled_at', r.cancelled_at,
    'deleted_at', r.deleted_at,
    'recent_export_at', public.forge_tenant_recent_export(p_org),
    'cooling_off_days', 30,
    'export_max_age_days', 30)
  from (select 1) one
  left join public.forge_tenant_deletion_requests r on r.organization_id = p_org;
$$;

create or replace function public.forge_tenant_deletion_status(p_org uuid, p_actor uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  perform public.forge_tenant_require_staff(p_actor);
  return public.forge_tenant_deletion_view(p_org);
end;
$$;

create or replace function public.forge_tenant_deletion_request(p_org uuid, p_actor uuid, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_reason text;
  v_org public.organizations%rowtype;
  v_export timestamptz;
begin
  perform public.forge_tenant_require_staff(p_actor, true);
  v_reason := public.forge_tenant_require_reason(p_reason);
  select * into v_org from public.organizations where id = p_org for update;
  if not found then
    raise exception 'Company not found.' using errcode = 'P0002';
  end if;
  v_export := public.forge_tenant_recent_export(p_org);
  if v_export is null then
    raise exception 'Export this company first (an export from the last 30 days is needed).' using errcode = '55000';
  end if;
  if v_org.status <> 'archived' then
    raise exception 'Archive the company before asking to delete it.' using errcode = '55000';
  end if;
  if exists (select 1 from public.forge_tenant_deletion_requests where organization_id = p_org and status in ('pending', 'approved')) then
    raise exception 'A deletion is already waiting for this company.' using errcode = '55000';
  end if;

  insert into public.forge_tenant_deletion_requests (organization_id, organization_name, status, reason, requested_by, requested_at, delete_after, export_at, updated_at)
  values (p_org, v_org.name, 'pending', v_reason, p_actor, now(), now() + interval '30 days', v_export, now())
  on conflict (organization_id) do update set
    organization_name = excluded.organization_name, status = 'pending', reason = excluded.reason, requested_by = excluded.requested_by,
    requested_at = excluded.requested_at, delete_after = excluded.delete_after, export_at = excluded.export_at,
    approved_by = null, approved_at = null, cancelled_by = null, cancelled_at = null, cancel_reason = null, updated_at = now();

  perform public.forge_tenant_log(p_org, p_actor, 'tenant.deletion_requested', v_reason, null, jsonb_build_object('delete_after', now() + interval '30 days'));
  return public.forge_tenant_deletion_view(p_org);
end;
$$;

create or replace function public.forge_tenant_deletion_approve(p_org uuid, p_actor uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_req public.forge_tenant_deletion_requests%rowtype;
begin
  perform public.forge_tenant_require_staff(p_actor, true);
  select * into v_req from public.forge_tenant_deletion_requests where organization_id = p_org for update;
  if not found or v_req.status <> 'pending' then
    raise exception 'There is no deletion waiting for approval.' using errcode = '55000';
  end if;
  if v_req.requested_by = p_actor then
    raise exception 'A different owner has to approve a deletion you asked for.' using errcode = '42501';
  end if;
  update public.forge_tenant_deletion_requests set status = 'approved', approved_by = p_actor, approved_at = now(), updated_at = now()
  where organization_id = p_org;
  perform public.forge_tenant_log(p_org, p_actor, 'tenant.deletion_approved', v_req.reason, null, null);
  return public.forge_tenant_deletion_view(p_org);
end;
$$;

create or replace function public.forge_tenant_deletion_cancel(p_org uuid, p_actor uuid, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_reason text;
begin
  perform public.forge_tenant_require_staff(p_actor);
  v_reason := public.forge_tenant_require_reason(p_reason);
  update public.forge_tenant_deletion_requests
    set status = 'cancelled', cancelled_by = p_actor, cancelled_at = now(), cancel_reason = v_reason, updated_at = now()
  where organization_id = p_org and status in ('pending', 'approved');
  if not found then
    raise exception 'There is no deletion to cancel.' using errcode = '55000';
  end if;
  perform public.forge_tenant_log(p_org, p_actor, 'tenant.deletion_cancelled', v_reason, null, null);
  return public.forge_tenant_deletion_view(p_org);
end;
$$;

create or replace function public.forge_tenant_deletion_execute(p_org uuid, p_actor uuid, p_confirm text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_req public.forge_tenant_deletion_requests%rowtype;
  v_org public.organizations%rowtype;
begin
  perform public.forge_tenant_require_staff(p_actor, true);
  select * into v_req from public.forge_tenant_deletion_requests where organization_id = p_org for update;
  if not found or v_req.status <> 'approved' then
    raise exception 'This deletion has not been approved by a second owner.' using errcode = '55000';
  end if;
  if now() < v_req.delete_after then
    raise exception 'The cooling-off period ends %.', to_char(v_req.delete_after, 'YYYY-MM-DD') using errcode = '55000';
  end if;
  select * into v_org from public.organizations where id = p_org for update;
  if not found then
    raise exception 'Company not found.' using errcode = 'P0002';
  end if;
  if v_org.status <> 'archived' then
    raise exception 'The company is no longer archived, so it won''t be deleted.' using errcode = '55000';
  end if;
  if coalesce(p_confirm, '') <> v_org.slug then
    raise exception 'Type the company''s web address name exactly to confirm.' using errcode = '22023';
  end if;

  -- Forge's record first (organization_id is set to null by the delete; the name stays in after_value).
  perform public.forge_tenant_log(p_org, p_actor, 'tenant.deleted', v_req.reason,
    jsonb_build_object('name', v_org.name, 'slug', v_org.slug),
    jsonb_build_object('name', v_org.name, 'organization_id', p_org, 'requested_by', v_req.requested_by, 'approved_by', v_req.approved_by));

  delete from public.organizations where id = p_org;

  update public.forge_tenant_deletion_requests set status = 'deleted', deleted_by = p_actor, deleted_at = now(), updated_at = now()
  where organization_id = p_org;
  return jsonb_build_object('organization_id', p_org, 'status', 'deleted');
end;
$$;

-- Exports live in their own private bucket (no policies: service role only). It is the one bucket a
-- deletion leaves alone, since the export is the company's copy of its data.
insert into storage.buckets (id, name, public)
values ('forge-tenant-exports', 'forge-tenant-exports', false)
on conflict (id) do update set public = false;

-- A company's uploaded files (every bucket keeps them under '<organization id>/'), for removing them after a
-- deletion. Only a company whose deletion has run can be listed.
create or replace function public.forge_tenant_storage_objects(p_org uuid, p_actor uuid)
returns table (bucket_id text, name text)
language plpgsql
stable
security definer
set search_path = public, storage
as $$
begin
  perform public.forge_tenant_require_staff(p_actor, true);
  if not exists (select 1 from public.forge_tenant_deletion_requests r where r.organization_id = p_org and r.status = 'deleted') then
    raise exception 'Files are only removed after the company has been deleted.' using errcode = '55000';
  end if;
  return query
    select o.bucket_id::text, o.name::text from storage.objects o
    where o.name like p_org::text || '/%' and o.bucket_id <> 'forge-tenant-exports'
    order by 1, 2
    limit 5000;
end;
$$;

-- Only the server (service role) calls these; each checks the actor itself.
do $$
declare
  f text;
begin
  foreach f in array array[
    'forge_tenant_staff_role(uuid)', 'forge_tenant_require_staff(uuid, boolean)', 'forge_tenant_require_reason(text)',
    'forge_tenant_log(uuid, uuid, text, text, jsonb, jsonb)', 'forge_tenant_set_status(uuid, uuid, text, text)',
    'forge_tenant_create(uuid, jsonb, text)', 'forge_tenant_record_export(uuid, uuid, text, jsonb)', 'forge_tenant_export_tables()',
    'forge_tenant_recent_export(uuid)', 'forge_tenant_deletion_view(uuid)', 'forge_tenant_deletion_status(uuid, uuid)',
    'forge_tenant_deletion_request(uuid, uuid, text)', 'forge_tenant_deletion_approve(uuid, uuid)',
    'forge_tenant_deletion_cancel(uuid, uuid, text)', 'forge_tenant_deletion_execute(uuid, uuid, text)'
  ] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end;
$$;

do $$
begin
  if to_regprocedure('public.forge_tenant_storage_objects(uuid, uuid)') is not null then
    revoke all on function public.forge_tenant_storage_objects(uuid, uuid) from public, anon, authenticated;
    grant execute on function public.forge_tenant_storage_objects(uuid, uuid) to service_role;
  end if;
end;
$$;
