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
  where c.table_schema = (
    select n.nspname from pg_catalog.pg_namespace n
    join pg_catalog.pg_class r on r.relnamespace = n.oid
    where r.oid = 'public.organizations'::regclass
  ) and c.column_name = 'organization_id'
    and c.table_name not in ('forge_creator_audit_log', 'forge_tenant_deletion_requests')
  order by 1;
$$;
