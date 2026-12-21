-- Forge Support access: Forge staff see inside a company only after one of its administrators approves a
-- time-limited grant, and only through a read-only session of at most 2 hours opened under that grant.
-- Every request, approval, session and page view is written to an append-only audit trail the company can read.
--
-- Like the rest of 2.0 these tables are reached only through trusted server code (service role); anon and
-- authenticated have no access. Every state change goes through the forge_support_access_* functions below so the
-- rules (one live session per person per company, windows capped at 7 days, sessions at 2 hours, sessions end with
-- their grant) hold whatever calls them. Read-only is enforced in the app: lib/forgeSupportAccess.ts gives a session
-- only non-sensitive view permissions, and middleware refuses every write request while a session cookie is set.

create extension if not exists pgcrypto;

create table if not exists public.forge_support_access_grants (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  status text not null default 'pending' check (status in ('pending', 'active', 'declined', 'revoked', 'expired')),
  scope text not null default 'read' check (scope in ('read')),
  reason text not null check (length(trim(reason)) between 1 and 500),
  ticket_reference text check (ticket_reference is null or length(ticket_reference) <= 64),
  requested_by uuid not null references auth.users(id) on delete cascade,
  requested_hours integer not null default 24 check (requested_hours between 1 and 168),
  approved_by uuid references auth.users(id) on delete set null,
  starts_at timestamptz,
  expires_at timestamptz,
  ended_by uuid references auth.users(id) on delete set null,
  ended_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- Never approved (waiting, declined, or withdrawn before approval): no window. Approved: at most 7 days.
  constraint forge_support_access_grants_window check (
    (starts_at is null and expires_at is null and status in ('pending', 'declined', 'revoked'))
    or (starts_at is not null and expires_at is not null and expires_at > starts_at
        and expires_at <= starts_at + interval '7 days' and status in ('active', 'revoked', 'expired'))
  )
);

create index if not exists forge_support_access_grants_org_idx
  on public.forge_support_access_grants(organization_id, created_at desc);
create index if not exists forge_support_access_grants_live_idx
  on public.forge_support_access_grants(status, expires_at) where status = 'active';
create unique index if not exists forge_support_access_grants_one_pending_idx
  on public.forge_support_access_grants(organization_id, requested_by) where status = 'pending';

create table if not exists public.forge_support_access_sessions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  grant_id uuid not null references public.forge_support_access_grants(id) on delete cascade,
  staff_user_id uuid not null references auth.users(id) on delete cascade,
  view_as_user_id uuid references auth.users(id) on delete set null,
  scope text not null default 'read' check (scope in ('read')),
  started_at timestamptz not null default now(),
  expires_at timestamptz not null,
  ended_at timestamptz,
  end_reason text,
  ip_address text,
  user_agent text,
  constraint forge_support_access_sessions_length check (expires_at > started_at and expires_at <= started_at + interval '2 hours')
);

-- One open session per person per company (a new one ends the old one first).
create unique index if not exists forge_support_access_sessions_one_open_idx
  on public.forge_support_access_sessions(organization_id, staff_user_id) where ended_at is null;
create index if not exists forge_support_access_sessions_staff_idx
  on public.forge_support_access_sessions(staff_user_id, ended_at);
create index if not exists forge_support_access_sessions_grant_idx
  on public.forge_support_access_sessions(grant_id);

create table if not exists public.forge_support_access_audit (
  id bigserial primary key,
  organization_id uuid not null references public.organizations(id) on delete cascade,
  action text not null,
  summary text not null,
  actor_user_id uuid references auth.users(id) on delete set null,
  actor_kind text not null check (actor_kind in ('support', 'admin', 'creator', 'system')),
  grant_id uuid,
  session_id uuid,
  view_as_user_id uuid,
  target text,
  created_at timestamptz not null default now()
);

create index if not exists forge_support_access_audit_org_idx
  on public.forge_support_access_audit(organization_id, created_at desc);

create or replace function public.forge_support_access_audit_append_only()
returns trigger
language plpgsql
as $$
begin
  raise exception 'forge_support_access_audit is append-only.';
end;
$$;

