-- Port slice 26: Messaging.
--
-- 1.0 had direct and group conversations (replies, attachments, links, read state, an in-app notice per message) and
-- kept signed SMS consents for emergency alerts. The parity matrix also asks for announcements, targeted groups,
-- delivery history, templates, preferences and the emergency integration. Rules:
--   - Conversations are private to their members. No permission opens one to anyone else. Two people share one direct
--     conversation. A group is changed by its owner only (in 1.0 any member could rename or delete it).
--   - Read state is a per-conversation sequence, not a clock. Sending locks the conversation, so order and unread counts
--     can't disagree, and a client key makes a retried send harmless.
--   - Announcements are published in one transaction (recipients, notices, emails and texts) and exactly once. Required
--     acknowledgments ignore the email preference. A sent announcement can't be changed.
--   - SMS consent is given per purpose. 1.0's wording covers emergency and safety alerts only, so it never allows
--     announcement texts. Consent belongs to the number it was signed for: when the employee record's number changes,
--     texts stop until the person consents again. Consent rows are append-only, and it is checked again when a text is
--     about to be sent. After a STOP only the person can consent again, not an administrator.
--   - Announcement texts go out between 8:00 and 20:00 company time. Texts expire instead of arriving late. If a worker
--     dies while sending, an emergency text is retried (twice is better than never) and an announcement text is marked
--     uncertain and never resent.
--   - SMS is off for each company until someone turns it on.
--
-- Every table changes only inside the functions below (they set forge.msg_workflow).

-- ---------------------------------------------------------------------------
-- Menu (the messaging feature and nav.messaging already exist, with the route off)
-- ---------------------------------------------------------------------------

update public.forge_feature_registry
set description = 'Private conversations, announcements with acknowledgment, audience groups, templates, preferences and text message consent.', updated_at = now()
where feature_key = 'messaging';

update public.forge_experience_elements
set settings = coalesce(settings, '{}'::jsonb) || '{"route_live": true}'::jsonb, updated_at = now()
where element_key = 'nav.messaging';

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

create table if not exists public.forge_msg_settings (
  organization_id uuid primary key references public.organizations(id) on delete cascade,
  sms_enabled boolean not null default false,
  allow_attachments boolean not null default true,
  ack_reminder_hours integer not null default 24 check (ack_reminder_hours between 1 and 168),
  updated_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now()
);

create table if not exists public.forge_msg_preferences (
  organization_id uuid not null references public.organizations(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  message_email boolean not null default false,
  announcement_email boolean not null default true,
  updated_at timestamptz not null default now(),
  primary key (organization_id, user_id)
);

create table if not exists public.forge_msg_threads (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  thread_type text not null check (thread_type in ('direct','group')),
  title text check (title is null or char_length(title) between 1 and 120),
  description text check (description is null or char_length(description) <= 1000),
  -- The two user ids in order, for a direct conversation.
  direct_key text,
  owner_user_id uuid references auth.users(id) on delete set null,
  last_seq bigint not null default 0,
  last_message_at timestamptz,
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, organization_id),
  check ((thread_type = 'direct') = (direct_key is not null)),
  check (thread_type = 'direct' or title is not null)
);

create unique index if not exists forge_msg_threads_direct_idx on public.forge_msg_threads (organization_id, direct_key) where direct_key is not null;

create table if not exists public.forge_msg_members (
  thread_id uuid not null,
  organization_id uuid not null,
  user_id uuid not null references auth.users(id) on delete cascade,
  last_read_seq bigint not null default 0,
  muted boolean not null default false,
  joined_at timestamptz not null default now(),
  left_at timestamptz,
  primary key (thread_id, user_id),
  foreign key (thread_id, organization_id) references public.forge_msg_threads (id, organization_id) on delete cascade
);

create index if not exists forge_msg_members_user_idx on public.forge_msg_members (organization_id, user_id) where left_at is null;

create table if not exists public.forge_msg_messages (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  thread_id uuid not null,
  seq bigint not null,
  sender_user_id uuid references auth.users(id) on delete set null,
  client_key uuid not null,
  body text not null default '' check (char_length(body) <= 8000),
  links text[] not null default '{}' check (cardinality(links) <= 5),
  reply_to_id uuid references public.forge_msg_messages(id) on delete set null,
  removed_at timestamptz,
  created_at timestamptz not null default clock_timestamp(),
  unique (thread_id, seq),
  unique (thread_id, client_key),
  foreign key (thread_id, organization_id) references public.forge_msg_threads (id, organization_id) on delete cascade
);

create table if not exists public.forge_msg_attachments (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  thread_id uuid not null,
  -- Null until the message that carries it is sent.
  message_id uuid references public.forge_msg_messages(id) on delete cascade,
  storage_path text not null unique,
  file_name text not null check (char_length(file_name) between 1 and 200),
  mime_type text not null check (char_length(mime_type) <= 150),
  size_bytes bigint not null check (size_bytes between 1 and 26214400),
  uploaded_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  foreign key (thread_id, organization_id) references public.forge_msg_threads (id, organization_id) on delete cascade
);

create index if not exists forge_msg_attachments_message_idx on public.forge_msg_attachments (message_id);

-- Saved audiences. Locations and departments are resolved when the group is used, so people who join or move are included.
create table if not exists public.forge_msg_groups (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 120),
  description text check (description is null or char_length(description) <= 500),
  location_ids uuid[] not null default '{}',
  department_ids uuid[] not null default '{}',
  personnel_ids uuid[] not null default '{}',
  archived_at timestamptz,
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (cardinality(location_ids) + cardinality(department_ids) + cardinality(personnel_ids) > 0)
);

create unique index if not exists forge_msg_groups_name_idx on public.forge_msg_groups (organization_id, lower(btrim(name))) where archived_at is null;

create table if not exists public.forge_msg_templates (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 120),
  title text not null check (char_length(btrim(title)) between 1 and 150),
  body text not null check (char_length(btrim(body)) between 1 and 8000),
  require_ack boolean not null default false,
  archived_at timestamptz,
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists forge_msg_templates_name_idx on public.forge_msg_templates (organization_id, lower(btrim(name))) where archived_at is null;

create table if not exists public.forge_msg_announcements (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  announcement_number text not null,
  title text not null check (char_length(btrim(title)) between 1 and 150),
  body text not null check (char_length(btrim(body)) between 1 and 8000),
  sms_text text check (sms_text is null or char_length(sms_text) <= 320),
  priority text not null default 'normal' check (priority in ('normal','important')),
  -- { scope: company|targeted, locationIds, departmentIds, personnelIds } as in src/lib/forgeEmergencyRules.ts, plus saved groups.
  audience jsonb not null check (jsonb_typeof(audience) = 'object'),
  group_ids uuid[] not null default '{}',
  send_email boolean not null default true,
  send_sms boolean not null default false,
  require_ack boolean not null default false,
  ack_due_at timestamptz,
  expires_at timestamptz,
  status text not null default 'draft' check (status in ('draft','scheduled','sent','canceled')),
  scheduled_for timestamptz,
  -- Why a scheduled announcement went back to draft (for example its author lost the right to send).
  problem text,
  recipient_count integer not null default 0,
  sms_count integer not null default 0,
  sent_by uuid references auth.users(id) on delete set null,
  sent_at timestamptz,
  created_by uuid references auth.users(id) on delete set null,
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, organization_id),
  unique (organization_id, announcement_number),
  check (status <> 'scheduled' or scheduled_for is not null),
  check (not send_sms or sms_text is not null)
);

create index if not exists forge_msg_announcements_due_idx on public.forge_msg_announcements (scheduled_for) where status = 'scheduled';

-- Who a sent announcement went to. Someone without a Forge account (user_id null) is reached by text only.
create table if not exists public.forge_msg_recipients (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  announcement_id uuid not null,
  user_id uuid references auth.users(id) on delete cascade,
  personnel_id uuid references public.forge_personnel(id) on delete set null,
  name text not null,
  location_id uuid references public.locations(id) on delete set null,
  email_queued boolean not null default false,
  read_at timestamptz,
  acknowledged_at timestamptz,
  reminded_at timestamptz,
  foreign key (announcement_id, organization_id) references public.forge_msg_announcements (id, organization_id) on delete cascade
);

create unique index if not exists forge_msg_recipients_user_idx on public.forge_msg_recipients (announcement_id, user_id) where user_id is not null;
create unique index if not exists forge_msg_recipients_person_idx on public.forge_msg_recipients (announcement_id, personnel_id) where personnel_id is not null;
create index if not exists forge_msg_recipients_mine_idx on public.forge_msg_recipients (organization_id, user_id);

