-- Port slice 26b: Messaging, what the pages need.
--
--   - Bulk reads for the conversation list, one conversation (removed messages come back without their text, links and
--     files), the header badge, the people picker and the consent list. Lists that can be long come back as one jsonb
--     value, because the API cuts row results off at 1,000.
--   - Message notices: one per person per unread stretch, in one statement however big the group is. A unique index
--     keeps two sends at the same moment from both notifying someone.
--   - Acknowledgment reminders are marked and their notices written in one transaction, so a failure loses neither.
--   - Fixes to 20261205100000_s26_messaging.sql:
--       * forge_sms_cancel left texts that were being sent. If such a send failed and was retried, an old "evacuate"
--         text could go out after the all-clear. A canceled text is now never sent again.
--       * forge_sms_finish didn't take the lock forge_sms_record_consent relies on, so a consent recorded by an
--         administrator could cross a STOP and be the latest row.
--       * A person signs for the number shown to them. If the number on the record has changed since, the consent is
--         refused instead of being recorded for a number they never saw.
--       * forge_sms_claim locked texts it wasn't taking, which hid them from other workers.
--       * forge_msg_announcement_status can check the version, so the worker (or an old page) can't unschedule,
--         schedule or cancel an announcement someone has just changed.

alter table public.forge_sms_outbox add column if not exists cancel_requested boolean not null default false;

-- One message notice per person and unread stretch.
create unique index if not exists forge_notification_events_message_key
  on public.forge_notification_events ((payload->>'dedupe_key'))
  where source_module = 'messaging' and event_type = 'message_received';

-- ---------------------------------------------------------------------------
-- Conversations
-- ---------------------------------------------------------------------------

-- Whether someone is in a conversation now, without locking it. Null when they aren't, the same as for one that doesn't
-- exist. Routes use it before reading an upload or opening a file.
create or replace function public.forge_msg_access(p_organization_id uuid, p_user_id uuid, p_thread_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'thread_id', t.id,
    'thread_type', t.thread_type,
    'owner_user_id', t.owner_user_id,
    'allow_attachments', coalesce((select s.allow_attachments from public.forge_msg_settings s where s.organization_id = p_organization_id), true))
  from public.forge_msg_threads t
  join public.forge_msg_members m on m.thread_id = t.id and m.user_id = p_user_id and m.left_at is null
  where t.id = p_thread_id and t.organization_id = p_organization_id and t.archived_at is null
    and public.forge_msg_is_member(p_organization_id, p_user_id);
$$;

create or replace function public.forge_msg_user_name(p_user_id uuid)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select coalesce((select coalesce(nullif(btrim(u.name), ''), u.email) from public.users u where u.user_id = p_user_id), 'Former user')::text;
$$;

-- One conversation for one of its members, or null. Messages: the newest p_limit, the ones before p_before, or the
-- first ones after p_after (more = there are others). removed_ids: every removed message at or after p_from, and any
-- earlier one that a message from p_from on replies to, so a page can clear what it already shows.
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
    'sender_name', public.forge_msg_user_name(m.sender_user_id),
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
        'sender_name', public.forge_msg_user_name(r.sender_user_id),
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

-- Everything the conversation list shows: forge_msg_inbox, plus the other people (up to 4 names and a count) and the
-- last message. A removed last message comes back without its text.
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
      'sender_name', public.forge_msg_user_name(m.sender_user_id),
      'removed', m.removed_at is not null,
      'body', case when m.removed_at is null then left(m.body, 400) else '' end,
      'links', case when m.removed_at is null then cardinality(m.links) else 0 end,
      'files', case when m.removed_at is null then (select count(*) from public.forge_msg_attachments a where a.message_id = m.id) else 0 end) as message
    from public.forge_msg_messages m where m.thread_id = i.thread_id and m.seq = i.last_seq
  ) l on true;
$$;

-- The header badge: unread messages in conversations that aren't muted, counted up to 100.
create or replace function public.forge_msg_unread(p_organization_id uuid, p_user_id uuid)
returns integer
language sql
stable
security definer
set search_path = public
as $$
  select count(*)::integer from (
    select 1
    from public.forge_msg_members m
    join public.forge_msg_threads t on t.id = m.thread_id and t.archived_at is null and t.last_seq > m.last_read_seq
    join public.forge_msg_messages x on x.thread_id = t.id and x.seq > m.last_read_seq and x.removed_at is null and x.sender_user_id is distinct from p_user_id
    where m.organization_id = p_organization_id and m.user_id = p_user_id and m.left_at is null and not m.muted
      and public.forge_msg_is_member(p_organization_id, p_user_id)
    limit 100
  ) unread;