drop trigger if exists forge_support_access_audit_append_only on public.forge_support_access_audit;
create trigger forge_support_access_audit_append_only before update or delete on public.forge_support_access_audit
for each row execute function public.forge_support_access_audit_append_only();

do $$
declare t text;
begin
  foreach t in array array['forge_support_access_grants', 'forge_support_access_sessions', 'forge_support_access_audit'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------------------------------------------

-- Forge staff who may ask for and use support access.
create or replace function public.forge_support_access_is_staff(p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.forge_platform_users
    where user_id = p_user_id and is_active and platform_role in ('forge_owner', 'forge_creator', 'forge_support')
  );
$$;

create or replace function public.forge_support_access_log(
  p_org uuid, p_action text, p_summary text, p_actor uuid, p_kind text,
  p_grant uuid default null, p_session uuid default null, p_view_as uuid default null, p_target text default null
)
returns void
language sql
security definer
set search_path = public
as $$
  insert into public.forge_support_access_audit
    (organization_id, action, summary, actor_user_id, actor_kind, grant_id, session_id, view_as_user_id, target)
  values (p_org, p_action, left(p_summary, 500), p_actor, p_kind, p_grant, p_session, p_view_as, left(p_target, 300));
$$;

-- Ends open sessions matching every filter given (grant, staff member, company) and logs each one.
create or replace function public.forge_support_access_end_sessions(
  p_where_grant uuid, p_where_staff uuid, p_reason text, p_actor uuid, p_kind text, p_where_org uuid default null
)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  s record;
  n integer := 0;
begin
  for s in
    update public.forge_support_access_sessions
       set ended_at = now(), end_reason = p_reason
     where ended_at is null
       and (p_where_grant is null or grant_id = p_where_grant)
       and (p_where_staff is null or staff_user_id = p_where_staff)
       and (p_where_org is null or organization_id = p_where_org)
    returning id, organization_id, grant_id, staff_user_id
  loop
    perform public.forge_support_access_log(s.organization_id, 'support.session.ended',
      'Forge Support session ended (' || p_reason || ')', coalesce(p_actor, s.staff_user_id), p_kind, s.grant_id, s.id);
    n := n + 1;
  end loop;
  return n;
end;
$$;

-- ---------------------------------------------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------------------------------------------

-- Staff ask a company for access. A second request while one is waiting returns the first.
create or replace function public.forge_support_access_request(p_org uuid, p_staff uuid, p_reason text, p_hours integer, p_ticket text default null)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
  v_hours integer := least(greatest(coalesce(p_hours, 24), 1), 168);
begin
  if not public.forge_support_access_is_staff(p_staff) then
    raise exception 'Only Forge support staff can ask for access.' using errcode = '42501';
  end if;
  if not exists (select 1 from public.organizations where id = p_org and status = 'active') then
    raise exception 'That company does not exist.' using errcode = 'P0002';
  end if;
  if coalesce(trim(p_reason), '') = '' then
    raise exception 'Say why you need access.' using errcode = '22023';
  end if;

  select id into v_id from public.forge_support_access_grants
   where organization_id = p_org and requested_by = p_staff and status = 'pending';
  if v_id is not null then
    return v_id;
  end if;

  insert into public.forge_support_access_grants (organization_id, reason, ticket_reference, requested_by, requested_hours)
  values (p_org, left(trim(p_reason), 500), nullif(left(trim(coalesce(p_ticket, '')), 64), ''), p_staff, v_hours)
  returning id into v_id;

  perform public.forge_support_access_log(p_org, 'support.requested',
    'Forge Support asked for ' || v_hours || ' hours of read-only access: ' || left(trim(p_reason), 300), p_staff, 'support', v_id);
  return v_id;
end;
$$;

-- A company administrator (checked by the caller: tenant.users.manage) approves a waiting request, or opens access
-- without one when p_grant is null.
create or replace function public.forge_support_access_approve(p_org uuid, p_grant uuid, p_admin uuid, p_hours integer, p_reason text default null)
returns public.forge_support_access_grants
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.forge_support_access_grants;
  v_hours integer;
begin
  if not exists (
    select 1 from public.organization_memberships
     where organization_id = p_org and user_id = p_admin and is_active
  ) then
    raise exception 'Only this company''s administrators can approve support access.' using errcode = '42501';
  end if;

  if p_grant is null then
    v_hours := least(greatest(coalesce(p_hours, 24), 1), 168);
    insert into public.forge_support_access_grants
      (organization_id, status, reason, requested_by, requested_hours, approved_by, starts_at, expires_at)
    values (p_org, 'active', coalesce(nullif(left(trim(coalesce(p_reason, '')), 500), ''), 'Opened by the company'),
            p_admin, v_hours, p_admin, now(), now() + make_interval(hours => v_hours))
    returning * into v_row;
  else
    select * into v_row from public.forge_support_access_grants
     where id = p_grant and organization_id = p_org for update;
    if v_row.id is null or v_row.status <> 'pending' then
      raise exception 'That request is no longer waiting for approval.' using errcode = '55000';
    end if;
    v_hours := least(greatest(coalesce(p_hours, v_row.requested_hours, 24), 1), 168);
    update public.forge_support_access_grants
       set status = 'active', approved_by = p_admin, starts_at = now(),
           expires_at = now() + make_interval(hours => v_hours), updated_at = now()
     where id = p_grant
    returning * into v_row;
  end if;

  perform public.forge_support_access_log(p_org, 'support.granted',
    'Read-only Forge Support access approved for ' || v_hours || ' hours', p_admin, 'admin', v_row.id);
  return v_row;
end;
$$;

create or replace function public.forge_support_access_decline(p_org uuid, p_grant uuid, p_admin uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.forge_support_access_grants
     set status = 'declined', ended_by = p_admin, ended_at = now(), updated_at = now()
   where id = p_grant and organization_id = p_org and status = 'pending';
  if not found then
    raise exception 'That request is no longer waiting for approval.' using errcode = '55000';
  end if;
  perform public.forge_support_access_log(p_org, 'support.declined', 'Forge Support request declined', p_admin, 'admin', p_grant);
end;
$$;

-- A company administrator or a Forge creator ends access now; its sessions end with it.
create or replace function public.forge_support_access_revoke(p_org uuid, p_grant uuid, p_actor uuid, p_kind text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.forge_support_access_grants
     set status = 'revoked', ended_by = p_actor, ended_at = now(), updated_at = now()
   where id = p_grant and organization_id = p_org and status in ('active', 'pending');
  if not found then
    raise exception 'That access has already ended.' using errcode = '55000';
  end if;
  perform public.forge_support_access_log(p_org, 'support.revoked', 'Forge Support access revoked', p_actor, p_kind, p_grant);
  perform public.forge_support_access_end_sessions(p_grant, null, 'access revoked', p_actor, p_kind);
end;
$$;

-- Scheduled: grants past their window become "expired" and their sessions end.
create or replace function public.forge_support_access_expire()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  g record;
  n integer := 0;
begin
  for g in
    update public.forge_support_access_grants
       set status = 'expired', updated_at = now()
     where status = 'active' and expires_at <= now()
    returning id
  loop
    perform public.forge_support_access_end_sessions(g.id, null, 'access window ended', null, 'system');
    n := n + 1;
  end loop;
  update public.forge_support_access_sessions
     set ended_at = expires_at, end_reason = 'time limit'
   where ended_at is null and expires_at <= now();
  return n;
end;
$$;

-- ---------------------------------------------------------------------------------------------------------------
-- Sessions
-- ---------------------------------------------------------------------------------------------------------------

create or replace function public.forge_support_access_start_session(
  p_org uuid, p_staff uuid, p_view_as uuid default null, p_ip text default null, p_user_agent text default null
)
returns public.forge_support_access_sessions
language plpgsql
security definer
set search_path = public
as $$
declare
  v_grant public.forge_support_access_grants;
  v_row public.forge_support_access_sessions;
begin
  if not public.forge_support_access_is_staff(p_staff) then
    raise exception 'Only Forge support staff can open a support session.' using errcode = '42501';
  end if;

  select * into v_grant from public.forge_support_access_grants
   where organization_id = p_org and status = 'active' and expires_at > now()
   order by expires_at desc limit 1;
  if v_grant.id is null then
    raise exception 'This company has not approved support access, or it has ended.' using errcode = '55000';
  end if;

  if p_view_as is not null and not exists (
    select 1 from public.organization_memberships
     where organization_id = p_org and user_id = p_view_as and is_active
  ) then
    raise exception 'That person is not an active member of this company.' using errcode = '22023';
  end if;

  perform public.forge_support_access_end_sessions(null, p_staff, 'replaced by a new session', p_staff, 'support', p_org);

  insert into public.forge_support_access_sessions
    (organization_id, grant_id, staff_user_id, view_as_user_id, expires_at, ip_address, user_agent)
  values (p_org, v_grant.id, p_staff, p_view_as, least(v_grant.expires_at, now() + interval '2 hours'),
          left(p_ip, 64), left(p_user_agent, 300))
  returning * into v_row;

  perform public.forge_support_access_log(p_org, 'support.session.started',
    case when p_view_as is null then 'Forge Support started a read-only session'
         else 'Forge Support started a read-only session viewing as another user' end,
    p_staff, 'support', v_grant.id, v_row.id, p_view_as);
  return v_row;
end;
$$;

create or replace function public.forge_support_access_end_session(p_session uuid, p_staff uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.forge_support_access_sessions;
begin
  update public.forge_support_access_sessions
     set ended_at = now(), end_reason = 'ended by staff'
   where id = p_session and staff_user_id = p_staff and ended_at is null
  returning * into v_row;
  if v_row.id is not null then
    perform public.forge_support_access_log(v_row.organization_id, 'support.session.ended',
      'Forge Support session ended (ended by staff)', p_staff, 'support', v_row.grant_id, v_row.id);
  end if;
end;
$$;

-- The app reports each page a session opens. Refused once the session has ended.
create or replace function public.forge_support_access_log_view(p_session uuid, p_staff uuid, p_page text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.forge_support_access_sessions;
begin
  select * into v_row from public.forge_support_access_sessions
   where id = p_session and staff_user_id = p_staff and ended_at is null and expires_at > now();
  if v_row.id is null then
    raise exception 'Your support session has ended.' using errcode = '55000';
  end if;
  perform public.forge_support_access_log(v_row.organization_id, 'support.view',
    'Viewed ' || coalesce(nullif(left(trim(p_page), 200), ''), 'a page'), p_staff, 'support',
    v_row.grant_id, v_row.id, v_row.view_as_user_id, left(p_page, 300));
end;
$$;

-- Removing someone from Forge staff (or changing their role away from support) ends their sessions at once.
create or replace function public.forge_support_access_staff_changed()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if not (new.is_active and new.platform_role in ('forge_owner', 'forge_creator', 'forge_support')) then
    perform public.forge_support_access_end_sessions(null, new.user_id, 'staff access removed', null, 'system');
  end if;
  return new;
end;
$$;

drop trigger if exists forge_support_access_staff_changed on public.forge_platform_users;
create trigger forge_support_access_staff_changed after update on public.forge_platform_users
for each row execute function public.forge_support_access_staff_changed();

create or replace function public.forge_support_access_staff_deleted()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.forge_support_access_end_sessions(null, old.user_id, 'staff access removed', null, 'system');
  return old;
end;
$$;

drop trigger if exists forge_support_access_staff_deleted on public.forge_platform_users;
create trigger forge_support_access_staff_deleted after delete on public.forge_platform_users
for each row execute function public.forge_support_access_staff_deleted();

do $$
declare f text;
begin
  foreach f in array array[
    'forge_support_access_is_staff(uuid)',
    'forge_support_access_log(uuid,text,text,uuid,text,uuid,uuid,uuid,text)',
    'forge_support_access_end_sessions(uuid,uuid,text,uuid,text,uuid)',
    'forge_support_access_request(uuid,uuid,text,integer,text)',
    'forge_support_access_approve(uuid,uuid,uuid,integer,text)',
    'forge_support_access_decline(uuid,uuid,uuid)',
    'forge_support_access_revoke(uuid,uuid,uuid,text)',
    'forge_support_access_expire()',
    'forge_support_access_start_session(uuid,uuid,uuid,text,text)',
    'forge_support_access_end_session(uuid,uuid)',
    'forge_support_access_log_view(uuid,uuid,text)'
  ] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end;
$$;
