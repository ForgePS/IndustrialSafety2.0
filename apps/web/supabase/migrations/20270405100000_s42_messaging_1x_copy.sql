-- Port slice 42: conversations copied from Forge 1.0's Messaging.
--
-- A copied conversation opens for the people who were in it in 1.0, and nobody else, as every 2.0 conversation does.
-- 1.0 kept no order but the clock; the copy numbers messages in the order they were sent. History added to a
-- conversation the same two people already started in 2.0 goes before it, on numbers below 1.

-- ---------------------------------------------------------------------------
-- What 1.0 has that 2.0 didn't keep
-- ---------------------------------------------------------------------------

-- Who wrote a message, when they have no 2.0 login (they left, or are Forge staff).
alter table public.forge_msg_messages add column if not exists legacy_sender_name text check (legacy_sender_name is null or char_length(legacy_sender_name) between 1 and 300);

-- 1.0 had no limit on a message or its links. forge_msg_send keeps 2.0's: 8,000 characters and 5 links.
alter table public.forge_msg_messages drop constraint if exists forge_msg_messages_body_check;
alter table public.forge_msg_messages add constraint forge_msg_messages_body_check check (char_length(body) <= 1000000);
alter table public.forge_msg_messages drop constraint if exists forge_msg_messages_links_check;
alter table public.forge_msg_messages add constraint forge_msg_messages_links_check check (cardinality(links) <= 1000);

-- 'forge-1x-documents': a file read where 1.0 stored it.
alter table public.forge_msg_attachments add column if not exists storage_bucket text not null default 'forge-messaging' check (storage_bucket in ('forge-messaging', 'forge-1x-documents'));

-- ---------------------------------------------------------------------------
-- Reading and sending
-- ---------------------------------------------------------------------------

create or replace function public.forge_msg_sender_name(p_user_id uuid, p_legacy_name text)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select case when p_user_id is null and p_legacy_name is not null then p_legacy_name else public.forge_msg_user_name(p_user_id) end;
$$;

revoke all on function public.forge_msg_sender_name(uuid, text) from public, anon, authenticated;
grant execute on function public.forge_msg_sender_name(uuid, text) to service_role;

