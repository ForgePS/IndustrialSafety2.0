-- Consolidation phase 4: copying a company's 1.0 (Forge Platform) records into 2.0.
--
-- The copy itself is scripts/legacy-migration/migrate-tenant.cjs. These tables record what it did, so that a copy can
-- be run again without duplicating anything, checked against 1.0 by counts, and then switched over one module at a
-- time. Only the server (and the operator's database login) can read or write them.

-- ---------------------------------------------------------------------------
-- Runs: one row per plan or apply, with its counts and problems.
-- ---------------------------------------------------------------------------

create table if not exists public.forge_legacy_migration_runs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  source_system text not null default 'forge_1x' check (source_system = 'forge_1x'),
  source_tenant_id uuid not null,
  modules text[] not null check (cardinality(modules) > 0),
  mode text not null check (mode in ('apply', 'verify')),
  status text not null default 'running' check (status in ('running', 'succeeded', 'failed')),
  counts jsonb not null default '{}'::jsonb,
  problems jsonb not null default '[]'::jsonb,
  operator text not null check (btrim(operator) <> ''),
  started_at timestamptz not null default now(),
  finished_at timestamptz
);

create index if not exists forge_legacy_migration_runs_org_idx on public.forge_legacy_migration_runs (organization_id, started_at desc);

-- ---------------------------------------------------------------------------
-- Links: every 1.0 record copied, and the 2.0 record it became. A record is copied once; running again skips it.
-- The 1.0 row is kept as it was (snapshot), so nothing that 2.0 has no column for is lost.
-- ---------------------------------------------------------------------------

create table if not exists public.forge_legacy_links (
  organization_id uuid not null references public.organizations(id) on delete cascade,
  source_system text not null default 'forge_1x' check (source_system = 'forge_1x'),
  source_tenant_id uuid not null,
  source_table text not null check (source_table ~ '^[a-z][a-z0-9_]*$'),
  source_id text not null check (btrim(source_id) <> ''),
  target_table text not null check (target_table ~ '^[a-z][a-z0-9_.]*$'),
  target_id uuid not null,
  run_id uuid not null references public.forge_legacy_migration_runs(id),
  source_updated_at timestamptz,
  snapshot jsonb not null default '{}'::jsonb,
  migrated_at timestamptz not null default now(),
  primary key (organization_id, source_table, source_id, target_table)
);

create unique index if not exists forge_legacy_links_target_uidx on public.forge_legacy_links (target_table, target_id, source_table);
create index if not exists forge_legacy_links_run_idx on public.forge_legacy_links (run_id);

-- One 1.0 company goes to one 2.0 company, and the reverse.
create or replace function public.forge_guard_legacy_tenant_pairing()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if exists (
    select 1 from public.forge_legacy_migration_runs r
    where r.id <> new.id
      and ((r.source_tenant_id = new.source_tenant_id and r.organization_id <> new.organization_id)
        or (r.organization_id = new.organization_id and r.source_tenant_id <> new.source_tenant_id))
  ) then
    raise exception 'This 1.0 company and 2.0 company are already paired with a different company.' using errcode = '23505';
  end if;

  return new;
end $$;

drop trigger if exists forge_guard_legacy_tenant_pairing on public.forge_legacy_migration_runs;
create trigger forge_guard_legacy_tenant_pairing
before insert on public.forge_legacy_migration_runs
for each row execute function public.forge_guard_legacy_tenant_pairing();

-- ---------------------------------------------------------------------------
-- Cutover: a module switched to 2.0 for a company, after a verify run with matching counts.
-- ---------------------------------------------------------------------------

create table if not exists public.forge_legacy_module_cutover (
  organization_id uuid not null references public.organizations(id) on delete cascade,
  module text not null check (module in ('structure', 'users', 'personnel', 'incidents', 'osha')),
  source_tenant_id uuid not null,
  verified_run_id uuid not null references public.forge_legacy_migration_runs(id),
  switched_by text not null check (btrim(switched_by) <> ''),
  switched_at timestamptz not null default now(),
  primary key (organization_id, module)
);

create or replace function public.forge_guard_legacy_cutover()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_run public.forge_legacy_migration_runs%rowtype;
begin
  select * into v_run from public.forge_legacy_migration_runs where id = new.verified_run_id;

  if v_run.mode <> 'verify' or v_run.status <> 'succeeded' or v_run.organization_id <> new.organization_id
     or v_run.source_tenant_id <> new.source_tenant_id or not (new.module = any (v_run.modules)) then
    raise exception 'A module can only be switched after a successful verify run that covers it.' using errcode = '23514';
  end if;

  return new;
end $$;

drop trigger if exists forge_guard_legacy_cutover on public.forge_legacy_module_cutover;
create trigger forge_guard_legacy_cutover
before insert or update on public.forge_legacy_module_cutover
for each row execute function public.forge_guard_legacy_cutover();

-- ---------------------------------------------------------------------------
-- Access: server only.
-- ---------------------------------------------------------------------------

alter table public.forge_legacy_migration_runs enable row level security;
alter table public.forge_legacy_links enable row level security;
alter table public.forge_legacy_module_cutover enable row level security;

revoke all on public.forge_legacy_migration_runs, public.forge_legacy_links, public.forge_legacy_module_cutover from public, anon, authenticated;
grant select, insert, update, delete on public.forge_legacy_migration_runs, public.forge_legacy_links, public.forge_legacy_module_cutover to service_role;

revoke all on function public.forge_guard_legacy_tenant_pairing() from public, anon, authenticated;
revoke all on function public.forge_guard_legacy_cutover() from public, anon, authenticated;
