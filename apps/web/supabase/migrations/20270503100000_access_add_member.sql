-- Add a user to a company from Forge Creator.
--
-- 2.0 had no way to put a person in a company: sign-in creates the 2.0 user, but only the company's creator and the 1.0
-- copy got a membership. This adds the membership and a role by email. Somebody who has never opened 2.0 gets their user
-- now; forge_identity_link_user finds it by that email when they first sign in. Logins and passwords stay with 1.0.

create or replace function public.forge_access_add_member(
  p_actor_user_id uuid,
  p_organization_id uuid,
  p_email text,
  p_name text,
  p_role_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_name text := nullif(btrim(coalesce(p_name, '')), '');
  v_user_id uuid;
  v_active boolean;
  v_result text;
  v_roles jsonb;
  v_supabase_auth boolean;
begin
  if v_email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' or char_length(v_email) > 254 then
    raise exception 'Enter a valid email address.' using errcode = '22023';
  end if;
  if char_length(v_name) > 200 then
    raise exception 'Keep the name to 200 characters.' using errcode = '22023';
  end if;
  if not exists (select 1 from public.organizations o where o.id = p_organization_id) then
    raise exception 'That company no longer exists.' using errcode = '22023';
  end if;
  if not exists (select 1 from public.forge_tenant_roles r where r.id = p_role_id and r.organization_id = p_organization_id and r.is_active) then
    raise exception 'Choose one of this company''s active roles.' using errcode = '22023';
  end if;

  -- Two people adding the same email at once make one user.
  perform pg_advisory_xact_lock(hashtextextended('forge_access_add_member:' || v_email, 0));

  -- The one who has signed in, if the email is on more than one user.
  select u.user_id into v_user_id
  from public.users u
  where lower(u.email) = v_email
  order by exists (select 1 from public.forge_identity_links l where l.user_id = u.user_id) desc, u.id
  limit 1;

  if v_user_id is null then
    if v_name is null then
      raise exception 'Enter the person''s name.' using errcode = '22023';
    end if;

    v_user_id := gen_random_uuid();

    -- As forge_identity_link_user does: Supabase Auth's table has token columns, the Aurora stand-in doesn't.
    select exists (
      select 1 from pg_catalog.pg_attribute a
      where a.attrelid = 'auth.users'::regclass and a.attname = 'confirmation_token' and a.attnum > 0 and not a.attisdropped
    ) into v_supabase_auth;

    if v_supabase_auth then
      execute 'insert into auth.users (id, aud, role, email, raw_user_meta_data, email_confirmed_at, created_at, updated_at,
                 confirmation_token, recovery_token, email_change_token_new, email_change)
               values ($1, ''authenticated'', ''authenticated'', $2, $3, now(), now(), now(), '''', '''', '''', '''')'
        using v_user_id, v_email, jsonb_build_object('name', v_name, 'email', v_email);
    else
      execute 'insert into auth.users (id, email, raw_user_meta_data, email_confirmed_at, created_at, updated_at)
               values ($1, $2, $3, now(), now(), now())'
        using v_user_id, v_email, jsonb_build_object('name', v_name, 'email', v_email);
    end if;

    insert into public.users (user_id, name, email)
    select v_user_id, v_name, v_email
    where not exists (select 1 from public.users u where u.user_id = v_user_id);
  end if;

  select m.is_active into v_active
  from public.organization_memberships m
  where m.organization_id = p_organization_id and m.user_id = v_user_id
  for update;

  if v_active then
    raise exception 'That person is already in this company.' using errcode = '23505';
  end if;

  if v_active is null then
    insert into public.organization_memberships (organization_id, user_id, role, is_active)
    values (p_organization_id, v_user_id, 'member', true);
    v_result := 'added';
  else
    -- Back as a member with the role chosen now, and none of the roles, exceptions or locations from before.
    select coalesce(jsonb_agg(r.role_id), '[]'::jsonb) into v_roles
    from public.forge_tenant_user_roles r
    where r.organization_id = p_organization_id and r.user_id = v_user_id;

    update public.organization_memberships
    set is_active = true, role = 'member', updated_at = now()
    where organization_id = p_organization_id and user_id = v_user_id;
    delete from public.forge_tenant_user_roles where organization_id = p_organization_id and user_id = v_user_id;
    delete from public.forge_user_permission_overrides where organization_id = p_organization_id and user_id = v_user_id;
    delete from public.forge_tenant_user_location_access where organization_id = p_organization_id and user_id = v_user_id;
    delete from public.forge_tenant_user_division_access where organization_id = p_organization_id and user_id = v_user_id;
    v_result := 'reactivated';
  end if;

  insert into public.forge_tenant_user_roles (organization_id, user_id, role_id) values (p_organization_id, v_user_id, p_role_id);

  insert into public.forge_creator_audit_log (actor_user_id, organization_id, action, entity_type, entity_id, before_value, after_value)
  values (
    p_actor_user_id, p_organization_id, 'tenant_user.' || v_result, 'tenant_user', v_user_id::text,
    case when v_result = 'reactivated' then jsonb_build_object('roles', v_roles) end,
    jsonb_build_object('email', v_email, 'roles', jsonb_build_array(p_role_id))
  );

  return jsonb_build_object(
    'user_id', v_user_id,
    'result', v_result,
    'signed_in_before', exists (select 1 from public.forge_identity_links l where l.user_id = v_user_id)
  );
end;
$$;

revoke all on function public.forge_access_add_member(uuid, uuid, text, text, uuid) from public, anon, authenticated;
grant execute on function public.forge_access_add_member(uuid, uuid, text, text, uuid) to service_role;