-- As in 20261205100000_s26_messaging.sql, with the length checked here, and a direct conversation closed when the other
-- person isn't in it (they have no 2.0 login), not only when they left the company.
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

  if v_thread.thread_type = 'direct' and not exists (
    select 1 from public.forge_msg_members m where m.thread_id = p_thread_id and m.user_id <> p_actor_user_id and public.forge_msg_is_member(p_organization_id, m.user_id)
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
  if char_length(v_body) > 8000 then
    raise exception 'A message can have at most 8,000 characters.' using errcode = '22023';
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

-- As in 20261205110000_s26b_messaging_ui.sql, with 1.0's name for a sender who has no login.
create or replace function public.forge_msg_view(
  p_organization_id uuid, p_user_id uuid, p_thread_id uuid,
  p_after bigint default null, p_before bigint default null, p_from bigint default null, p_limit integer default 100)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_thread public.forge_msg_threads;
  v_me public.forge_msg_members;
  v_limit integer := least(greatest(coalesce(p_limit, 100), 1), 200);
  v_ids uuid[];
  v_more boolean;
  v_messages jsonb;
  v_members jsonb;
  v_removed jsonb := '[]'::jsonb;
begin
  if public.forge_msg_access(p_organization_id, p_user_id, p_thread_id) is null then
    return null;
  end if;
  select * into v_thread from public.forge_msg_threads where id = p_thread_id;
  select * into v_me from public.forge_msg_members where thread_id = p_thread_id and user_id = p_user_id;

  if p_after is not null then
    select array_agg(x.id order by x.seq) into v_ids from (
      select m.id, m.seq from public.forge_msg_messages m where m.thread_id = p_thread_id and m.seq > p_after order by m.seq limit v_limit + 1) x;
  else
    select array_agg(x.id order by x.seq desc) into v_ids from (
      select m.id, m.seq from public.forge_msg_messages m where m.thread_id = p_thread_id and (p_before is null or m.seq < p_before)
      order by m.seq desc limit v_limit + 1) x;
  end if;
  v_more := coalesce(cardinality(v_ids), 0) > v_limit;
  v_ids := v_ids[1:v_limit];

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', m.id,
    'seq', m.seq,
    'sender_id', m.sender_user_id,
    'sender_name', public.forge_msg_sender_name(m.sender_user_id, m.legacy_sender_name),
    'created_at', m.created_at,
    'removed', m.removed_at is not null,
    'body', case when m.removed_at is null then m.body else '' end,
    'links', case when m.removed_at is null then to_jsonb(m.links) else '[]'::jsonb end,
    'files', case when m.removed_at is null then coalesce((
      select jsonb_agg(jsonb_build_object('id', a.id, 'name', a.file_name, 'mime', a.mime_type, 'size', a.size_bytes) order by a.created_at, a.id)
      from public.forge_msg_attachments a where a.message_id = m.id), '[]'::jsonb) else '[]'::jsonb end,
    'reply', (
      select jsonb_build_object(
        'id', r.id,
        'sender_name', public.forge_msg_sender_name(r.sender_user_id, r.legacy_sender_name),
        'removed', r.removed_at is not null,
        'body', case when r.removed_at is null then left(r.body, 400) else '' end,
        'links', case when r.removed_at is null then cardinality(r.links) else 0 end,
        'files', case when r.removed_at is null then (select count(*) from public.forge_msg_attachments a where a.message_id = r.id) else 0 end)
      from public.forge_msg_messages r where m.removed_at is null and r.id = m.reply_to_id)
  ) order by m.seq), '[]'::jsonb)
  into v_messages
  from public.forge_msg_messages m where m.id = any(coalesce(v_ids, '{}'));

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', x.user_id, 'name', x.name, 'last_read_seq', x.last_read_seq, 'active', x.active) order by lower(x.name), x.user_id), '[]'::jsonb)
  into v_members
  from (
    select m.user_id, public.forge_msg_user_name(m.user_id) as name, m.last_read_seq, public.forge_msg_is_member(p_organization_id, m.user_id) as active
    from public.forge_msg_members m where m.thread_id = p_thread_id and m.left_at is null
  ) x;

  if p_from is not null then
    select coalesce(jsonb_agg(m.id), '[]'::jsonb) into v_removed
    from public.forge_msg_messages m
    where m.thread_id = p_thread_id and m.removed_at is not null
      and (m.seq >= p_from or m.id in (select r.reply_to_id from public.forge_msg_messages r where r.thread_id = p_thread_id and r.seq >= p_from and r.reply_to_id is not null));
  end if;

  return jsonb_build_object(
    'id', v_thread.id,
    'thread_type', v_thread.thread_type,
    'title', v_thread.title,
    'description', v_thread.description,
    'owner_user_id', v_thread.owner_user_id,
    'last_seq', v_thread.last_seq,
    'muted', v_me.muted,
    'last_read_seq', v_me.last_read_seq,
    'allow_attachments', coalesce((select s.allow_attachments from public.forge_msg_settings s where s.organization_id = p_organization_id), true),
    'members', v_members,
    'messages', v_messages,
    'more', v_more,
    'removed_ids', v_removed);
end;
$$;

-- The same.
create or replace function public.forge_msg_overview(p_organization_id uuid, p_user_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(jsonb_agg(to_jsonb(i) || jsonb_build_object(
    'others', coalesce(o.names, '[]'::jsonb),
    'other_count', coalesce(o.total, 0),
    'last', l.message) order by i.last_message_at desc nulls last, i.thread_id), '[]'::jsonb)
  from public.forge_msg_inbox(p_organization_id, p_user_id) i
  left join lateral (
    select jsonb_agg(x.name order by lower(x.name)) filter (where x.n <= 4) as names, count(*) as total
    from (
      select public.forge_msg_user_name(m.user_id) as name, row_number() over (order by m.joined_at, m.user_id) as n
      from public.forge_msg_members m where m.thread_id = i.thread_id and m.user_id <> p_user_id and m.left_at is null
    ) x
  ) o on true
  left join lateral (
    select jsonb_build_object(
      'mine', m.sender_user_id is not distinct from p_user_id,
      'sender_name', public.forge_msg_sender_name(m.sender_user_id, m.legacy_sender_name),
      'removed', m.removed_at is not null,
      'body', case when m.removed_at is null then left(m.body, 400) else '' end,
      'links', case when m.removed_at is null then cardinality(m.links) else 0 end,
      'files', case when m.removed_at is null then (select count(*) from public.forge_msg_attachments a where a.message_id = m.id) else 0 end) as message
    from public.forge_msg_messages m where m.thread_id = i.thread_id and m.seq = i.last_seq
  ) l on true;
$$;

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
      select 'messaging'
    ) m
    order by module
  ) into v_modules;

  execute format('alter table %s drop constraint if exists forge_legacy_module_cutover_module_check', v_table);
  execute format('alter table %s add constraint forge_legacy_module_cutover_module_check check (module = any (%L::text[]))', v_table, v_modules);
end;
$$;