$$;

-- Tells the other members about a message: in-app, and by email for people who asked for it. The notice never holds the
-- message's text. Locks the conversation like sending and reading do, so someone who has just read it isn't told again.
create or replace function public.forge_msg_queue_notices(p_organization_id uuid, p_message_id uuid)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_message public.forge_msg_messages;
  v_thread public.forge_msg_threads;
  v_title text;
  v_body text;
  v_events uuid[];
begin
  select * into v_message from public.forge_msg_messages where id = p_message_id and organization_id = p_organization_id;
  if not found then
    return 0;
  end if;
  select * into v_thread from public.forge_msg_threads where id = v_message.thread_id and archived_at is null for update;
  -- Read again: the message may have been removed while we waited.
  if not found or exists (select 1 from public.forge_msg_messages where id = p_message_id and removed_at is not null) then
    return 0;
  end if;
  v_title := left('New message from ' || public.forge_msg_user_name(v_message.sender_user_id), 200);
  v_body := case when v_thread.thread_type = 'group' then 'In ' || v_thread.title || '.' else 'Open Forge to read it.' end;

  with added as (
    insert into public.forge_notification_events (organization_id, source_module, event_type, visibility, resource_type, resource_id, actor_user_id, title, body, payload)
    select p_organization_id, 'messaging', 'message_received', 'customer', 'message_thread', v_thread.id, v_message.sender_user_id, v_title, v_body,
      jsonb_build_object('kind', 'message_received', 'recipient_user_id', m.user_id,
        'dedupe_key', 'message:' || v_thread.id || ':' || m.user_id || ':' || m.last_read_seq)
    from public.forge_msg_members m
    where m.thread_id = v_thread.id and m.left_at is null and not m.muted and m.user_id is distinct from v_message.sender_user_id
      and m.last_read_seq < v_message.seq and public.forge_msg_is_member(p_organization_id, m.user_id)
    on conflict ((payload->>'dedupe_key')) where source_module = 'messaging' and event_type = 'message_received' do nothing
    returning id
  )
  select array_agg(id) into v_events from added;

  -- A separate statement, because the delivery guard looks up each event.
  insert into public.forge_notification_deliveries (event_id, organization_id, recipient_user_id, recipient_audience, channel, status, title, body, link_path, sent_at)
  select e.id, p_organization_id, (e.payload->>'recipient_user_id')::uuid, 'customer', c.channel, case when c.channel = 'in_app' then 'sent' else 'pending' end,
    v_title, v_body, '/messaging/t/' || v_thread.id, case when c.channel = 'in_app' then now() end
  from public.forge_notification_events e
  left join public.forge_msg_preferences p on p.organization_id = p_organization_id and p.user_id = (e.payload->>'recipient_user_id')::uuid
  cross join (values ('in_app'), ('email')) as c(channel)
  where e.id = any(coalesce(v_events, '{}')) and (c.channel = 'in_app' or coalesce(p.message_email, false));
  return coalesce(cardinality(v_events), 0);
end;
$$;

-- People for the pickers, with their job, department and site: 'members' are active members of the company (ids are user
-- ids), 'employees' are active employee records. p_ids looks up people already chosen instead of searching.
create or replace function public.forge_msg_people(p_organization_id uuid, p_kind text, p_query text, p_ids uuid[] default null, p_limit integer default 20)
returns table (id uuid, name text, job_title text, department text, location text)
language sql
stable
security definer
set search_path = public
as $$
  select x.id, x.name, x.job_title, x.department, x.location
  from (
    select m.user_id as id, public.forge_msg_user_name(m.user_id) as name, p.job_title::text, d.name::text as department, l.name::text as location
    from public.organization_memberships m
    left join lateral (
      select e.* from public.forge_personnel e
      where e.organization_id = p_organization_id and e.auth_user_id = m.user_id and e.archived_at is null and coalesce(e.employment_status, 'active') = 'active'
      order by e.created_at, e.id limit 1
    ) p on true
    left join public.forge_departments d on d.id = p.department_id
    left join public.locations l on l.id = p.location_id
    where p_kind = 'members' and m.organization_id = p_organization_id and m.is_active
    union all
    select e.id, btrim(coalesce(nullif(e.preferred_name, ''), e.first_name, '') || ' ' || coalesce(e.last_name, '')), e.job_title::text, d.name::text, l.name::text
    from public.forge_personnel e
    left join public.forge_departments d on d.id = e.department_id
    left join public.locations l on l.id = e.location_id
    where p_kind = 'employees' and e.organization_id = p_organization_id and e.archived_at is null and coalesce(e.employment_status, 'active') = 'active'
  ) x
  where (p_ids is null or x.id = any(p_ids))
    and (coalesce(btrim(p_query), '') = '' or position(lower(btrim(p_query)) in lower(concat_ws(' ', x.name, x.job_title, x.department, x.location))) > 0)
  order by lower(x.name), x.id
  limit least(greatest(coalesce(p_limit, 20), 1), 1000);
