-- Messaging and text-message functions are for the server only. 20261205100000 and 20261205110000 took them away from
-- everyone else by looking them up in the schema named 'public'. Off Supabase the tables and functions live in another
-- schema, so nothing matched there and anyone who could reach the database API could run them. This repeats the step for
-- the schema the app is really in. On Supabase it changes nothing.
do $$
declare
  v_fn regprocedure;
  v_count integer := 0;
begin
  for v_fn in
    select p.oid::regprocedure from pg_proc p
    where p.pronamespace = (select c.relnamespace from pg_class c where c.oid = 'public.forge_personnel'::regclass)
      and (p.proname like 'forge\_msg\_%' or p.proname like 'forge\_sms\_%')
  loop
    execute format('revoke all on function %s from public, anon, authenticated', v_fn);
    execute format('grant execute on function %s to service_role', v_fn);
    v_count := v_count + 1;
  end loop;

  if v_count = 0 then
    raise exception 'No messaging functions were found to restrict.';
  end if;
end;
$$;
