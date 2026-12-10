-- On 1.0's Aurora, 2.0's users live in forge2_auth.users, the platform shim's stand-in for Supabase Auth. Its
-- cognito_sub column says which Cognito user a row stands for, but forge_identity_link_user never filled it in: rows
-- created by Cognito sign-in, and by the 1.0 copy (scripts/legacy-migration/migrate-tenant.cjs), which links users
-- through this same function, had no Cognito subject on them.
--
-- Now a user created here records the subject, and an existing user linked by email gets it too when it has none.
-- Which table shape is in use is read from auth.users itself (written as a name, so the Aurora translation points it
-- at forge2_auth.users); before, the check looked up a schema literally named 'auth', which on Aurora only gave the
-- right answer because no such schema exists there. On Supabase nothing changes.

create or replace function public.forge_identity_link_user(
  p_provider text,
  p_subject text,
  p_email text,
  p_name text
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_email text := nullif(lower(btrim(coalesce(p_email, ''))), '');
  v_name text := nullif(btrim(coalesce(p_name, '')), '');
  v_user_id uuid;
  v_supabase_auth boolean;
  v_has_cognito_sub boolean;
begin
  if p_provider is distinct from 'cognito' or coalesce(btrim(p_subject), '') = '' then
    raise exception 'A provider and subject are required.' using errcode = '22023';
  end if;

  -- A first page load sends several requests at once; link each subject once.
  perform pg_advisory_xact_lock(hashtextextended('forge_identity_link:' || p_provider || ':' || p_subject, 0));

  select l.user_id into v_user_id
  from public.forge_identity_links l
  where l.provider = p_provider and l.subject = p_subject;

  if v_user_id is not null then
    update public.forge_identity_links
    set last_seen_at = now(), email = coalesce(v_email, email)
    where provider = p_provider and subject = p_subject;

    return v_user_id;
  end if;

  -- Supabase Auth's table has token columns; the Aurora stand-in has cognito_sub instead.
  select
    bool_or(a.attname = 'confirmation_token'),
    bool_or(a.attname = 'cognito_sub')
  into v_supabase_auth, v_has_cognito_sub
  from pg_catalog.pg_attribute a
  where a.attrelid = 'auth.users'::regclass and a.attnum > 0 and not a.attisdropped;

  if v_email is not null then
    select u.user_id into v_user_id
    from public.users u
    where lower(u.email) = v_email
      and not exists (
        select 1 from public.forge_identity_links l
        where l.provider = p_provider and l.user_id = u.user_id
      )
    order by u.id
    limit 1;

    if v_user_id is not null and coalesce(v_has_cognito_sub, false) then
      execute 'update auth.users set cognito_sub = $2, updated_at = now() where id = $1 and cognito_sub is null'
        using v_user_id, p_subject;
    end if;
  end if;

  if v_user_id is null then
    if v_email is null then
      raise exception 'An email is required to create a user.' using errcode = '22023';
    end if;

    v_user_id := gen_random_uuid();

    if coalesce(v_supabase_auth, false) then
      execute 'insert into auth.users (id, aud, role, email, raw_user_meta_data, email_confirmed_at, created_at, updated_at,
                 confirmation_token, recovery_token, email_change_token_new, email_change)
               values ($1, ''authenticated'', ''authenticated'', $2, $3, now(), now(), now(), '''', '''', '''', '''')'
        using v_user_id, v_email, jsonb_build_object('name', v_name, 'email', v_email);
    elsif coalesce(v_has_cognito_sub, false) then
      execute 'insert into auth.users (id, cognito_sub, email, raw_user_meta_data, email_confirmed_at, created_at, updated_at)
               values ($1, $4, $2, $3, now(), now(), now())'
        using v_user_id, v_email, jsonb_build_object('name', v_name, 'email', v_email), p_subject;
    else
      execute 'insert into auth.users (id, email, raw_user_meta_data, email_confirmed_at, created_at, updated_at)
               values ($1, $2, $3, now(), now(), now())'
        using v_user_id, v_email, jsonb_build_object('name', v_name, 'email', v_email);
    end if;

    -- The directory row; a trigger on auth.users may already have written it.
    insert into public.users (user_id, name, email)
    select v_user_id, v_name, v_email
    where not exists (select 1 from public.users u where u.user_id = v_user_id);
  end if;

  insert into public.forge_identity_links (provider, subject, user_id, email)
  values (p_provider, p_subject, v_user_id, v_email);

  return v_user_id;
end;
$$;

revoke all on function public.forge_identity_link_user(text, text, text, text) from public, anon, authenticated;
grant execute on function public.forge_identity_link_user(text, text, text, text) to service_role;