$$;

-- ---------------------------------------------------------------------------
-- Announcements
-- ---------------------------------------------------------------------------

-- Marks the reminders that are due and writes their notices (in-app and email, whatever the person's email preference)
-- in one transaction: if the notices can't be written, nothing is marked and the next run tries again.
create or replace function public.forge_msg_send_ack_reminders(p_organization_id uuid, p_now timestamptz default null)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_now timestamptz := coalesce(p_now, now());
  v_zone text := coalesce((select nullif(timezone, '') from public.organizations where id = p_organization_id), 'America/Chicago');
  v_row record;
  v_a public.forge_msg_announcements;
  v_event uuid;
  v_title text;
  v_body text;
  v_total integer := 0;
begin
  for v_row in
    select r.announcement_id, array_agg(r.user_id) as users
    from public.forge_msg_claim_ack_reminders(p_organization_id, p_now) r group by r.announcement_id
  loop
    select * into v_a from public.forge_msg_announcements where id = v_row.announcement_id;
    v_title := left('Please acknowledge: ' || v_a.title, 200);
    v_body := 'Open ' || v_a.announcement_number || ' and acknowledge it. It ' || case when v_a.ack_due_at <= v_now then 'was' else 'is' end || ' due '
      || to_char(v_a.ack_due_at at time zone v_zone, 'FMMonth FMDD, YYYY "at" FMHH12:MI AM') || ' (company time).';
    insert into public.forge_notification_events (organization_id, source_module, event_type, visibility, resource_type, resource_id, title, body, payload)
    values (p_organization_id, 'messaging', 'announcement_reminder', 'customer', 'announcement', v_a.id, v_title, v_body,
      jsonb_build_object('kind', 'announcement_reminder', 'announcement_number', v_a.announcement_number))
    returning id into v_event;
    insert into public.forge_notification_deliveries (event_id, organization_id, recipient_user_id, recipient_audience, channel, status, title, body, link_path, sent_at)
    select v_event, p_organization_id, u, 'customer', c.channel, case when c.channel = 'in_app' then 'sent' else 'pending' end,
      v_title, v_body, '/messaging/announcements/' || v_a.id, case when c.channel = 'in_app' then now() end
    from unnest(v_row.users) u cross join (values ('in_app'), ('email')) as c(channel);
    v_total := v_total + cardinality(v_row.users);
  end loop;
  return v_total;
end;
$$;

-- As before, with the version to change (p_updated_at): an announcement changed since then is refused (40001).
drop function if exists public.forge_msg_announcement_status(uuid, uuid, uuid, text, timestamptz, text);
create or replace function public.forge_msg_announcement_status(p_organization_id uuid, p_actor_user_id uuid, p_id uuid, p_action text, p_at timestamptz default null, p_problem text default null, p_updated_at timestamptz default null)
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
  if p_updated_at is not null and v.updated_at is distinct from p_updated_at then
    raise exception 'The announcement changed. Check it and try again.' using errcode = '40001';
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

-- ---------------------------------------------------------------------------
-- Text messages and consent
-- ---------------------------------------------------------------------------

-- Every current employee record with both consents, for the consent list: why each can't be texted (from
-- forge_sms_status; a null reason means they can be), the last row, and whether the last revocation was a STOP from the
-- number now on the record. Only the number's last four digits.
create or replace function public.forge_sms_people(p_organization_id uuid, p_personnel_ids uuid[] default null)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', p.id,
    'name', btrim(coalesce(nullif(p.preferred_name, ''), p.first_name, '') || ' ' || coalesce(p.last_name, '')),
    'employee_number', p.employee_number,
    'job_title', p.job_title,
    'location_id', p.location_id,
    'user_id', p.auth_user_id,
    'active', coalesce(p.employment_status, 'active') = 'active',
    'last4', right(public.forge_sms_e164(p.phone), 4),
    'purposes', s.purposes) order by lower(p.last_name), lower(p.first_name), p.id), '[]'::jsonb)
  from public.forge_personnel p
  cross join lateral (
    select jsonb_object_agg(k.purpose, jsonb_build_object(
      'reason', st.reason, 'action', c.action, 'method', c.method, 'at', c.created_at,
      'stopped', coalesce(v.method = 'carrier_stop' and v.phone = st.phone, false))) as purposes
    from (values ('emergency'), ('announcements')) as k(purpose)
    cross join lateral public.forge_sms_status(p_organization_id, p.id, k.purpose) st
    left join lateral (
      select x.action, x.method, x.created_at from public.forge_sms_consents x
      where x.organization_id = p_organization_id and x.personnel_id = p.id and x.purpose = k.purpose order by x.seq desc limit 1
    ) c on true
    left join lateral (
      select x.method, x.phone from public.forge_sms_consents x
      where x.organization_id = p_organization_id and x.personnel_id = p.id and x.purpose = k.purpose and x.action = 'revoked' order by x.seq desc limit 1
    ) v on true
  ) s
  where p.organization_id = p_organization_id and p.archived_at is null and (p_personnel_ids is null or p.id = any(p_personnel_ids));
