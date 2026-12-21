-- Port slice 33: Executive Walkthrough.
--
-- 1.0 presented the whole platform to leadership as a narrated, scene-by-scene walkthrough (legacy/forge-platform:
-- industrial_executive_walkthrough_settings, industrial_executive_walkthrough_narration,
-- industrial_executive_walkthrough_render_tokens, and Walkthrough Studio's walkthrough_* tables, /presentation,
-- /settings/presentation, /w/[token] and /walkthrough/[token]). This slice carries over:
--   - Presentation settings for each company: on or off, narration voice and speed, captions, intro and outro cards,
--     closing text, and per-scene narration changes (1.0 scene_overrides). The script itself lives in the app
--     (src/lib/forgeWalkthroughScript.ts), as 1.0's lived in @forge/contracts.
--   - Share links: a public link that plays the presentation to someone without an account. 1.0's links had an
--     8-character public code; here the link carries 256 random bits and only their SHA-256 is kept. Every link
--     expires (at most 90 days), can be revoked, can ask for a PIN (kept as a salted scrypt hash, not 1.0's plain
--     SHA-256), and opening and PIN guesses are rate limited per address.
--   - Walkthrough events (started, completed, share opened) for the studio's counts.
--   - The presentation.* permissions and the Executive Walkthrough menu entry.
-- Narration audio (1.0's Polly voices) and MP4 export with its render tokens follow in 33b.
-- See docs/PORT_S33_EXECUTIVE_WALKTHROUGH.md.
-- The server writes these rows (service role) after checking the permission; the rules below hold whatever writes.

-- ---------------------------------------------------------------------------
-- Feature and menu
-- ---------------------------------------------------------------------------

insert into public.forge_feature_registry
  (feature_key, name, description, category, feature_type, platform_state, tenant_configurable, location_configurable, user_configurable, requires_entitlement, is_sensitive, sort_order)
values
  ('executive_walkthrough', 'Executive Walkthrough', 'A narrated walkthrough of the platform for leadership, with share links for people outside the company.', 'Analytics', 'module', 'enabled', true, false, true, true, false, 262)
on conflict (feature_key) do update
set name = excluded.name, description = excluded.description, platform_state = excluded.platform_state, updated_at = now();

insert into public.forge_plan_entitlements (plan_id, feature_id, enabled)
select p.id, f.id, true
from public.forge_plans p
cross join public.forge_feature_registry f
where p.plan_key in ('internal-demo', 'enterprise') and f.feature_key = 'executive_walkthrough'
on conflict (plan_id, feature_id) do update set enabled = excluded.enabled;

insert into public.forge_experience_elements
  (element_key, feature_id, element_type, name, default_label, default_description, route, component_key, category, sort_order, platform_enabled, protection_level, tenant_edit_mode, location_edit_mode, user_edit_mode, can_hide, can_rename, can_reorder, can_duplicate, can_delete, settings)
select 'nav.executive_walkthrough', f.id, 'menu', 'Executive Walkthrough', 'Executive Walkthrough', 'A narrated walkthrough of the platform for leadership.', '/presentation', 'executive_walkthrough', 'System Tools', 262, true,
  'configurable', 'presentation', 'presentation', 'preference', true, true, true, false, false,
  '{"route_live": true, "required_permission": "presentation.view"}'::jsonb
from public.forge_feature_registry f
where f.feature_key = 'executive_walkthrough'
on conflict (element_key) do update
set feature_id = excluded.feature_id, route = excluded.route, category = excluded.category,
    default_description = excluded.default_description, sort_order = excluded.sort_order,
    settings = coalesce(public.forge_experience_elements.settings, '{}'::jsonb) || excluded.settings,
    updated_at = now();

-- ---------------------------------------------------------------------------
-- Presentation settings
-- ---------------------------------------------------------------------------

-- Narration voices offered, as 1.0's walkthrough voice profiles (Polly voices; 33b speaks with them).
create or replace function public.forge_walkthrough_voice_ok(p_voice text)
returns boolean
language sql
immutable
set search_path = public
as $$
  select p_voice in ('forge-female-warm', 'forge-female-executive', 'forge-female-southern',
                     'forge-male-professional', 'forge-male-conversational', 'forge-male-executive');
$$;

-- Scene changes: { "<scene id>": { "narrationText"?: text, "durationMs"?: 5000..120000, "hidden"?: boolean } }.
create or replace function public.forge_walkthrough_overrides_ok(p_overrides jsonb)
returns boolean
language plpgsql
immutable
set search_path = public
as $$
declare
  v_key text;
  v_value jsonb;
begin
  if p_overrides is null or jsonb_typeof(p_overrides) <> 'object' then return false; end if;
  if pg_column_size(p_overrides) > 131072 then return false; end if;
  for v_key, v_value in select key, value from jsonb_each(p_overrides) loop
    if v_key !~ '^[a-z0-9-]{1,80}$' or jsonb_typeof(v_value) <> 'object' then return false; end if;
    if exists (select 1 from jsonb_object_keys(v_value) k where k not in ('narrationText', 'durationMs', 'hidden')) then return false; end if;
    if v_value ? 'narrationText' and (jsonb_typeof(v_value->'narrationText') <> 'string'
       or length(btrim(v_value->>'narrationText')) not between 1 and 2000) then return false; end if;
    if v_value ? 'durationMs' and (jsonb_typeof(v_value->'durationMs') <> 'number'
       or (v_value->>'durationMs')::numeric not between 5000 and 120000) then return false; end if;
    if v_value ? 'hidden' and jsonb_typeof(v_value->'hidden') <> 'boolean' then return false; end if;
  end loop;
  return true;
end;
$$;

create table if not exists public.forge_walkthrough_settings (
  organization_id uuid primary key references public.organizations(id) on delete cascade,
  enabled boolean not null default true,
  voice_profile text not null default 'forge-male-conversational' check (public.forge_walkthrough_voice_ok(voice_profile)),
  narration_speed integer not null default 100 check (narration_speed between 90 and 115),
  captions_default boolean not null default true,
  include_intro boolean not null default true,
  include_outro boolean not null default true,
  closing_text text check (closing_text is null or length(btrim(closing_text)) between 1 and 500),
  scene_overrides jsonb not null default '{}'::jsonb check (public.forge_walkthrough_overrides_ok(scene_overrides)),
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.forge_walkthrough_settings is
  'Port slice 33: a company''s Executive Walkthrough settings (1.0 industrial_executive_walkthrough_settings). '
  'Write through forge_walkthrough_save_settings.';

-- Saves the whole settings row in one step; fields left out keep their value. Returns the saved row.
create or replace function public.forge_walkthrough_save_settings(p_organization_id uuid, p_user_id uuid, p_settings jsonb)
returns public.forge_walkthrough_settings
language plpgsql
set search_path = public
as $$
declare
  v_row public.forge_walkthrough_settings;
begin
  if p_organization_id is null or p_settings is null or jsonb_typeof(p_settings) <> 'object' then
    raise exception 'Send the settings to save.' using errcode = '22023';
  end if;
  if exists (select 1 from jsonb_object_keys(p_settings) k
             where k not in ('enabled', 'voice_profile', 'narration_speed', 'captions_default', 'include_intro',
                             'include_outro', 'closing_text', 'scene_overrides')) then
    raise exception 'Unknown walkthrough setting.' using errcode = '22023';
  end if;
  if p_settings ? 'scene_overrides' and not public.forge_walkthrough_overrides_ok(p_settings->'scene_overrides') then
    raise exception 'Scene changes need narration of 1 to 2000 characters and a length of 5 to 120 seconds.' using errcode = '22023';
  end if;
  if p_settings ? 'voice_profile' and not public.forge_walkthrough_voice_ok(p_settings->>'voice_profile') then
    raise exception 'Choose one of the narration voices.' using errcode = '22023';
  end if;

  insert into public.forge_walkthrough_settings (organization_id, updated_by)
  values (p_organization_id, p_user_id)
  on conflict (organization_id) do nothing;

  update public.forge_walkthrough_settings s
  set enabled = coalesce((p_settings->>'enabled')::boolean, s.enabled),
      voice_profile = coalesce(p_settings->>'voice_profile', s.voice_profile),
      narration_speed = coalesce((p_settings->>'narration_speed')::integer, s.narration_speed),
      captions_default = coalesce((p_settings->>'captions_default')::boolean, s.captions_default),
      include_intro = coalesce((p_settings->>'include_intro')::boolean, s.include_intro),
      include_outro = coalesce((p_settings->>'include_outro')::boolean, s.include_outro),
      closing_text = case when p_settings ? 'closing_text' then nullif(btrim(p_settings->>'closing_text'), '') else s.closing_text end,
      scene_overrides = coalesce(p_settings->'scene_overrides', s.scene_overrides),
      updated_by = p_user_id,
      updated_at = now()
  where s.organization_id = p_organization_id
  returning * into v_row;

  return v_row;
end;
$$;

-- ---------------------------------------------------------------------------
-- Share links
-- ---------------------------------------------------------------------------

create table if not exists public.forge_walkthrough_share_links (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  label text not null check (length(btrim(label)) between 1 and 120),
  token_hash text not null check (token_hash ~ '^[0-9a-f]{64}$'),
  pin_hash text check (pin_hash is null or pin_hash ~ '^scrypt\$[0-9a-f]{32}\$[0-9a-f]{128}$'),
  allow_chapter_navigation boolean not null default true,
  expires_at timestamptz not null,
  revoked_at timestamptz,
  revoked_by uuid references auth.users(id) on delete set null,
  view_count integer not null default 0 check (view_count >= 0),
  last_viewed_at timestamptz,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  constraint forge_walkthrough_share_expiry check (expires_at > created_at and expires_at <= created_at + interval '90 days')
);

create unique index if not exists forge_walkthrough_share_token_uidx on public.forge_walkthrough_share_links (token_hash);
create index if not exists forge_walkthrough_share_org_idx on public.forge_walkthrough_share_links (organization_id, created_at desc);

comment on table public.forge_walkthrough_share_links is
  'Port slice 33: a public link that plays a company''s Executive Walkthrough (1.0 walkthrough_share_links). Only the '
  'SHA-256 of the link''s token is kept. Create with forge_walkthrough_create_share_link, revoke with '
  'forge_walkthrough_revoke_share_link, open with forge_walkthrough_open_share.';

-- A link's company, token, PIN and maker never change; a revoked link stays revoked; links are revoked, not deleted.
create or replace function public.forge_walkthrough_share_rules()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'DELETE' then
    -- Deleting the company takes its links with it; otherwise links are revoked, never deleted.
    if exists (select 1 from public.organizations where id = old.organization_id) then
      raise exception 'Share links are revoked, not deleted.' using errcode = '42501';
    end if;
    return old;
  end if;
  if new.organization_id <> old.organization_id or new.token_hash <> old.token_hash
     or new.pin_hash is distinct from old.pin_hash or new.created_by is distinct from old.created_by
     or new.created_at <> old.created_at then
    raise exception 'A share link''s company, token, PIN and maker don''t change.' using errcode = '42501';
  end if;
  if old.revoked_at is not null and (new.revoked_at is null or new.revoked_at <> old.revoked_at) then
    raise exception 'A revoked share link stays revoked.' using errcode = '42501';
  end if;
  if new.expires_at > old.expires_at then
    raise exception 'A share link''s expiry can only move earlier.' using errcode = '42501';
  end if;
  return new;
end;
$$;

drop trigger if exists forge_walkthrough_share_rules on public.forge_walkthrough_share_links;
create trigger forge_walkthrough_share_rules
  before update or delete on public.forge_walkthrough_share_links
  for each row execute function public.forge_walkthrough_share_rules();

-- ---------------------------------------------------------------------------
-- Events (append-only)
-- ---------------------------------------------------------------------------

create table if not exists public.forge_walkthrough_events (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  kind text not null check (kind in ('started', 'completed', 'share_created', 'share_revoked', 'share_opened')),
  share_link_id uuid references public.forge_walkthrough_share_links(id) on delete cascade,
  user_id uuid references auth.users(id) on delete set null,
  scene_count integer check (scene_count is null or scene_count between 0 and 500),
  created_at timestamptz not null default now(),
  constraint forge_walkthrough_event_link check ((kind like 'share_%') = (share_link_id is not null))
);

create index if not exists forge_walkthrough_events_org_idx on public.forge_walkthrough_events (organization_id, kind, created_at desc);

comment on table public.forge_walkthrough_events is
  'Port slice 33: Executive Walkthrough events for the studio''s counts (1.0 walkthrough_events). Append-only.';

create or replace function public.forge_walkthrough_event_rules()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_org uuid;
begin
  if tg_op <> 'INSERT' then
    raise exception 'Walkthrough events don''t change.' using errcode = '42501';
  end if;
  if new.share_link_id is not null then
    select organization_id into v_org from public.forge_walkthrough_share_links where id = new.share_link_id;
    if v_org is distinct from new.organization_id then
      raise exception 'The share link belongs to another company.' using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists forge_walkthrough_event_rules on public.forge_walkthrough_events;
create trigger forge_walkthrough_event_rules
  before insert or update on public.forge_walkthrough_events
  for each row execute function public.forge_walkthrough_event_rules();

-- ---------------------------------------------------------------------------
-- Rate limits for the public link
-- ---------------------------------------------------------------------------

-- bucket_key is the SHA-256 of the visitor's address (and, for PINs, the link): no address is stored.
create table if not exists public.forge_walkthrough_rate_limits (
  bucket_key text not null check (bucket_key ~ '^[0-9a-f]{64}$'),
  kind text not null check (kind in ('open', 'pin')),
  hits integer not null default 0,
  window_started_at timestamptz not null default now(),
  blocked_until timestamptz,
  primary key (bucket_key, kind)
);

-- Counts one hit; true while the bucket is under its limit. Opening: 60 per 10 minutes. PIN failures: 5 per 15
-- minutes, then blocked for 15 minutes.
create or replace function public.forge_walkthrough_rate_hit(p_bucket_key text, p_kind text)
returns boolean
language plpgsql
set search_path = public
as $$
declare
  v_row public.forge_walkthrough_rate_limits;
  v_limit integer := case p_kind when 'open' then 60 when 'pin' then 5 end;
  v_window interval := case p_kind when 'open' then interval '10 minutes' when 'pin' then interval '15 minutes' end;
begin
  if v_limit is null then raise exception 'Unknown rate limit.' using errcode = '22023'; end if;

  insert into public.forge_walkthrough_rate_limits (bucket_key, kind, hits, window_started_at)
  values (p_bucket_key, p_kind, 1, now())
  on conflict (bucket_key, kind) do update
  set hits = case when public.forge_walkthrough_rate_limits.window_started_at < now() - v_window then 1
                  else public.forge_walkthrough_rate_limits.hits + 1 end,
      window_started_at = case when public.forge_walkthrough_rate_limits.window_started_at < now() - v_window then now()
                               else public.forge_walkthrough_rate_limits.window_started_at end,
      blocked_until = case when public.forge_walkthrough_rate_limits.blocked_until < now() then null
                           else public.forge_walkthrough_rate_limits.blocked_until end
  returning * into v_row;

  if v_row.blocked_until is not null and v_row.blocked_until > now() then return false; end if;
  if v_row.hits > v_limit then
    update public.forge_walkthrough_rate_limits
    set blocked_until = now() + v_window
    where bucket_key = p_bucket_key and kind = p_kind;
    return false;
  end if;
  return true;
end;
$$;

-- Whether a PIN bucket is blocked now, without counting a hit.
create or replace function public.forge_walkthrough_rate_blocked(p_bucket_key text, p_kind text)
returns boolean
language sql
stable
set search_path = public
as $$
  select exists (
    select 1 from public.forge_walkthrough_rate_limits
    where bucket_key = p_bucket_key and kind = p_kind and blocked_until > now()
  );
$$;

-- Old buckets clear themselves as new ones arrive.
create or replace function public.forge_walkthrough_rate_sweep()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if random() < 0.02 then
    delete from public.forge_walkthrough_rate_limits
    where window_started_at < now() - interval '1 day' and (blocked_until is null or blocked_until < now());
  end if;
  return null;
end;
$$;

drop trigger if exists forge_walkthrough_rate_sweep on public.forge_walkthrough_rate_limits;
create trigger forge_walkthrough_rate_sweep
  after insert on public.forge_walkthrough_rate_limits
  for each statement execute function public.forge_walkthrough_rate_sweep();

-- ---------------------------------------------------------------------------
-- Share link functions
-- ---------------------------------------------------------------------------

-- Makes a link: at most 25 open links per company, expiring within 90 days. Returns the link.
create or replace function public.forge_walkthrough_create_share_link(
  p_organization_id uuid, p_user_id uuid, p_token_hash text, p_label text, p_expires_at timestamptz,
  p_pin_hash text default null, p_allow_chapter_navigation boolean default true)
returns public.forge_walkthrough_share_links
language plpgsql
set search_path = public
as $$
declare
  v_row public.forge_walkthrough_share_links;
begin
  perform pg_advisory_xact_lock(hashtextextended('forge_walkthrough_share:' || p_organization_id::text, 0));
  if p_expires_at is null or p_expires_at <= now() + interval '5 minutes' or p_expires_at > now() + interval '90 days' then
    raise exception 'A share link expires within 90 days.' using errcode = '22023';
  end if;
  if (select count(*) from public.forge_walkthrough_share_links
      where organization_id = p_organization_id and revoked_at is null and expires_at > now()) >= 25 then
    raise exception 'The company already has 25 open share links. Revoke one first.' using errcode = '22023';
  end if;

  insert into public.forge_walkthrough_share_links
    (organization_id, label, token_hash, pin_hash, allow_chapter_navigation, expires_at, created_by)
  values
    (p_organization_id, btrim(p_label), p_token_hash, p_pin_hash, coalesce(p_allow_chapter_navigation, true), p_expires_at, p_user_id)
  returning * into v_row;

  insert into public.forge_walkthrough_events (organization_id, kind, share_link_id, user_id)
  values (p_organization_id, 'share_created', v_row.id, p_user_id);

  return v_row;
end;
$$;

-- Revokes a company's link. Returns the link.
create or replace function public.forge_walkthrough_revoke_share_link(p_organization_id uuid, p_link_id uuid, p_user_id uuid)
returns public.forge_walkthrough_share_links
language plpgsql
set search_path = public
as $$
declare
  v_row public.forge_walkthrough_share_links;
begin
  select * into v_row from public.forge_walkthrough_share_links
  where id = p_link_id and organization_id = p_organization_id
  for update;
  if not found then raise exception 'Share link not found.' using errcode = 'P0002'; end if;
  if v_row.revoked_at is not null then raise exception 'This share link is already revoked.' using errcode = '22023'; end if;

  update public.forge_walkthrough_share_links
  set revoked_at = now(), revoked_by = p_user_id
  where id = p_link_id
  returning * into v_row;

  insert into public.forge_walkthrough_events (organization_id, kind, share_link_id, user_id)
  values (p_organization_id, 'share_revoked', v_row.id, p_user_id);

  return v_row;
end;
$$;

-- Opens a public link by its token's hash. Counts the visit against the address's limit first. Returns
-- { state: ready | limited | not_found | expired | revoked | off } and, when ready, the link and its company. The PIN
-- hash goes back to the server only (service role), which checks a PIN itself.
-- p_count_view: false for the PIN check and the logo, which belong to a visit already counted.
create or replace function public.forge_walkthrough_open_share(p_token_hash text, p_bucket_key text, p_count_view boolean default true)
returns jsonb
language plpgsql
set search_path = public
as $$
declare
  v_link public.forge_walkthrough_share_links;
  v_enabled boolean;
begin
  if not public.forge_walkthrough_rate_hit(p_bucket_key, 'open') then
    return jsonb_build_object('state', 'limited');
  end if;
  if p_token_hash is null or p_token_hash !~ '^[0-9a-f]{64}$' then
    return jsonb_build_object('state', 'not_found');
  end if;

  select * into v_link from public.forge_walkthrough_share_links where token_hash = p_token_hash;
  if not found then return jsonb_build_object('state', 'not_found'); end if;
  if v_link.revoked_at is not null then return jsonb_build_object('state', 'revoked'); end if;
  if v_link.expires_at <= now() then return jsonb_build_object('state', 'expired'); end if;

  select coalesce(s.enabled, true) into v_enabled
  from public.organizations o
  left join public.forge_walkthrough_settings s on s.organization_id = o.id
  where o.id = v_link.organization_id;
  if not coalesce(v_enabled, false) then return jsonb_build_object('state', 'off'); end if;

  if p_count_view then
    update public.forge_walkthrough_share_links
    set view_count = view_count + 1, last_viewed_at = now()
    where id = v_link.id;
    insert into public.forge_walkthrough_events (organization_id, kind, share_link_id)
    values (v_link.organization_id, 'share_opened', v_link.id);
  end if;

  return jsonb_build_object(
    'state', 'ready',
    'link_id', v_link.id,
    'organization_id', v_link.organization_id,
    'label', v_link.label,
    'pin_hash', v_link.pin_hash,
    'allow_chapter_navigation', v_link.allow_chapter_navigation,
    'expires_at', v_link.expires_at
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- Access: service role only
-- ---------------------------------------------------------------------------

alter table public.forge_walkthrough_settings enable row level security;
alter table public.forge_walkthrough_share_links enable row level security;
alter table public.forge_walkthrough_events enable row level security;
alter table public.forge_walkthrough_rate_limits enable row level security;
revoke all on public.forge_walkthrough_settings, public.forge_walkthrough_share_links, public.forge_walkthrough_events,
  public.forge_walkthrough_rate_limits from anon, authenticated;
grant all on public.forge_walkthrough_settings, public.forge_walkthrough_share_links, public.forge_walkthrough_events,
  public.forge_walkthrough_rate_limits to service_role;

revoke all on function public.forge_walkthrough_voice_ok(text) from public, anon, authenticated;
revoke all on function public.forge_walkthrough_overrides_ok(jsonb) from public, anon, authenticated;
revoke all on function public.forge_walkthrough_save_settings(uuid, uuid, jsonb) from public, anon, authenticated;
revoke all on function public.forge_walkthrough_share_rules() from public, anon, authenticated;
revoke all on function public.forge_walkthrough_event_rules() from public, anon, authenticated;
revoke all on function public.forge_walkthrough_rate_hit(text, text) from public, anon, authenticated;
revoke all on function public.forge_walkthrough_rate_blocked(text, text) from public, anon, authenticated;
revoke all on function public.forge_walkthrough_rate_sweep() from public, anon, authenticated;
revoke all on function public.forge_walkthrough_create_share_link(uuid, uuid, text, text, timestamptz, text, boolean) from public, anon, authenticated;
revoke all on function public.forge_walkthrough_revoke_share_link(uuid, uuid, uuid) from public, anon, authenticated;
revoke all on function public.forge_walkthrough_open_share(text, text, boolean) from public, anon, authenticated;
grant execute on function public.forge_walkthrough_voice_ok(text) to service_role;
grant execute on function public.forge_walkthrough_overrides_ok(jsonb) to service_role;
grant execute on function public.forge_walkthrough_save_settings(uuid, uuid, jsonb) to service_role;
grant execute on function public.forge_walkthrough_rate_hit(text, text) to service_role;
grant execute on function public.forge_walkthrough_rate_blocked(text, text) to service_role;
grant execute on function public.forge_walkthrough_create_share_link(uuid, uuid, text, text, timestamptz, text, boolean) to service_role;
grant execute on function public.forge_walkthrough_revoke_share_link(uuid, uuid, uuid) to service_role;
grant execute on function public.forge_walkthrough_open_share(text, text, boolean) to service_role;

-- ---------------------------------------------------------------------------
-- Permissions
-- ---------------------------------------------------------------------------

insert into public.forge_permission_registry
  (permission_key, feature_key, name, description, permission_group, action, tenant_assignable, tenant_can_scope, default_scope, is_sensitive, requires_confirmation, audit_use, danger_level, sort_order)
values
  ('presentation.view', 'executive_walkthrough', 'View Executive Walkthrough', 'Play the Executive Walkthrough of the platform.', 'Executive Walkthrough', 'view', true, false, 'organization', false, false, false, 'normal', 10),
  ('presentation.manage', 'executive_walkthrough', 'Manage Executive Walkthrough', 'Change the walkthrough''s settings, voice and scene narration, and see its counts.', 'Executive Walkthrough', 'manage', true, false, 'organization', false, false, true, 'normal', 20),
  ('presentation.share', 'executive_walkthrough', 'Share Executive Walkthrough', 'Make and revoke public links that play the walkthrough to people without an account.', 'Executive Walkthrough', 'share', true, false, 'organization', true, false, true, 'sensitive', 30)
on conflict (permission_key) do update
set feature_key = excluded.feature_key, name = excluded.name, description = excluded.description, permission_group = excluded.permission_group,
    action = excluded.action, tenant_can_scope = excluded.tenant_can_scope, default_scope = excluded.default_scope,
    is_sensitive = excluded.is_sensitive, danger_level = excluded.danger_level, sort_order = excluded.sort_order, updated_at = now();

insert into public.forge_role_template_permissions (template_id, permission_id, allowed, scope)
select rt.id, p.id, true, 'organization'
from (values
  ('safety-manager', 'presentation.view'),
  ('company-admin', 'presentation.view'),
  ('company-admin', 'presentation.manage'),
  ('company-admin', 'presentation.share')
) as v(template_key, permission_key)
join public.forge_role_templates rt on rt.template_key = v.template_key
join public.forge_permission_registry p on p.permission_key = v.permission_key
on conflict (template_id, permission_id) do update set allowed = true, scope = excluded.scope;

insert into public.forge_tenant_role_permissions (role_id, permission_id, allowed, scope)
select r.id, p.id, true, 'organization'
from (values
  ('company-administrator', 'presentation.view'),
  ('company-administrator', 'presentation.manage'),
  ('company-administrator', 'presentation.share'),
  ('company-owner', 'presentation.view'),
  ('company-owner', 'presentation.manage'),
  ('company-owner', 'presentation.share')
) as v(role_key, permission_key)
join public.forge_tenant_roles r on r.role_key = v.role_key
join public.forge_permission_registry p on p.permission_key = v.permission_key
on conflict (role_id, permission_id) do update set allowed = true, scope = excluded.scope;