-- Signed consents and revocations, append-only. The latest row (by seq) for a person and purpose counts.
create table if not exists public.forge_sms_consents (
  id uuid primary key default gen_random_uuid(),
  seq bigint generated always as identity,
  organization_id uuid not null references public.organizations(id) on delete cascade,
  personnel_id uuid not null references public.forge_personnel(id) on delete cascade,
  purpose text not null check (purpose in ('emergency','announcements')),
  action text not null check (action in ('authorized','revoked')),
  -- self: the person, signed in. admin: recorded from a signed form. carrier_stop: the number replied STOP.
  method text not null check (method in ('self','admin','carrier_stop')),
  phone text not null check (phone ~ '^\+[1-9][0-9]{9,14}$'),
  consent_text text,
  consent_version text,
  signature_name text check (signature_name is null or char_length(signature_name) <= 200),
  evidence_note text check (evidence_note is null or char_length(evidence_note) <= 1000),
  actor_user_id uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default clock_timestamp(),
  check (action = 'revoked' or (consent_text is not null and consent_version is not null and signature_name is not null))
);

create index if not exists forge_sms_consents_person_idx on public.forge_sms_consents (organization_id, personnel_id, purpose, seq desc);
create index if not exists forge_sms_consents_phone_idx on public.forge_sms_consents (phone);

create table if not exists public.forge_sms_outbox (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  purpose text not null check (purpose in ('emergency','announcements')),
  source_id uuid not null,
  -- What this text is within its source: 'sent', or an emergency update's id.
  step text not null check (char_length(step) between 1 and 60),
  personnel_id uuid references public.forge_personnel(id) on delete set null,
  recipient_name text not null,
  phone text not null,
  body text not null check (char_length(body) between 1 and 1600),
  status text not null default 'pending' check (status in ('pending','sending','sent','failed','skipped','expired','canceled','uncertain')),
  attempts integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  expires_at timestamptz not null,
  lease_token uuid,
  lease_until timestamptz,
  provider text,
  provider_message_id text,
  last_error text,
  sent_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- One text per number, even when two people share a phone.
  unique (organization_id, purpose, source_id, step, phone)
);

create index if not exists forge_sms_outbox_due_idx on public.forge_sms_outbox (next_attempt_at) where status in ('pending','sending');
create index if not exists forge_sms_outbox_source_idx on public.forge_sms_outbox (organization_id, source_id);

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------

