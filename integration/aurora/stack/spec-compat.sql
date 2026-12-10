-- Local stack only, never on Aurora. Some Playwright specs prepare fixtures with psql, written for
-- Supabase (public.*, auth.users, the supabase_admin login). Here 2.0 lives in forge2, so this adds
-- the names those specs use: a view in public for every forge2 table and view, auth.users over
-- forge2_auth.users, and a supabase_admin superuser. Simple views are updatable, so the specs'
-- inserts, updates and deletes reach forge2. 2.0 itself never sees these: PostgREST serves only
-- forge2 and every 2.0 role's search_path is forge2, forge2_ext.
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'supabase_admin') then
    create role supabase_admin login superuser;
  end if;
end
$$;

-- Some specs clean up uploads by deleting Supabase Storage rows. Files live in MinIO here, so this
-- empty table only lets those statements run.
create schema if not exists storage;
create table if not exists storage.objects (bucket_id text, name text, metadata jsonb);

create schema if not exists auth;
create or replace view auth.users as select * from forge2_auth.users;
create or replace view auth.identities as select * from forge2_auth.identities;

do $$
declare
  rel record;
begin
  for rel in
    select c.relname from pg_class c
    where c.relnamespace = 'forge2'::regnamespace and c.relkind in ('r', 'v', 'p', 'm')
      and c.relname <> 'schema_migrations'
  loop
    execute format('create or replace view public.%I as select * from forge2.%I', rel.relname, rel.relname);
  end loop;
end
$$;

-- Functions the specs call as public.<name>(...): a wrapper with the same arguments (and defaults)
-- that calls the forge2 function (RETURNS TABLE included). Functions with OUT, INOUT or VARIADIC arguments, polymorphic
-- types or trigger results get none; no spec calls one.
do $$
declare
  fn record;
  call_args text;
  ret text;
begin
  for fn in
    select p.oid, p.proname, p.pronargs, p.proretset, p.prorettype,
      pg_get_function_arguments(p.oid) as args,
      pg_get_function_result(p.oid) as result
    from pg_proc p
    where p.pronamespace = 'forge2'::regnamespace and p.prokind = 'f'
      and p.prorettype not in ('trigger'::regtype, 'event_trigger'::regtype)
      and (p.proargmodes is null or p.proargmodes::text[] <@ array['i', 't'])
      and not exists (select 1 from unnest(p.proargtypes::oid[]) t where t in ('anyelement'::regtype, 'anyarray'::regtype, 'anynonarray'::regtype, 'anyenum'::regtype, 'anycompatible'::regtype))
      and p.prorettype not in ('anyelement'::regtype, 'anyarray'::regtype)
  loop
    select coalesce(string_agg('$' || i, ', ' order by i), '') into call_args from generate_series(1, fn.pronargs) i;
    ret := case when fn.proretset then format('select * from forge2.%I(%s)', fn.proname, call_args)
                when fn.prorettype = 'void'::regtype then format('select forge2.%I(%s)', fn.proname, call_args)
                else format('select forge2.%I(%s)', fn.proname, call_args) end;
    begin
      execute format('create or replace function public.%I(%s) returns %s language sql as %L', fn.proname, fn.args, fn.result, ret);
    exception when others then
      raise notice 'no public wrapper for forge2.%: %', fn.proname, sqlerrm;
    end;
  end loop;
end
$$;

-- Unqualified names resolve to forge2 for the spec logins as well.
alter role supabase_admin set search_path = public, forge2, forge2_ext;
alter role postgres set search_path = public, forge2, forge2_ext;
