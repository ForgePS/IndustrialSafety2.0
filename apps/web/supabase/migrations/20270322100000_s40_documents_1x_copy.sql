-- Port slice 40: 1.0's Document Control in 2.0, and documents on equipment.
--
-- A version copied from 1.0 is read where 1.0 stored it (storage_bucket 'forge-1x-documents'), as training materials and
-- DOT files already are. forge_asset_documents is new: 1.0 kept links from equipment to documents, and 2.0 had no place
-- for them. The app shows a linked document only to people who may open it in Document Control.

alter table public.forge_document_versions add column if not exists storage_bucket text not null default 'forge-documents';

alter table public.forge_document_versions drop constraint if exists forge_document_versions_storage_bucket_check;
alter table public.forge_document_versions add constraint forge_document_versions_storage_bucket_check
  check (storage_bucket in ('forge-documents', 'forge-1x-documents'));

-- ---------------------------------------------------------------------------
-- Documents on equipment
-- ---------------------------------------------------------------------------

create table if not exists public.forge_asset_documents (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  asset_id uuid not null references public.forge_assets(id) on delete cascade,
  document_id uuid not null references public.forge_documents(id) on delete cascade,
  -- What the document is to the equipment, e.g. "Operator manual".
  link_role text check (link_role is null or char_length(btrim(link_role)) between 1 and 120),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (asset_id, document_id)
);

create index if not exists forge_asset_documents_document_idx on public.forge_asset_documents (document_id);

create or replace function public.forge_asset_documents_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if not exists (select 1 from public.forge_assets a where a.id = new.asset_id and a.organization_id = new.organization_id) then
    raise exception 'The equipment is not in this organization.';
  end if;
  if not exists (select 1 from public.forge_documents d where d.id = new.document_id and d.organization_id = new.organization_id) then
    raise exception 'The document is not in this organization.';
  end if;
  return new;
end;
$$;

drop trigger if exists forge_asset_documents_guard on public.forge_asset_documents;
create trigger forge_asset_documents_guard
before insert or update on public.forge_asset_documents
for each row execute function public.forge_asset_documents_guard();

-- Read and written by the server only, which checks the equipment's and the document's access.
alter table public.forge_asset_documents enable row level security;
revoke all on public.forge_asset_documents from public, anon, authenticated;
grant all on public.forge_asset_documents to service_role;
revoke all on function public.forge_asset_documents_guard() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- The copy's modules
-- ---------------------------------------------------------------------------

-- Added to the modules the check already allows (as 20270173100000_s37a_fleet_1x_copy does), so a module another
-- migration added isn't dropped.
do $$
declare
  v_table regclass := to_regclass('forge_legacy_module_cutover');
  v_modules text[];
begin
  select array(
    select distinct module
    from (
      select unnest(string_to_array(btrim(q[1], '{}'), ',')) as module
      from pg_constraint c, regexp_matches(pg_get_constraintdef(c.oid), '''([^'']*)''', 'g') q
      where c.conrelid = v_table and c.conname = 'forge_legacy_module_cutover_module_check'
      union all
      select 'documents'
    ) m
    order by module
  ) into v_modules;

  execute format('alter table %s drop constraint if exists forge_legacy_module_cutover_module_check', v_table);
  execute format('alter table %s add constraint forge_legacy_module_cutover_module_check check (module = any (%L::text[]))', v_table, v_modules);
end;
$$;