create or replace function public.forge_msg_is_member(p_organization_id uuid, p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (select 1 from public.organization_memberships where organization_id = p_organization_id and user_id = p_user_id and is_active);
$$;

-- Locks the conversation and returns it when the person is in it. Someone who isn't gets the same answer as for one
-- that doesn't exist.
create or replace function public.forge_msg_thread_for(p_organization_id uuid, p_actor_user_id uuid, p_thread_id uuid)
returns public.forge_msg_threads
language plpgsql
security definer
set search_path = public
as $$
declare
  v public.forge_msg_threads;
begin
  select t.* into v from public.forge_msg_threads t
  where t.id = p_thread_id and t.organization_id = p_organization_id and t.archived_at is null
  for update;
  if not found
     or not public.forge_msg_is_member(p_organization_id, p_actor_user_id)
     or not exists (select 1 from public.forge_msg_members where thread_id = p_thread_id and user_id = p_actor_user_id and left_at is null) then
    raise exception 'Conversation not found.' using errcode = 'P0002';
  end if;
  return v;
end;
$$;

-- E.164, with 10-digit numbers taken as US numbers (as in 1.0). Null when it isn't a phone number.
create or replace function public.forge_sms_e164(p_phone text)
returns text
language sql
immutable
as $$
  with x as (select btrim(coalesce(p_phone, '')) as raw, regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g') as digits),
  y as (
    select case
      when raw like '+%' then '+' || digits
      when length(digits) = 10 then '+1' || digits
      when length(digits) = 11 and digits like '1%' then '+' || digits
      else null
    end as phone from x
  )
  select case when phone ~ '^\+[1-9][0-9]{9,14}$' then phone end from y;
$$;

-- Whether a person can be texted for a purpose, and why not: not_active, no_phone, no_consent, revoked, phone_changed.
create or replace function public.forge_sms_status(p_organization_id uuid, p_personnel_id uuid, p_purpose text)
returns table (phone text, eligible boolean, reason text)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_person public.forge_personnel;
  v_consent public.forge_sms_consents;
  v_phone text;
  v_reason text;
begin
  select * into v_person from public.forge_personnel where id = p_personnel_id and organization_id = p_organization_id;
  v_phone := public.forge_sms_e164(v_person.phone);
  select c.* into v_consent from public.forge_sms_consents c
  where c.organization_id = p_organization_id and c.personnel_id = p_personnel_id and c.purpose = p_purpose
  order by c.seq desc limit 1;
  v_reason := case
    when v_person.id is null or v_person.archived_at is not null or coalesce(v_person.employment_status, 'active') <> 'active' then 'not_active'
    when v_phone is null then 'no_phone'
    when v_consent.id is null then 'no_consent'
    when v_consent.action = 'revoked' then 'revoked'
    when v_consent.phone <> v_phone then 'phone_changed'
  end;
  return query select v_phone, v_reason is null, v_reason;
end;
$$;

-- ---------------------------------------------------------------------------
-- Conversations
-- ---------------------------------------------------------------------------

-- Start a conversation. A direct one returns the existing conversation between the two people.
create or replace function public.forge_msg_start_thread(p_organization_id uuid, p_actor_user_id uuid, p_type text, p_title text, p_description text, p_user_ids uuid[])
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_users uuid[];
  v_key text;
  v_id uuid;
begin
  perform set_config('forge.msg_workflow', 'on', true);
  if not public.forge_msg_is_member(p_organization_id, p_actor_user_id) then
    raise exception 'You are not active in this company.' using errcode = '42501';
  end if;
  select coalesce(array_agg(distinct u), '{}') into v_users from unnest(coalesce(p_user_ids, '{}')) u where u is not null and u <> p_actor_user_id;
  if cardinality(v_users) = 0 then
    raise exception 'Choose who to message.' using errcode = '22023';
  end if;
  if cardinality(v_users) > 199 then
    raise exception 'A conversation can have at most 200 people. Use an announcement instead.' using errcode = '22023';
  end if;
  if exists (select 1 from unnest(v_users) u where not public.forge_msg_is_member(p_organization_id, u)) then
    raise exception 'Everyone in a conversation must be active in the company.' using errcode = '22023';
  end if;

  if p_type = 'direct' then
    if cardinality(v_users) <> 1 then
      raise exception 'A direct conversation is with one other person.' using errcode = '22023';
    end if;
    v_key := least(p_actor_user_id, v_users[1])::text || ':' || greatest(p_actor_user_id, v_users[1])::text;
    insert into public.forge_msg_threads (organization_id, thread_type, direct_key) values (p_organization_id, 'direct', v_key)
    on conflict (organization_id, direct_key) where direct_key is not null do nothing
    returning id into v_id;
    if v_id is null then
      select id into v_id from public.forge_msg_threads where organization_id = p_organization_id and direct_key = v_key;
      return v_id;
    end if;
  elsif p_type = 'group' then
    if nullif(btrim(coalesce(p_title, '')), '') is null then
      raise exception 'Name the group.' using errcode = '22023';
    end if;
    insert into public.forge_msg_threads (organization_id, thread_type, title, description, owner_user_id)
    values (p_organization_id, 'group', btrim(p_title), nullif(btrim(coalesce(p_description, '')), ''), p_actor_user_id)
    returning id into v_id;
  else
    raise exception 'Choose a direct or group conversation.' using errcode = '22023';
  end if;

  insert into public.forge_msg_members (thread_id, organization_id, user_id)
  select v_id, p_organization_id, u from unnest(array_append(v_users, p_actor_user_id)) u;
  return v_id;
end;
$$;

-- Rename a group and set its members (owner only). Someone added sees the earlier messages, as in 1.0.
create or replace function public.forge_msg_update_group(p_organization_id uuid, p_actor_user_id uuid, p_thread_id uuid, p_title text, p_description text, p_user_ids uuid[])
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_thread public.forge_msg_threads;
  v_users uuid[];
begin
  perform set_config('forge.msg_workflow', 'on', true);
  v_thread := public.forge_msg_thread_for(p_organization_id, p_actor_user_id, p_thread_id);
  if v_thread.thread_type <> 'group' then
    raise exception 'Only a group can be changed.' using errcode = '22023';
  end if;
  if v_thread.owner_user_id is distinct from p_actor_user_id then
    raise exception 'Only the group''s owner can change it.' using errcode = '42501';
  end if;
  if nullif(btrim(coalesce(p_title, '')), '') is null then
    raise exception 'Name the group.' using errcode = '22023';
  end if;
  select array_agg(distinct u) into v_users from unnest(array_append(coalesce(p_user_ids, '{}'), p_actor_user_id)) u where u is not null;
  if cardinality(v_users) < 2 or cardinality(v_users) > 200 then
    raise exception 'A group has 2 to 200 people.' using errcode = '22023';
  end if;
  -- People already in the group may have left the company since; only new ones are checked.
  if exists (
    select 1 from unnest(v_users) u
    where not public.forge_msg_is_member(p_organization_id, u)
      and not exists (select 1 from public.forge_msg_members m where m.thread_id = p_thread_id and m.user_id = u and m.left_at is null)
  ) then
    raise exception 'Everyone in a conversation must be active in the company.' using errcode = '22023';
  end if;
  update public.forge_msg_threads set title = btrim(p_title), description = nullif(btrim(coalesce(p_description, '')), ''), updated_at = now() where id = p_thread_id;
  update public.forge_msg_members set left_at = now() where thread_id = p_thread_id and left_at is null and not (user_id = any(v_users));
  insert into public.forge_msg_members (thread_id, organization_id, user_id)
  select p_thread_id, p_organization_id, u from unnest(v_users) u
  on conflict (thread_id, user_id) do update set left_at = null, joined_at = now() where forge_msg_members.left_at is not null;
end;
$$;

-- Leave a group. When its owner leaves, the longest-standing active member becomes the owner; an empty group is archived.
create or replace function public.forge_msg_leave(p_organization_id uuid, p_actor_user_id uuid, p_thread_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_thread public.forge_msg_threads;
  v_next uuid;
begin
  perform set_config('forge.msg_workflow', 'on', true);
  v_thread := public.forge_msg_thread_for(p_organization_id, p_actor_user_id, p_thread_id);
  if v_thread.thread_type <> 'group' then
    raise exception 'Only a group can be left. Mute a direct conversation instead.' using errcode = '22023';
  end if;
  update public.forge_msg_members set left_at = now() where thread_id = p_thread_id and user_id = p_actor_user_id;
  select m.user_id into v_next from public.forge_msg_members m
  where m.thread_id = p_thread_id and m.left_at is null and public.forge_msg_is_member(p_organization_id, m.user_id)
  order by m.joined_at, m.user_id limit 1;
  if v_next is null then
    update public.forge_msg_threads set archived_at = now(), updated_at = now() where id = p_thread_id;
  elsif v_thread.owner_user_id is null or v_thread.owner_user_id = p_actor_user_id then
    update public.forge_msg_threads set owner_user_id = v_next, updated_at = now() where id = p_thread_id;
  end if;
end;
$$;

-- Close a group for everyone (owner only). Its messages are kept.
create or replace function public.forge_msg_archive_group(p_organization_id uuid, p_actor_user_id uuid, p_thread_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_thread public.forge_msg_threads;
begin
  perform set_config('forge.msg_workflow', 'on', true);
  v_thread := public.forge_msg_thread_for(p_organization_id, p_actor_user_id, p_thread_id);
  if v_thread.thread_type <> 'group' or v_thread.owner_user_id is distinct from p_actor_user_id then
    raise exception 'Only the group''s owner can close it.' using errcode = '42501';
  end if;
  update public.forge_msg_threads set archived_at = now(), updated_at = now() where id = p_thread_id;
end;
$$;

-- Record a file uploaded for a conversation. The message that carries it claims it when it is sent.
create or replace function public.forge_msg_add_attachment(p_organization_id uuid, p_actor_user_id uuid, p_thread_id uuid, p_path text, p_name text, p_mime text, p_bytes bigint)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
begin
  perform set_config('forge.msg_workflow', 'on', true);
  perform public.forge_msg_thread_for(p_organization_id, p_actor_user_id, p_thread_id);
  if not coalesce((select allow_attachments from public.forge_msg_settings where organization_id = p_organization_id), true) then
    raise exception 'Attachments are turned off for this company.' using errcode = '42501';
  end if;
  if position(p_organization_id::text || '/' || p_thread_id::text || '/' in coalesce(p_path, '')) <> 1 or p_path like '%..%' then
    raise exception 'Invalid file path.' using errcode = '22023';
  end if;
  insert into public.forge_msg_attachments (organization_id, thread_id, storage_path, file_name, mime_type, size_bytes, uploaded_by)
  values (p_organization_id, p_thread_id, p_path, p_name, p_mime, p_bytes, p_actor_user_id)
  returning id into v_id;
  return v_id;
end;
$$;

-- Send a message: { client_key, body, links[], reply_to_id, attachment_ids[] }. Sending the same client key again
-- returns the first message with created = false, so the caller doesn't notify anyone twice.
create or replace function public.forge_msg_send(p_organization_id uuid, p_actor_user_id uuid, p_thread_id uuid, p_data jsonb)
returns table (message_id uuid, seq bigint, created boolean)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_thread public.forge_msg_threads;
  v_key uuid := nullif(p_data->>'client_key', '')::uuid;
  v_body text := btrim(coalesce(p_data->>'body', ''));
  v_reply uuid := nullif(p_data->>'reply_to_id', '')::uuid;
  v_links text[];
  v_files uuid[];
  v_existing public.forge_msg_messages;
  v_id uuid;
  v_seq bigint;
  v_claimed integer;
begin
  perform set_config('forge.msg_workflow', 'on', true);
  if v_key is null then
    raise exception 'The message has no key.' using errcode = '22023';
  end if;
  v_thread := public.forge_msg_thread_for(p_organization_id, p_actor_user_id, p_thread_id);

  select m.* into v_existing from public.forge_msg_messages m where m.thread_id = p_thread_id and m.client_key = v_key;
  if found then
    if v_existing.sender_user_id is distinct from p_actor_user_id then
      raise exception 'That message key is already used.' using errcode = '22023';
    end if;
    return query select v_existing.id, v_existing.seq, false;
    return;
  end if;

  if v_thread.thread_type = 'direct' and exists (
    select 1 from public.forge_msg_members m where m.thread_id = p_thread_id and m.user_id <> p_actor_user_id and not public.forge_msg_is_member(p_organization_id, m.user_id)
  ) then
    raise exception 'This person is no longer active in the company.' using errcode = '22023';
  end if;

  select coalesce(array_agg(distinct btrim(x)), '{}') into v_links from jsonb_array_elements_text(coalesce(p_data->'links', '[]'::jsonb)) x;
  if cardinality(v_links) > 5 or exists (select 1 from unnest(v_links) l where l !~* '^https?://[^[:space:]]+$' or char_length(l) > 2000) then
    raise exception 'Links must be web addresses (at most 5).' using errcode = '22023';
  end if;
  select coalesce(array_agg(distinct x::uuid), '{}') into v_files from jsonb_array_elements_text(coalesce(p_data->'attachment_ids', '[]'::jsonb)) x;
  if cardinality(v_files) > 10 then
    raise exception 'A message can have at most 10 files.' using errcode = '22023';
  end if;
  if v_body = '' and cardinality(v_links) = 0 and cardinality(v_files) = 0 then
    raise exception 'Write a message, or add a file or link.' using errcode = '22023';
  end if;
  if v_reply is not null and not exists (select 1 from public.forge_msg_messages m where m.id = v_reply and m.thread_id = p_thread_id and m.removed_at is null) then
    raise exception 'The message you are replying to was not found.' using errcode = '22023';
  end if;

  v_seq := v_thread.last_seq + 1;
  insert into public.forge_msg_messages (organization_id, thread_id, seq, sender_user_id, client_key, body, links, reply_to_id)
  values (p_organization_id, p_thread_id, v_seq, p_actor_user_id, v_key, v_body, v_links, v_reply)
  returning id into v_id;
  if cardinality(v_files) > 0 then
    update public.forge_msg_attachments a set message_id = v_id
    where a.id = any(v_files) and a.thread_id = p_thread_id and a.uploaded_by = p_actor_user_id and a.message_id is null;
    get diagnostics v_claimed = row_count;
    if v_claimed <> cardinality(v_files) then
      raise exception 'A file could not be attached. Upload it again.' using errcode = '22023';
    end if;
  end if;
  update public.forge_msg_threads t set last_seq = v_seq, last_message_at = clock_timestamp(), updated_at = now() where t.id = p_thread_id;
  update public.forge_msg_members m set last_read_seq = v_seq where m.thread_id = p_thread_id and m.user_id = p_actor_user_id;
  return query select v_id, v_seq, true;
end;
$$;

-- Read up to a message. The mark never goes back, and never past the last message.
create or replace function public.forge_msg_mark_read(p_organization_id uuid, p_actor_user_id uuid, p_thread_id uuid, p_seq bigint)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_thread public.forge_msg_threads;
begin
  perform set_config('forge.msg_workflow', 'on', true);
  v_thread := public.forge_msg_thread_for(p_organization_id, p_actor_user_id, p_thread_id);
  update public.forge_msg_members set last_read_seq = greatest(last_read_seq, least(coalesce(p_seq, 0), v_thread.last_seq))
  where thread_id = p_thread_id and user_id = p_actor_user_id;
end;
$$;

create or replace function public.forge_msg_set_muted(p_organization_id uuid, p_actor_user_id uuid, p_thread_id uuid, p_muted boolean)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform set_config('forge.msg_workflow', 'on', true);
  perform public.forge_msg_thread_for(p_organization_id, p_actor_user_id, p_thread_id);
  update public.forge_msg_members set muted = coalesce(p_muted, false) where thread_id = p_thread_id and user_id = p_actor_user_id;
end;
$$;

-- Take back your own message. The conversation shows that a message was removed; the text stays in the record.
create or replace function public.forge_msg_remove(p_organization_id uuid, p_actor_user_id uuid, p_message_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_message public.forge_msg_messages;
begin
  perform set_config('forge.msg_workflow', 'on', true);
  select * into v_message from public.forge_msg_messages where id = p_message_id and organization_id = p_organization_id;
  if not found then
    raise exception 'Message not found.' using errcode = 'P0002';
  end if;
  perform public.forge_msg_thread_for(p_organization_id, p_actor_user_id, v_message.thread_id);
  if v_message.sender_user_id is distinct from p_actor_user_id then
    raise exception 'You can only remove your own messages.' using errcode = '42501';
  end if;
  update public.forge_msg_messages set removed_at = now() where id = p_message_id and removed_at is null;
end;
$$;

-- A person's conversations with their unread count (their own and removed messages don't count).
create or replace function public.forge_msg_inbox(p_organization_id uuid, p_user_id uuid)
returns table (thread_id uuid, thread_type text, title text, description text, owner_user_id uuid, last_message_at timestamptz, last_seq bigint, muted boolean, last_read_seq bigint, unread bigint)
language sql
stable
security definer
set search_path = public
as $$
  select t.id, t.thread_type, t.title, t.description, t.owner_user_id, t.last_message_at, t.last_seq, m.muted, m.last_read_seq,
    (select count(*) from public.forge_msg_messages x
     where x.thread_id = t.id and x.seq > m.last_read_seq and x.removed_at is null and x.sender_user_id is distinct from p_user_id)
  from public.forge_msg_members m
  join public.forge_msg_threads t on t.id = m.thread_id
  where m.organization_id = p_organization_id and m.user_id = p_user_id and m.left_at is null and t.archived_at is null
    and public.forge_msg_is_member(p_organization_id, p_user_id)
  order by t.last_message_at desc nulls last, t.created_at desc;
$$;

-- ---------------------------------------------------------------------------
-- Settings, preferences, groups and templates
-- ---------------------------------------------------------------------------

create or replace function public.forge_msg_save_settings(p_organization_id uuid, p_actor_user_id uuid, p_data jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform set_config('forge.msg_workflow', 'on', true);
  insert into public.forge_msg_settings as s (organization_id, sms_enabled, allow_attachments, ack_reminder_hours, updated_by)
  values (p_organization_id, coalesce((p_data->>'sms_enabled')::boolean, false), coalesce((p_data->>'allow_attachments')::boolean, true),
    coalesce(nullif(p_data->>'ack_reminder_hours', '')::integer, 24), p_actor_user_id)
  on conflict (organization_id) do update set
    sms_enabled = coalesce((p_data->>'sms_enabled')::boolean, s.sms_enabled),
    allow_attachments = coalesce((p_data->>'allow_attachments')::boolean, s.allow_attachments),
    ack_reminder_hours = coalesce(nullif(p_data->>'ack_reminder_hours', '')::integer, s.ack_reminder_hours),
    updated_by = p_actor_user_id, updated_at = now();
end;
$$;

create or replace function public.forge_msg_save_preferences(p_organization_id uuid, p_actor_user_id uuid, p_message_email boolean, p_announcement_email boolean)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform set_config('forge.msg_workflow', 'on', true);
  if not public.forge_msg_is_member(p_organization_id, p_actor_user_id) then
    raise exception 'You are not active in this company.' using errcode = '42501';
  end if;
  insert into public.forge_msg_preferences (organization_id, user_id, message_email, announcement_email)
  values (p_organization_id, p_actor_user_id, coalesce(p_message_email, false), coalesce(p_announcement_email, true))
  on conflict (organization_id, user_id) do update
  set message_email = excluded.message_email, announcement_email = excluded.announcement_email, updated_at = now();
end;
$$;

-- Saves a group ({ name, description, location_ids, department_ids, personnel_ids }) or, with archive = true, archives it.
create or replace function public.forge_msg_group_save(p_organization_id uuid, p_actor_user_id uuid, p_group_id uuid, p_data jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid := p_group_id;
  v_locations uuid[];
  v_departments uuid[];
  v_people uuid[];
begin
  perform set_config('forge.msg_workflow', 'on', true);
  if v_id is not null and not exists (select 1 from public.forge_msg_groups where id = v_id and organization_id = p_organization_id and archived_at is null) then
    raise exception 'Group not found.' using errcode = 'P0002';
  end if;
  if coalesce((p_data->>'archive')::boolean, false) then
    if v_id is null then
      raise exception 'Group not found.' using errcode = 'P0002';
    end if;
    update public.forge_msg_groups set archived_at = now(), updated_by = p_actor_user_id, updated_at = now() where id = v_id;
    return v_id;
  end if;
  select coalesce(array_agg(distinct x::uuid), '{}') into v_locations from jsonb_array_elements_text(coalesce(p_data->'location_ids', '[]'::jsonb)) x;
  select coalesce(array_agg(distinct x::uuid), '{}') into v_departments from jsonb_array_elements_text(coalesce(p_data->'department_ids', '[]'::jsonb)) x;
  select coalesce(array_agg(distinct x::uuid), '{}') into v_people from jsonb_array_elements_text(coalesce(p_data->'personnel_ids', '[]'::jsonb)) x;
  if nullif(btrim(coalesce(p_data->>'name', '')), '') is null then
    raise exception 'Name the group.' using errcode = '22023';
  end if;
  if cardinality(v_locations) + cardinality(v_departments) + cardinality(v_people) = 0 then
    raise exception 'Pick at least one location, department or person.' using errcode = '22023';
  end if;
  if exists (select 1 from unnest(v_locations) x where not exists (select 1 from public.locations l where l.id = x and l.organization_id = p_organization_id))
     or exists (select 1 from unnest(v_departments) x where not exists (select 1 from public.forge_departments d where d.id = x and d.organization_id = p_organization_id))
     or exists (select 1 from unnest(v_people) x where not exists (select 1 from public.forge_personnel p where p.id = x and p.organization_id = p_organization_id)) then
    raise exception 'Everything in a group must belong to the company.' using errcode = '42501';
  end if;
  if v_id is null then
    insert into public.forge_msg_groups (organization_id, name, description, location_ids, department_ids, personnel_ids, updated_by)
    values (p_organization_id, btrim(p_data->>'name'), nullif(btrim(coalesce(p_data->>'description', '')), ''), v_locations, v_departments, v_people, p_actor_user_id)
    returning id into v_id;
  else
    update public.forge_msg_groups set name = btrim(p_data->>'name'), description = nullif(btrim(coalesce(p_data->>'description', '')), ''),
      location_ids = v_locations, department_ids = v_departments, personnel_ids = v_people, updated_by = p_actor_user_id, updated_at = now()
    where id = v_id;
  end if;
  return v_id;
end;
$$;

-- Saves a template ({ name, title, body, require_ack }) or, with archive = true, archives it.
create or replace function public.forge_msg_template_save(p_organization_id uuid, p_actor_user_id uuid, p_template_id uuid, p_data jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid := p_template_id;
begin
  perform set_config('forge.msg_workflow', 'on', true);
  if v_id is not null and not exists (select 1 from public.forge_msg_templates where id = v_id and organization_id = p_organization_id and archived_at is null) then
    raise exception 'Template not found.' using errcode = 'P0002';
  end if;
  if coalesce((p_data->>'archive')::boolean, false) then
    if v_id is null then
      raise exception 'Template not found.' using errcode = 'P0002';
    end if;
    update public.forge_msg_templates set archived_at = now(), updated_by = p_actor_user_id, updated_at = now() where id = v_id;
    return v_id;
  end if;
  if btrim(coalesce(p_data->>'name', '')) = '' or btrim(coalesce(p_data->>'title', '')) = '' or btrim(coalesce(p_data->>'body', '')) = '' then
    raise exception 'A template needs a name, a title and a message.' using errcode = '22023';
  end if;
  if v_id is null then
    insert into public.forge_msg_templates (organization_id, name, title, body, require_ack, updated_by)
    values (p_organization_id, btrim(p_data->>'name'), btrim(p_data->>'title'), btrim(p_data->>'body'), coalesce((p_data->>'require_ack')::boolean, false), p_actor_user_id)
    returning id into v_id;
  else
    update public.forge_msg_templates set name = btrim(p_data->>'name'), title = btrim(p_data->>'title'), body = btrim(p_data->>'body'),
      require_ack = coalesce((p_data->>'require_ack')::boolean, false), updated_by = p_actor_user_id, updated_at = now()
    where id = v_id;
  end if;
  return v_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- Text message consent and outbox
-- ---------------------------------------------------------------------------

-- Records a consent or a revocation for the number now on the employee record:
-- { purpose, action, method, consent_text, consent_version, signature_name, evidence_note }.
create or replace function public.forge_sms_record_consent(p_organization_id uuid, p_actor_user_id uuid, p_personnel_id uuid, p_data jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_person public.forge_personnel;
  v_last public.forge_sms_consents;
  v_purpose text := coalesce(p_data->>'purpose', '');
  v_action text := coalesce(p_data->>'action', '');
  v_method text := coalesce(p_data->>'method', '');
  v_phone text;
  v_signature text := nullif(btrim(coalesce(p_data->>'signature_name', '')), '');
  v_evidence text := nullif(btrim(coalesce(p_data->>'evidence_note', '')), '');
  v_id uuid;
begin
  perform set_config('forge.msg_workflow', 'on', true);
  if v_purpose not in ('emergency','announcements') or v_action not in ('authorized','revoked') or v_method not in ('self','admin') then
    raise exception 'Invalid consent.' using errcode = '22023';
  end if;
  -- Locked so a consent and a STOP can't cross.
  select * into v_person from public.forge_personnel where id = p_personnel_id and organization_id = p_organization_id and archived_at is null for update;
  if not found or p_actor_user_id is null or not public.forge_msg_is_member(p_organization_id, p_actor_user_id) then
    raise exception 'Employee not found.' using errcode = 'P0002';
  end if;
  if v_method = 'self' and v_person.auth_user_id is distinct from p_actor_user_id then
    raise exception 'You can only sign for yourself.' using errcode = '42501';
  end if;
  select c.* into v_last from public.forge_sms_consents c
  where c.organization_id = p_organization_id and c.personnel_id = p_personnel_id and c.purpose = v_purpose order by c.seq desc limit 1;
  v_phone := public.forge_sms_e164(v_person.phone);

  if v_action = 'authorized' then
    if v_phone is null then
      raise exception 'The employee record has no valid mobile number.' using errcode = '22023';
    end if;
    if v_signature is null or nullif(btrim(coalesce(p_data->>'consent_text', '')), '') is null or nullif(btrim(coalesce(p_data->>'consent_version', '')), '') is null then
      raise exception 'A consent needs the signed wording, its version and a signature.' using errcode = '22023';
    end if;
    if v_method = 'admin' then
      if v_person.auth_user_id is not distinct from p_actor_user_id then
        raise exception 'Sign your own consent in your preferences.' using errcode = '22023';
      end if;
      if v_evidence is null then
        raise exception 'Say where the signed form is kept.' using errcode = '22023';
      end if;
      -- A STOP from this number, for any purpose and in any company, since the person last signed for themself.
      if exists (
        select 1 from public.forge_sms_consents c
        where c.phone = v_phone and c.method = 'carrier_stop'
          and not exists (
            select 1 from public.forge_sms_consents s
            where s.personnel_id = p_personnel_id and s.purpose = v_purpose and s.phone = v_phone and s.action = 'authorized' and s.method = 'self' and s.seq > c.seq
          )
      ) then
        raise exception 'This number replied STOP. Only the person can turn texts back on.' using errcode = '42501';
      end if;
    end if;
  else
    -- Revoking always works, even after the number on the record was cleared.
    if v_last.id is null or v_last.action = 'revoked' then
      return v_last.id;
    end if;
    v_phone := v_last.phone;
  end if;

  insert into public.forge_sms_consents (organization_id, personnel_id, purpose, action, method, phone, consent_text, consent_version, signature_name, evidence_note, actor_user_id)
  values (p_organization_id, p_personnel_id, v_purpose, v_action, v_method, v_phone,
    case when v_action = 'authorized' then p_data->>'consent_text' end, case when v_action = 'authorized' then p_data->>'consent_version' end,
    v_signature, v_evidence, p_actor_user_id)
  returning id into v_id;
  return v_id;
end;
$$;

-- Queues one text per consenting person and number. Returns { queued, skipped: { reason: count } }. When SMS is off for
-- the company nothing is queued ({ disabled: true }).
create or replace function public.forge_sms_enqueue(p_organization_id uuid, p_purpose text, p_source_id uuid, p_step text, p_personnel_ids uuid[], p_body text, p_expires_at timestamptz)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_person record;
  v_status record;
  v_queued integer := 0;
  v_rows integer;
  v_skipped jsonb := '{}'::jsonb;
begin
  perform set_config('forge.msg_workflow', 'on', true);
  if p_purpose not in ('emergency','announcements') then
    raise exception 'Invalid text message purpose.' using errcode = '22023';
  end if;
  if not exists (
    select 1 from public.forge_emergency_alerts where p_purpose = 'emergency' and id = p_source_id and organization_id = p_organization_id
    union all
    select 1 from public.forge_msg_announcements where p_purpose = 'announcements' and id = p_source_id and organization_id = p_organization_id
  ) then
    raise exception 'The alert or announcement was not found.' using errcode = 'P0002';
  end if;
  if not coalesce((select sms_enabled from public.forge_msg_settings where organization_id = p_organization_id), false) then
    return jsonb_build_object('queued', 0, 'disabled', true, 'skipped', '{}'::jsonb);
  end if;
  for v_person in
    select p.id, btrim(coalesce(nullif(p.preferred_name, ''), p.first_name, '') || ' ' || coalesce(p.last_name, '')) as name
    from public.forge_personnel p
    where p.organization_id = p_organization_id and p.id = any(coalesce(p_personnel_ids, '{}'))
    order by p.id
  loop
    select * into v_status from public.forge_sms_status(p_organization_id, v_person.id, p_purpose);
    if v_status.eligible then
      insert into public.forge_sms_outbox (organization_id, purpose, source_id, step, personnel_id, recipient_name, phone, body, expires_at)
      values (p_organization_id, p_purpose, p_source_id, p_step, v_person.id, v_person.name, v_status.phone, left(btrim(p_body), 1600), p_expires_at)
      on conflict (organization_id, purpose, source_id, step, phone) do nothing;
      get diagnostics v_rows = row_count;
      v_queued := v_queued + v_rows;
    else
      v_skipped := v_skipped || jsonb_build_object(v_status.reason, coalesce((v_skipped->>v_status.reason)::integer, 0) + 1);
    end if;
  end loop;
  return jsonb_build_object('queued', v_queued, 'skipped', v_skipped);
end;
$$;

-- Cancels the texts of a source that haven't been sent (for example earlier ones when the all-clear goes out).
create or replace function public.forge_sms_cancel(p_organization_id uuid, p_source_id uuid)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_count integer;
begin
  perform set_config('forge.msg_workflow', 'on', true);
  update public.forge_sms_outbox set status = 'canceled', updated_at = now()
  where organization_id = p_organization_id and source_id = p_source_id and status = 'pending';
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

-- Takes texts to send, emergency ones first, after checking each again: expiry, the company's SMS setting, consent and
-- number, and (announcements) the 8:00-20:00 window. p_now is for tests.
create or replace function public.forge_sms_claim(p_limit integer default 20, p_now timestamptz default null, p_organization_id uuid default null)
returns setof public.forge_sms_outbox
language plpgsql
security definer
set search_path = public
as $$
declare
  v_now timestamptz := coalesce(p_now, now());
  v_row public.forge_sms_outbox;
  v_status record;
  v_taken integer := 0;
begin
  perform set_config('forge.msg_workflow', 'on', true);
  -- Workers that died while sending.
  update public.forge_sms_outbox set
    status = case when purpose = 'emergency' then 'pending' else 'uncertain' end,
    last_error = case when purpose = 'emergency' then 'The sender stopped partway; sending again.' else 'The sender stopped partway; it may or may not have been sent, so it is not sent again.' end,
    lease_token = null, lease_until = null, updated_at = now()
  where status = 'sending' and lease_until < v_now and (p_organization_id is null or organization_id = p_organization_id);
  update public.forge_sms_outbox set status = 'expired', last_error = 'Not sent in time.', updated_at = now()
  where status = 'pending' and expires_at <= v_now and (p_organization_id is null or organization_id = p_organization_id);

  for v_row in
    select o.* from public.forge_sms_outbox o
    join public.organizations g on g.id = o.organization_id
    where o.status = 'pending' and o.next_attempt_at <= v_now and (p_organization_id is null or o.organization_id = p_organization_id)
      and (o.purpose = 'emergency'
        or extract(hour from v_now at time zone coalesce(nullif(g.timezone, ''), 'America/Chicago')) between 8 and 19)
    -- No limit here: texts that get skipped must not hide the ones behind them. Rows are locked as they are read.
    order by (o.purpose = 'emergency') desc, o.created_at, o.id
    for update of o skip locked
  loop
    exit when v_taken >= least(greatest(coalesce(p_limit, 20), 1), 100);
    if not coalesce((select sms_enabled from public.forge_msg_settings where organization_id = v_row.organization_id), false) then
      update public.forge_sms_outbox set status = 'skipped', last_error = 'Text messages are turned off.', updated_at = now() where id = v_row.id;
      continue;
    end if;
    select * into v_status from public.forge_sms_status(v_row.organization_id, v_row.personnel_id, v_row.purpose);
    if not coalesce(v_status.eligible, false) or v_status.phone is distinct from v_row.phone then
      update public.forge_sms_outbox set status = 'skipped', last_error = 'Consent no longer covers this number (' || coalesce(v_status.reason, 'phone_changed') || ').', updated_at = now()
      where id = v_row.id;
      continue;
    end if;
    update public.forge_sms_outbox set status = 'sending', attempts = attempts + 1, lease_token = gen_random_uuid(),
      lease_until = v_now + interval '2 minutes', updated_at = now()
    where id = v_row.id returning * into v_row;
    v_taken := v_taken + 1;
    return next v_row;
  end loop;
end;
$$;

-- Records a send: { ok, provider, message_id, error, retryable, opted_out }. Only the worker holding the lease can.
-- A STOP revokes every live consent for that number, in every company that shares the sender.
create or replace function public.forge_sms_finish(p_id uuid, p_lease_token uuid, p_result jsonb)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.forge_sms_outbox;
  v_status text;
begin
  perform set_config('forge.msg_workflow', 'on', true);
  select * into v_row from public.forge_sms_outbox where id = p_id for update;
  if not found or v_row.status <> 'sending' or v_row.lease_token is distinct from p_lease_token then
    return null;
  end if;
  v_status := case
    when coalesce((p_result->>'ok')::boolean, false) then 'sent'
    when coalesce((p_result->>'opted_out')::boolean, false) then 'skipped'
    when coalesce((p_result->>'retryable')::boolean, false) and v_row.attempts < 5 then 'pending'
    else 'failed'
  end;
  update public.forge_sms_outbox set status = v_status, provider = p_result->>'provider', provider_message_id = p_result->>'message_id',
    last_error = case when v_status = 'sent' then null else left(coalesce(p_result->>'error', 'The text was not sent.'), 500) end,
    sent_at = case when v_status = 'sent' then now() end,
    next_attempt_at = case when v_status = 'pending' then now() + make_interval(mins => case when v_row.purpose = 'emergency' then 1 else v_row.attempts * 5 end) else v_row.next_attempt_at end,
    lease_token = null, lease_until = null, updated_at = now()
  where id = v_row.id;

  if coalesce((p_result->>'opted_out')::boolean, false) then
    insert into public.forge_sms_consents (organization_id, personnel_id, purpose, action, method, phone, evidence_note)
    select c.organization_id, c.personnel_id, c.purpose, 'revoked', 'carrier_stop', c.phone, 'The carrier reported that this number opted out.'
    from (
      select distinct on (x.organization_id, x.personnel_id, x.purpose) x.*
      from public.forge_sms_consents x
      order by x.organization_id, x.personnel_id, x.purpose, x.seq desc
    ) c
    where c.phone = v_row.phone and c.action = 'authorized';
  end if;
  return v_status;
end;
$$;

-- ---------------------------------------------------------------------------
-- Announcements
-- ---------------------------------------------------------------------------

-- Saves a draft. Saving a scheduled announcement turns it back into a draft, to be scheduled again.
create or replace function public.forge_msg_announcement_save(p_organization_id uuid, p_actor_user_id uuid, p_id uuid, p_data jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid := p_id;
  v_old public.forge_msg_announcements;
  v_stem text := 'AN-' || to_char(now(), 'YYYY') || '-';
  v_number text;
  v_groups uuid[];
  v_sms boolean := coalesce((p_data->>'send_sms')::boolean, false);
  v_sms_text text := nullif(btrim(coalesce(p_data->>'sms_text', '')), '');
  v_ack boolean := coalesce((p_data->>'require_ack')::boolean, false);
begin
  perform set_config('forge.msg_workflow', 'on', true);
  if btrim(coalesce(p_data->>'title', '')) = '' or btrim(coalesce(p_data->>'body', '')) = '' then
    raise exception 'An announcement needs a title and a message.' using errcode = '22023';
  end if;
  if coalesce(p_data->'audience'->>'scope', '') not in ('company','targeted') then
    raise exception 'Choose who the announcement is for.' using errcode = '22023';
  end if;
  if v_sms and v_sms_text is null then
    raise exception 'Write the text message.' using errcode = '22023';
  end if;
  select coalesce(array_agg(distinct x::uuid), '{}') into v_groups from jsonb_array_elements_text(coalesce(p_data->'group_ids', '[]'::jsonb)) x;
  if exists (select 1 from unnest(v_groups) g where not exists (select 1 from public.forge_msg_groups m where m.id = g and m.organization_id = p_organization_id and m.archived_at is null)) then
    raise exception 'A saved group was not found.' using errcode = '22023';
  end if;
  if v_id is null then
    perform pg_advisory_xact_lock(hashtext('forge_msg_announcement_number:' || p_organization_id::text));
    select v_stem || lpad((coalesce(max(substring(announcement_number from length(v_stem) + 1)::integer), 0) + 1)::text, 5, '0') into v_number
    from public.forge_msg_announcements where organization_id = p_organization_id and announcement_number ~ ('^' || v_stem || '[0-9]+$');
    insert into public.forge_msg_announcements (organization_id, announcement_number, title, body, sms_text, priority, audience, group_ids, send_email, send_sms,
      require_ack, ack_due_at, expires_at, created_by, updated_by)
    values (p_organization_id, v_number, btrim(p_data->>'title'), btrim(p_data->>'body'), v_sms_text, coalesce(nullif(p_data->>'priority', ''), 'normal'),
      p_data->'audience', v_groups, coalesce((p_data->>'send_email')::boolean, true), v_sms, v_ack,
      case when v_ack then nullif(p_data->>'ack_due_at', '')::timestamptz end, nullif(p_data->>'expires_at', '')::timestamptz, p_actor_user_id, p_actor_user_id)
    returning id into v_id;
  else
    select * into v_old from public.forge_msg_announcements where id = v_id and organization_id = p_organization_id for update;
    if not found or v_old.status not in ('draft','scheduled') then
      raise exception 'Only a draft or scheduled announcement can be changed.' using errcode = '22023';
    end if;
    update public.forge_msg_announcements set title = btrim(p_data->>'title'), body = btrim(p_data->>'body'), sms_text = v_sms_text,
      priority = coalesce(nullif(p_data->>'priority', ''), 'normal'), audience = p_data->'audience', group_ids = v_groups,
      send_email = coalesce((p_data->>'send_email')::boolean, true), send_sms = v_sms, require_ack = v_ack,
      ack_due_at = case when v_ack then nullif(p_data->>'ack_due_at', '')::timestamptz end, expires_at = nullif(p_data->>'expires_at', '')::timestamptz,
      status = 'draft', scheduled_for = null, problem = null, updated_by = p_actor_user_id, updated_at = now()
    where id = v_id;
  end if;
  return v_id;
end;
$$;

-- Schedule (with a time), unschedule back to draft (the worker does this with a problem), or cancel. The person who
-- schedules it becomes updated_by: the worker sends it as them, checking their rights again.
create or replace function public.forge_msg_announcement_status(p_organization_id uuid, p_actor_user_id uuid, p_id uuid, p_action text, p_at timestamptz default null, p_problem text default null)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v public.forge_msg_announcements;
begin
  perform set_config('forge.msg_workflow', 'on', true);
  select * into v from public.forge_msg_announcements where id = p_id and organization_id = p_organization_id for update;
  if not found then
    raise exception 'Announcement not found.' using errcode = 'P0002';
  end if;
  if p_action = 'schedule' and v.status = 'draft' then
    if p_at is null or p_at < now() + interval '1 minute' or p_at > now() + interval '1 year' then
      raise exception 'Choose a time in the next year.' using errcode = '22023';
    end if;
    if v.expires_at is not null and v.expires_at <= p_at then
      raise exception 'It would expire before it is sent.' using errcode = '22023';
    end if;
    if v.ack_due_at is not null and v.ack_due_at <= p_at then
      raise exception 'The acknowledgment would be due before it is sent.' using errcode = '22023';
    end if;
    update public.forge_msg_announcements set status = 'scheduled', scheduled_for = p_at, problem = null, updated_by = p_actor_user_id, updated_at = now() where id = p_id;
  elsif p_action = 'unschedule' and v.status = 'scheduled' then
    update public.forge_msg_announcements set status = 'draft', scheduled_for = null, problem = left(p_problem, 500),
      updated_by = coalesce(p_actor_user_id, updated_by), updated_at = now() where id = p_id;
  elsif p_action = 'cancel' and v.status in ('draft','scheduled') then
    update public.forge_msg_announcements set status = 'canceled', scheduled_for = null, updated_by = p_actor_user_id, updated_at = now() where id = p_id;
  else
    raise exception 'That isn''t possible: the announcement is %.', v.status using errcode = '22023';
  end if;
end;
$$;

-- Publish. p_recipients is the audience the server resolved: [{ user_id, personnel_id, name, location_id }]; user_id is
-- null for someone reached only by text. Recipients, the notification event, the in-app and email deliveries and the
-- texts are written together. p_updated_at is the version the audience was resolved from; an announcement saved since
-- then is refused. A second call is refused because the announcement is no longer a draft or scheduled.
create or replace function public.forge_msg_announcement_publish(p_organization_id uuid, p_actor_user_id uuid, p_id uuid, p_recipients jsonb, p_updated_at timestamptz)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v public.forge_msg_announcements;
  v_event uuid;
  v_title text;
  v_count integer;
  v_people uuid[];
  v_sms jsonb := '{}'::jsonb;
begin
  perform set_config('forge.msg_workflow', 'on', true);
  select * into v from public.forge_msg_announcements where id = p_id and organization_id = p_organization_id for update;
  if not found then
    raise exception 'Announcement not found.' using errcode = 'P0002';
  end if;
  if v.status not in ('draft','scheduled') then
    raise exception 'That isn''t possible: the announcement is %.', v.status using errcode = '22023';
  end if;
  if v.updated_at is distinct from p_updated_at then
    raise exception 'The announcement changed. Check it and send it again.' using errcode = '40001';
  end if;
  if v.expires_at <= now() or v.ack_due_at <= now() then
    raise exception 'Its expiry or acknowledgment date has passed.' using errcode = '22023';
  end if;
  if jsonb_typeof(p_recipients) is distinct from 'array' or jsonb_array_length(p_recipients) = 0 then
    raise exception 'Nobody would receive this announcement.' using errcode = '22023';
  end if;
  if jsonb_array_length(p_recipients) > 5000 then
    raise exception 'An announcement can go to at most 5,000 people.' using errcode = '22023';
  end if;
  if exists (
    select 1 from jsonb_to_recordset(p_recipients) as r(user_id uuid, personnel_id uuid, name text, location_id uuid)
    where (r.user_id is null and r.personnel_id is null)
      or (r.user_id is not null and not public.forge_msg_is_member(p_organization_id, r.user_id))
      or (r.personnel_id is not null and not exists (
        select 1 from public.forge_personnel p where p.id = r.personnel_id and p.organization_id = p_organization_id
          and (r.user_id is null or p.auth_user_id = r.user_id)))
      or (r.location_id is not null and not exists (select 1 from public.locations l where l.id = r.location_id and l.organization_id = p_organization_id))
  ) then
    raise exception 'Every recipient must belong to the company.' using errcode = '42501';
  end if;

  insert into public.forge_msg_recipients (organization_id, announcement_id, user_id, personnel_id, name, location_id, email_queued)
  select p_organization_id, p_id, r.user_id, r.personnel_id, coalesce(nullif(btrim(r.name), ''), 'Unknown'), r.location_id,
    r.user_id is not null and v.send_email and (v.require_ack or coalesce(pr.announcement_email, true))
  from jsonb_to_recordset(p_recipients) as r(user_id uuid, personnel_id uuid, name text, location_id uuid)
  left join public.forge_msg_preferences pr on pr.organization_id = p_organization_id and pr.user_id = r.user_id;

  v_title := left(case when v.priority = 'important' then 'Important: ' else '' end || v.title, 200);
  insert into public.forge_notification_events (organization_id, source_module, event_type, visibility, resource_type, resource_id, actor_user_id, title, body, payload)
  values (p_organization_id, 'messaging', 'announcement_sent', 'customer', 'announcement', p_id, p_actor_user_id, v_title, left(v.body, 2000),
    jsonb_build_object('kind', 'announcement_sent', 'announcement_number', v.announcement_number, 'dedupe_key', 'announcement:' || p_id::text))
  returning id into v_event;
  insert into public.forge_notification_deliveries (event_id, organization_id, recipient_user_id, recipient_audience, channel, status, title, body, link_path, sent_at)
  select v_event, p_organization_id, r.user_id, 'customer', c.channel, case when c.channel = 'in_app' then 'sent' else 'pending' end,
    v_title, left(v.body, 2000), '/messaging/announcements/' || p_id::text, case when c.channel = 'in_app' then now() end
  from public.forge_msg_recipients r
  cross join (values ('in_app'), ('email')) as c(channel)
  where r.announcement_id = p_id and r.user_id is not null and (c.channel = 'in_app' or r.email_queued);

  if v.send_sms then
    select array_agg(personnel_id) into v_people from public.forge_msg_recipients where announcement_id = p_id and personnel_id is not null;
    v_sms := public.forge_sms_enqueue(p_organization_id, 'announcements', p_id, 'sent', v_people, v.sms_text,
      least(coalesce(v.expires_at, 'infinity'::timestamptz), now() + interval '24 hours'));
  end if;
  -- Someone without an account who isn't being texted wasn't reached.
  delete from public.forge_msg_recipients r
  where r.announcement_id = p_id and r.user_id is null
    and not exists (select 1 from public.forge_sms_outbox o where o.source_id = p_id and o.purpose = 'announcements' and o.phone = public.forge_sms_e164((select p.phone from public.forge_personnel p where p.id = r.personnel_id))
      and (select s.eligible from public.forge_sms_status(p_organization_id, r.personnel_id, 'announcements') s));
  select count(*) into v_count from public.forge_msg_recipients where announcement_id = p_id;
  if v_count = 0 then
    raise exception 'Nobody would receive this announcement.' using errcode = '22023';
  end if;

  update public.forge_msg_announcements set status = 'sent', scheduled_for = null, problem = null, recipient_count = v_count,
    sms_count = coalesce((v_sms->>'queued')::integer, 0), sent_by = p_actor_user_id, sent_at = now(), updated_at = now()
  where id = p_id;
  return jsonb_build_object('recipients', v_count, 'sms', v_sms);
end;
$$;

-- A recipient opened it, or acknowledged it. The first time counts.
create or replace function public.forge_msg_announcement_seen(p_organization_id uuid, p_user_id uuid, p_id uuid, p_acknowledge boolean)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform set_config('forge.msg_workflow', 'on', true);
  if not public.forge_msg_is_member(p_organization_id, p_user_id)
     or not exists (select 1 from public.forge_msg_recipients where announcement_id = p_id and organization_id = p_organization_id and user_id = p_user_id) then
    raise exception 'Announcement not found.' using errcode = 'P0002';
  end if;
  if coalesce(p_acknowledge, false) and not (select require_ack from public.forge_msg_announcements where id = p_id) then
    raise exception 'This announcement doesn''t need an acknowledgment.' using errcode = '22023';
  end if;
  update public.forge_msg_recipients set read_at = coalesce(read_at, now()),
    acknowledged_at = case when coalesce(p_acknowledge, false) then coalesce(acknowledged_at, now()) else acknowledged_at end
  where announcement_id = p_id and user_id = p_user_id;
end;
$$;

-- Marks the acknowledgment reminders that are due and returns them, so each goes out once: from ack_reminder_hours
-- before the due time until the announcement expires, to active members who haven't acknowledged.
create or replace function public.forge_msg_claim_ack_reminders(p_organization_id uuid, p_now timestamptz default null)
returns table (recipient_id uuid, announcement_id uuid, user_id uuid)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_now timestamptz := coalesce(p_now, now());
  v_hours integer := coalesce((select ack_reminder_hours from public.forge_msg_settings where organization_id = p_organization_id), 24);
begin
  perform set_config('forge.msg_workflow', 'on', true);
  return query
  update public.forge_msg_recipients r set reminded_at = v_now
  from public.forge_msg_announcements a
  where a.id = r.announcement_id and r.organization_id = p_organization_id and a.status = 'sent' and a.require_ack
    and a.ack_due_at is not null and v_now >= a.ack_due_at - make_interval(hours => v_hours) and (a.expires_at is null or a.expires_at > v_now)
    and r.user_id is not null and r.acknowledged_at is null and r.reminded_at is null
    and public.forge_msg_is_member(p_organization_id, r.user_id)
  returning r.id, r.announcement_id, r.user_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- Guards
-- ---------------------------------------------------------------------------

create or replace function public.forge_msg_workflow_guard()
returns trigger
language plpgsql
as $$
begin
  if coalesce(current_setting('forge.msg_workflow', true), '') <> 'on' and pg_trigger_depth() <= 1 then
    raise exception 'Messaging records change only through the Messaging workflow.' using errcode = '42501';
  end if;
  return coalesce(new, old);
end;
$$;

-- Consents never change. A message can only be removed. A sent or canceled announcement is final. Fields are read
-- through jsonb: not every table has every column.
create or replace function public.forge_msg_record_guard()
returns trigger
language plpgsql
as $$
begin
  if pg_trigger_depth() > 1 then
    return coalesce(new, old);
  end if;
  if tg_op = 'DELETE' then
    raise exception 'Messaging records are kept.' using errcode = '42501';
  end if;
  if tg_table_name = 'forge_sms_consents' then
    raise exception 'A consent record can''t be changed; record a new one.' using errcode = '42501';
  end if;
  if tg_table_name = 'forge_msg_messages' and (
    (to_jsonb(new) - 'removed_at') is distinct from (to_jsonb(old) - 'removed_at') or to_jsonb(old)->>'removed_at' is not null
  ) then
    raise exception 'A sent message can''t be changed.' using errcode = '42501';
  end if;
  if tg_table_name = 'forge_msg_announcements' and to_jsonb(old)->>'status' in ('sent','canceled') then
    raise exception 'A sent or canceled announcement can''t be changed.' using errcode = '42501';
  end if;
  return new;
end;
$$;

do $$
declare
  v_t text;
begin
  foreach v_t in array array['forge_msg_settings','forge_msg_preferences','forge_msg_threads','forge_msg_members','forge_msg_messages','forge_msg_attachments',
    'forge_msg_groups','forge_msg_templates','forge_msg_announcements','forge_msg_recipients','forge_sms_consents','forge_sms_outbox']
  loop
    execute format('drop trigger if exists %I on public.%I', v_t || '_workflow', v_t);
    execute format('create trigger %I before insert or update or delete on public.%I for each row execute function public.forge_msg_workflow_guard()', v_t || '_workflow', v_t);
    execute format('alter table public.%I enable row level security', v_t);
    execute format('revoke all on public.%I from anon, authenticated', v_t);
    execute format('grant all on public.%I to service_role', v_t);
  end loop;
  foreach v_t in array array['forge_msg_messages','forge_msg_announcements','forge_sms_consents']
  loop
    execute format('drop trigger if exists %I on public.%I', v_t || '_record', v_t);
    execute format('create trigger %I before update or delete on public.%I for each row execute function public.forge_msg_record_guard()', v_t || '_record', v_t);
  end loop;
end;
$$;

-- Server only: every function in this slice.
do $$
declare
  v_fn regprocedure;
begin
  for v_fn in
    select p.oid::regprocedure from pg_proc p
    where p.pronamespace = 'public'::regnamespace and (p.proname like 'forge\_msg\_%' or p.proname like 'forge\_sms\_%')
  loop
    execute format('revoke all on function %s from public, anon, authenticated', v_fn);
    execute format('grant execute on function %s to service_role', v_fn);
  end loop;
end;
$$;

-- Message attachments.
insert into storage.buckets (id, name, public, file_size_limit)
values ('forge-messaging', 'forge-messaging', false, 26214400)
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit;

-- ---------------------------------------------------------------------------
-- Permissions. Anyone can open an announcement sent to them, whatever their permissions. None of these opens a
-- conversation the person isn't in.
-- ---------------------------------------------------------------------------

insert into public.forge_permission_registry
  (permission_key, feature_key, name, description, permission_group, action, tenant_assignable, tenant_can_scope, default_scope, is_sensitive, requires_confirmation, audit_use, danger_level, sort_order)
values
  ('messaging.use', 'messaging', 'Use Messaging', 'Start and take part in direct and group conversations.', 'Messaging', 'use', true, false, 'organization', false, false, true, 'normal', 10),
  ('messaging.announce', 'messaging', 'Send Announcements', 'Write, schedule and send announcements and see who read and acknowledged them.', 'Messaging', 'announce', true, true, 'location', true, false, true, 'sensitive', 20),
  ('messaging.manage', 'messaging', 'Manage Messaging', 'Manage audience groups, templates, text message consents and settings. Does not open private conversations.', 'Messaging', 'manage', true, false, 'organization', true, false, true, 'sensitive', 30)
on conflict (permission_key) do update
set feature_key = excluded.feature_key, name = excluded.name, description = excluded.description, permission_group = excluded.permission_group,
    action = excluded.action, tenant_can_scope = excluded.tenant_can_scope, default_scope = excluded.default_scope,
    is_sensitive = excluded.is_sensitive, danger_level = excluded.danger_level, sort_order = excluded.sort_order, updated_at = now();

insert into public.forge_role_template_permissions (template_id, permission_id, allowed, scope)
select rt.id, p.id, true, v.scope
from (values
  ('standard-user', 'messaging.use', 'organization'),
  ('supervisor', 'messaging.use', 'organization'),
  ('supervisor', 'messaging.announce', 'location'),
  ('safety-manager', 'messaging.use', 'organization'),
  ('safety-manager', 'messaging.announce', 'organization'),
  ('company-admin', 'messaging.use', 'organization'),
  ('company-admin', 'messaging.announce', 'organization'),
  ('company-admin', 'messaging.manage', 'organization')
) as v(template_key, permission_key, scope)
join public.forge_role_templates rt on rt.template_key = v.template_key
join public.forge_permission_registry p on p.permission_key = v.permission_key
on conflict (template_id, permission_id) do update set allowed = true, scope = excluded.scope;

insert into public.forge_tenant_role_permissions (role_id, permission_id, allowed, scope)
select r.id, p.id, true, v.scope
from (values
  ('employee', 'messaging.use', 'organization'),
  ('supervisor', 'messaging.use', 'organization'),
  ('supervisor', 'messaging.announce', 'location'),
  ('location-administrator', 'messaging.use', 'organization'),
  ('location-administrator', 'messaging.announce', 'location'),
  ('company-administrator', 'messaging.use', 'organization'),
  ('company-administrator', 'messaging.announce', 'organization'),
  ('company-administrator', 'messaging.manage', 'organization'),
  ('company-owner', 'messaging.use', 'organization'),
  ('company-owner', 'messaging.announce', 'organization'),
  ('company-owner', 'messaging.manage', 'organization')
) as v(role_key, permission_key, scope)
join public.forge_tenant_roles r on r.role_key = v.role_key
join public.forge_permission_registry p on p.permission_key = v.permission_key
on conflict (role_id, permission_id) do update set allowed = true, scope = excluded.scope;

-- How many of these employees can be texted for a purpose (for the emergency compose screen).
create or replace function public.forge_sms_count_eligible(p_organization_id uuid, p_personnel_ids uuid[], p_purpose text)
returns integer
language sql
stable
security definer
set search_path = public
as $$
  select count(distinct s.phone)::integer
  from unnest(coalesce(p_personnel_ids, '{}')) as p(id)
  cross join lateral public.forge_sms_status(p_organization_id, p.id, p_purpose) s
  where s.eligible;
$$;

revoke all on function public.forge_sms_count_eligible(uuid, uuid[], text) from public, anon, authenticated;
grant execute on function public.forge_sms_count_eligible(uuid, uuid[], text) to service_role;