$$;

-- Cancels the texts of a source that haven't been sent. One being sent right now can't be called back, but it won't be
-- tried again if this attempt fails.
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
  update public.forge_sms_outbox set status = case when status = 'pending' then 'canceled' else status end, cancel_requested = true, updated_at = now()
  where organization_id = p_organization_id and source_id = p_source_id and status in ('pending', 'sending') and not cancel_requested;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

-- Takes texts to send. As before, except that a canceled text whose sender died isn't sent again, and each text is
-- locked on its own. A loop over "for update" rows fetches and locks them in batches, so one worker also locked texts
-- it wasn't taking, and another worker (for example one sending a new emergency alert) found nothing to send.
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
    status = case when purpose = 'emergency' and not cancel_requested then 'pending' else 'uncertain' end,
    last_error = case when purpose = 'emergency' and not cancel_requested then 'The sender stopped partway; sending again.' else 'The sender stopped partway; it may or may not have been sent, so it is not sent again.' end,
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
    -- No limit here: texts that get skipped must not hide the ones behind them.
    order by (o.purpose = 'emergency') desc, o.created_at, o.id
  loop
    exit when v_taken >= least(greatest(coalesce(p_limit, 20), 1), 100);
    -- Read again with the lock: another worker may have taken it, or it may have been canceled, since the list was read.
    select * into v_row from public.forge_sms_outbox where id = v_row.id and status = 'pending' and next_attempt_at <= v_now for update skip locked;
    continue when not found;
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

-- Records a send. As before, plus: a canceled text is never retried, and a STOP takes the same lock as a consent.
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
    when v_row.cancel_requested and coalesce((p_result->>'retryable')::boolean, false) then 'canceled'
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
    -- The same lock as forge_sms_record_consent, so a consent and a STOP can't cross.
    perform 1 from public.forge_personnel p
    where p.id in (select c.personnel_id from public.forge_sms_consents c where c.phone = v_row.phone)
    order by p.id for no key update;
    -- Someone else with this number may have no consent row to lock by. Always taken after the employee locks.
    perform pg_advisory_xact_lock(hashtext('forge_sms_phone:' || v_row.phone));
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

-- Records a consent or a revocation. As before, plus phone_shown: the number the signer saw (or its last digits, for a
-- signed form), which must match the number on the record.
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
    if right(v_phone, length(coalesce(p_data->>'phone_shown', ''))) <> coalesce(p_data->>'phone_shown', '') then
      raise exception 'The mobile number on the record changed. Check the number, then sign again.' using errcode = '22023';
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
      -- Waits for a STOP from this number that is being recorded (forge_sms_finish takes the same lock).
      perform pg_advisory_xact_lock(hashtext('forge_sms_phone:' || v_phone));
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
