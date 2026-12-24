-- Forge Admin: Forge staff fixing a company's users, always while working one of that company's open help requests.
--
-- Who: active forge_owner, forge_creator or forge_support (p_actor). Every function takes the help request
-- (p_ticket_id): it must be open and belong to the company. Each change is written
--   - as an internal note on that request (through forge_support_add_message, so the help desk's own rules apply),
--   - to forge_creator_audit_log (Forge's staff log and the company's activity log), with the ticket number.
-- Guards: a company always keeps at least one active administrator (membership owner or admin, or the
-- company-owner or company-administrator role); staff can't change their own membership.
--
-- Logins and passwords stay with 1.0: Forge Admin sends a password reset through 1.0's forgot-password, then records
-- it here with forge_staff_record_user_action.

create or replace function public.forge_staff_user_actor(p_actor uuid)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_role text;
begin
  select case platform_role when 'forge_owner' then 'owner' when 'forge_creator' then 'creator' when 'forge_support' then 'support' end
    into v_role
  from public.forge_platform_users
  where user_id = p_actor and is_active and platform_role in ('forge_owner', 'forge_creator', 'forge_support');
  if v_role is null then
    raise exception 'Forge staff access is required.' using errcode = '42501';
  end if;
  return v_role;
end;
$$;

create or replace function public.forge_staff_user_ticket(p_org uuid, p_ticket_id uuid)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_ticket record;
begin
  select ticket_number, status into v_ticket
  from public.forge_support_tickets
  where id = p_ticket_id and organization_id = p_org and deleted_at is null;
  if not found then
    raise exception 'Pick an open help request from this company.' using errcode = '22023';
  end if;
  if v_ticket.status in ('resolved', 'closed') then
    raise exception 'That help request is closed. Reopen it or pick an open one.' using errcode = '55000';
  end if;
  return v_ticket.ticket_number;
end;
$$;

-- Is this membership one of the company's administrators?
create or replace function public.forge_staff_user_is_admin(p_org uuid, p_user uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.organization_memberships m
    where m.organization_id = p_org and m.user_id = p_user and m.is_active
      and (m.role in ('owner', 'admin') or exists (
        select 1 from public.forge_tenant_user_roles ur
        join public.forge_tenant_roles r on r.id = ur.role_id
        where ur.organization_id = p_org and ur.user_id = p_user and r.is_active and r.role_key in ('company-owner', 'company-administrator')))
  );
$$;

create or replace function public.forge_staff_user_keep_admin(p_org uuid, p_user uuid)
returns void
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if not exists (
    select 1 from public.organization_memberships m
    where m.organization_id = p_org and m.user_id <> p_user and m.is_active and public.forge_staff_user_is_admin(p_org, m.user_id)
  ) then
    raise exception 'This is the company''s only active administrator. Make someone else an administrator first.' using errcode = '55000';
  end if;
end;
$$;

-- The note on the help request and the log entry. Raises if the help desk refuses the note, so nothing is half done.
create or replace function public.forge_staff_user_record(
  p_actor uuid, p_org uuid, p_ticket_id uuid, p_ticket_number text, p_user uuid, p_action text, p_note text,
  p_before jsonb default null, p_after jsonb default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_result jsonb;
begin
  v_result := public.forge_support_add_message(p_ticket_id, p_actor, 'staff', 'internal_note', left(p_note || E'\n\n(Done from Forge Admin.)', 10000));
  if coalesce((v_result->>'ok')::boolean, false) is not true then
    raise exception 'The note couldn''t be added to the help request: %', coalesce(v_result->>'error', 'unknown error') using errcode = '42501';
  end if;
  insert into public.forge_creator_audit_log (actor_user_id, organization_id, action, entity_type, entity_id, before_value, after_value, reason)
  values (p_actor, p_org, p_action, 'tenant_user', p_user::text, p_before, p_after, 'Help request ' || p_ticket_number);
end;
$$;

create or replace function public.forge_staff_user_name(p_user uuid)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select coalesce((select nullif(name, '') from public.users where user_id = p_user limit 1),
                  (select email from public.users where user_id = p_user limit 1), p_user::text);
$$;

-- ------------------------------------------------------------------ actions

create or replace function public.forge_staff_add_member(p_actor uuid, p_org uuid, p_ticket_id uuid, p_email text, p_name text, p_role_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ticket text;
  v_result jsonb;
  v_role text;
begin
  perform public.forge_staff_user_actor(p_actor);
  v_ticket := public.forge_staff_user_ticket(p_org, p_ticket_id);
  -- forge_access_add_member checks the email, name and role, and logs tenant_user.added / .reactivated.
  v_result := public.forge_access_add_member(p_actor, p_org, p_email, p_name, p_role_id);
  select name into v_role from public.forge_tenant_roles where id = p_role_id;
  perform public.forge_staff_user_record(p_actor, p_org, p_ticket_id, v_ticket, (v_result->>'user_id')::uuid, 'tenant_user.staff_added',
    format('%s %s as %s.', case when v_result->>'result' = 'reactivated' then 'Added back' else 'Added' end, lower(btrim(p_email)), coalesce(v_role, 'a role')),
    null, jsonb_build_object('email', lower(btrim(p_email)), 'role_id', p_role_id));
  return v_result;
end;
$$;

create or replace function public.forge_staff_set_member_active(p_actor uuid, p_org uuid, p_ticket_id uuid, p_user uuid, p_active boolean)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ticket text;
  v_current boolean;
begin
  perform public.forge_staff_user_actor(p_actor);
  v_ticket := public.forge_staff_user_ticket(p_org, p_ticket_id);
  if p_user = p_actor then
    raise exception 'You can''t change your own membership here.' using errcode = '55000';
  end if;
  select is_active into v_current from public.organization_memberships where organization_id = p_org and user_id = p_user for update;
  if not found then
    raise exception 'That person isn''t in this company.' using errcode = 'P0002';
  end if;
  if v_current = p_active then
    raise exception 'That person is already %.', case when p_active then 'active' else 'inactive' end using errcode = '55000';
  end if;
  if not p_active and public.forge_staff_user_is_admin(p_org, p_user) then
    perform public.forge_staff_user_keep_admin(p_org, p_user);
  end if;

  -- Roles, exceptions and locations are kept, so reactivating brings the person back as they were.
  update public.organization_memberships set is_active = p_active, updated_at = now() where organization_id = p_org and user_id = p_user;
  perform public.forge_staff_user_record(p_actor, p_org, p_ticket_id, v_ticket, p_user,
    case when p_active then 'tenant_user.reactivated' else 'tenant_user.deactivated' end,
    format('%s %s.', case when p_active then 'Reactivated' else 'Deactivated' end, public.forge_staff_user_name(p_user)),
    jsonb_build_object('is_active', v_current), jsonb_build_object('is_active', p_active));
  return jsonb_build_object('user_id', p_user, 'is_active', p_active);
end;
$$;

create or replace function public.forge_staff_set_member_roles(p_actor uuid, p_org uuid, p_ticket_id uuid, p_user uuid, p_role_ids uuid[])
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ticket text;
  v_roles uuid[] := array(select distinct unnest(coalesce(p_role_ids, '{}'::uuid[])));
  v_before jsonb;
  v_was_admin boolean;
  v_names text;
begin
  perform public.forge_staff_user_actor(p_actor);
  v_ticket := public.forge_staff_user_ticket(p_org, p_ticket_id);
  if p_user = p_actor then
    raise exception 'You can''t change your own roles here.' using errcode = '55000';
  end if;
  if not exists (select 1 from public.organization_memberships where organization_id = p_org and user_id = p_user and is_active) then
    raise exception 'That person isn''t an active member of this company.' using errcode = 'P0002';
  end if;
  if cardinality(v_roles) = 0 then
    raise exception 'Pick at least one role.' using errcode = '22023';
  end if;
  if (select count(*) from public.forge_tenant_roles where organization_id = p_org and is_active and id = any(v_roles)) <> cardinality(v_roles) then
    raise exception 'Choose roles from this company''s active roles.' using errcode = '22023';
  end if;

  v_was_admin := public.forge_staff_user_is_admin(p_org, p_user);
  select coalesce(jsonb_agg(role_id), '[]'::jsonb) into v_before from public.forge_tenant_user_roles where organization_id = p_org and user_id = p_user;
  delete from public.forge_tenant_user_roles where organization_id = p_org and user_id = p_user;
  insert into public.forge_tenant_user_roles (organization_id, user_id, role_id) select p_org, p_user, unnest(v_roles);
  if v_was_admin and not public.forge_staff_user_is_admin(p_org, p_user) then
    perform public.forge_staff_user_keep_admin(p_org, p_user);
  end if;

  select string_agg(name, ', ' order by sort_order) into v_names from public.forge_tenant_roles where id = any(v_roles);
  perform public.forge_staff_user_record(p_actor, p_org, p_ticket_id, v_ticket, p_user, 'tenant_user.roles_changed',
    format('Changed %s''s roles to %s.', public.forge_staff_user_name(p_user), v_names),
    jsonb_build_object('roles', v_before), jsonb_build_object('roles', to_jsonb(v_roles)));
  return jsonb_build_object('user_id', p_user, 'role_ids', to_jsonb(v_roles));
end;
$$;

-- For actions done outside the database (a 1.0 password reset): check, then note and log them.
create or replace function public.forge_staff_record_user_action(p_actor uuid, p_org uuid, p_ticket_id uuid, p_user uuid, p_action text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ticket text;
begin
  perform public.forge_staff_user_actor(p_actor);
  v_ticket := public.forge_staff_user_ticket(p_org, p_ticket_id);
  if p_action <> 'password_reset_sent' then
    raise exception 'Unknown action.' using errcode = '22023';
  end if;
  if not exists (select 1 from public.organization_memberships where organization_id = p_org and user_id = p_user) then
    raise exception 'That person isn''t in this company.' using errcode = 'P0002';
  end if;
  perform public.forge_staff_user_record(p_actor, p_org, p_ticket_id, v_ticket, p_user, 'tenant_user.password_reset_sent',
    format('Sent %s a password reset (through Forge sign-in).', public.forge_staff_user_name(p_user)));
  return jsonb_build_object('ok', true);
end;
$$;

-- Before a 1.0 password reset: the same checks, and the person's email. Nothing is written.
create or replace function public.forge_staff_user_email(p_actor uuid, p_org uuid, p_ticket_id uuid, p_user uuid)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_email text;
begin
  perform public.forge_staff_user_actor(p_actor);
  perform public.forge_staff_user_ticket(p_org, p_ticket_id);
  if p_user = p_actor then
    raise exception 'Reset your own password from the sign-in page.' using errcode = '55000';
  end if;
  if exists (select 1 from public.forge_platform_users where user_id = p_user and is_active) then
    raise exception 'Forge staff accounts can''t be reset from here.' using errcode = '55000';
  end if;
  if not exists (select 1 from public.organization_memberships where organization_id = p_org and user_id = p_user and is_active) then
    raise exception 'That person isn''t an active member of this company.' using errcode = 'P0002';
  end if;
  select email into v_email from public.users where user_id = p_user limit 1;
  if coalesce(v_email, '') = '' then
    raise exception 'That person has no email address.' using errcode = '55000';
  end if;
  return lower(v_email);
end;
$$;

-- Open help requests for one company, for Forge Admin's picker.
create or replace function public.forge_staff_open_tickets(p_actor uuid, p_org uuid)
returns table (id uuid, ticket_number text, subject text, status text)
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  perform public.forge_staff_user_actor(p_actor);
  return query
    select t.id, t.ticket_number::text, t.subject::text, t.status::text from public.forge_support_tickets t
    where t.organization_id = p_org and t.deleted_at is null and t.status not in ('resolved', 'closed')
    order by t.updated_at desc
    limit 50;
end;
$$;

do $$
declare
  f text;
begin
  foreach f in array array[
    'forge_staff_user_actor(uuid)', 'forge_staff_user_ticket(uuid, uuid)', 'forge_staff_user_is_admin(uuid, uuid)',
    'forge_staff_user_keep_admin(uuid, uuid)', 'forge_staff_user_record(uuid, uuid, uuid, text, uuid, text, text, jsonb, jsonb)',
    'forge_staff_user_name(uuid)', 'forge_staff_add_member(uuid, uuid, uuid, text, text, uuid)',
    'forge_staff_set_member_active(uuid, uuid, uuid, uuid, boolean)', 'forge_staff_set_member_roles(uuid, uuid, uuid, uuid, uuid[])',
    'forge_staff_record_user_action(uuid, uuid, uuid, uuid, text)', 'forge_staff_user_email(uuid, uuid, uuid, uuid)',
    'forge_staff_open_tickets(uuid, uuid)'
  ] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end;
$$;
