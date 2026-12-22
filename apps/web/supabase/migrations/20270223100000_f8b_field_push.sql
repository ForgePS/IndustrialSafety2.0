-- Field slice F8b (docs/PORT_F8B_FIELD_PUSH.md): push notifications to a person's phone.
--
-- Push is one more channel of the shared notification outbox (forge_notification_deliveries). Every module already
-- writes an in-app notice there; when the person has a phone turned on for that company, the same notice gets a
-- 'push' row, which the server sends (lib/forgePush.ts). So who is told, muting and "once until read" stay the
-- modules' own rules.
--
-- - A phone is one browser's push subscription. It belongs to one person at a time: turning it on takes it from
--   whoever had it before. One person can have it on for several companies.
-- - Service role only. An endpoint is a secret address: whoever has it and the server's key can reach the phone.
-- - A push problem never undoes the notice it belongs to.

create table if not exists public.forge_push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  endpoint text not null check (endpoint ~ '^https://[^/@\s]+/\S+$' and char_length(endpoint) <= 1000),
  p256dh text not null check (p256dh ~ '^[A-Za-z0-9_-]{87}$'),
  auth text not null check (auth ~ '^[A-Za-z0-9_-]{22}$'),
  -- The server's public key it was made with. After a key change the push service refuses it until the phone renews it.
  server_key text not null check (server_key ~ '^[A-Za-z0-9_-]{87}$'),
  created_at timestamptz not null default now(),
  confirmed_at timestamptz not null default now(),
  last_sent_at timestamptz,
  constraint forge_push_subscriptions_device_key unique (endpoint, organization_id)
);

create index if not exists forge_push_subscriptions_person_idx on public.forge_push_subscriptions (user_id, organization_id);
create index if not exists forge_push_subscriptions_organization_idx on public.forge_push_subscriptions (organization_id);

alter table public.forge_push_subscriptions enable row level security;

revoke all on public.forge_push_subscriptions from anon, authenticated;
grant all on public.forge_push_subscriptions to service_role;

alter table public.forge_notification_deliveries drop constraint if exists forge_notification_deliveries_channel_check;
alter table public.forge_notification_deliveries
  add constraint forge_notification_deliveries_channel_check check (channel in ('in_app', 'email', 'sms', 'push'));

-- Turns a phone on for a person in a company, or renews it. p_replaces is the same phone's earlier endpoint, after the
-- browser made a new one: the person's other companies move to the new one too.
create or replace function public.forge_push_subscribe(
  p_organization_id uuid,
  p_user_id uuid,
  p_endpoint text,
  p_p256dh text,
  p_auth text,
  p_server_key text,
  p_replaces text default null
) returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not exists (select 1 from public.organization_memberships where organization_id = p_organization_id and user_id = p_user_id and is_active) then
    raise exception 'Not an active member of this company.' using errcode = '42501';
  end if;

  -- Two people turning the same phone on at once: one after the other, and the last one has it.
  perform pg_advisory_xact_lock(hashtextextended('forge_push:' || p_endpoint, 0));
  delete from public.forge_push_subscriptions where endpoint = p_endpoint and user_id <> p_user_id;

  insert into public.forge_push_subscriptions (organization_id, user_id, endpoint, p256dh, auth, server_key)
  select o.id, p_user_id, p_endpoint, p_p256dh, p_auth, p_server_key
  from (
    select p_organization_id as id
    union
    select organization_id from public.forge_push_subscriptions where user_id = p_user_id and endpoint in (p_endpoint, coalesce(p_replaces, p_endpoint))
  ) o
  on conflict (endpoint, organization_id) do update
    set p256dh = excluded.p256dh, auth = excluded.auth, server_key = excluded.server_key, confirmed_at = now();

  if p_replaces is not null and p_replaces <> p_endpoint then
    delete from public.forge_push_subscriptions where endpoint = p_replaces and user_id = p_user_id;
  end if;

  -- The ten phones used last. More are browsers the person has since replaced.
  delete from public.forge_push_subscriptions s
  using (
    select id, row_number() over (order by confirmed_at desc, id) as place
    from public.forge_push_subscriptions
    where user_id = p_user_id and organization_id = p_organization_id
  ) old
  where s.id = old.id and old.place > 10;
end;
$$;

-- Each in-app notice to a member also goes to their phones. Help desk staff notices ('internal') don't: they belong to
-- Forge's own console, not to a company's Field app.
create or replace function public.forge_push_queue()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  -- The rows added below fire this trigger again, with no in-app row among them.
  if not exists (select 1 from added where channel = 'in_app' and recipient_audience = 'customer') then
    return null;
  end if;

  begin
    insert into public.forge_notification_deliveries (event_id, organization_id, recipient_user_id, recipient_audience, channel, status, title, body, link_path)
    select a.event_id, a.organization_id, a.recipient_user_id, a.recipient_audience, 'push', 'pending', a.title, null, a.link_path
    from added a
    where a.channel = 'in_app' and a.recipient_audience = 'customer' and a.read_at is null
      and exists (select 1 from public.forge_push_subscriptions s where s.user_id = a.recipient_user_id and s.organization_id = a.organization_id)
    on conflict (event_id, recipient_user_id, channel) do nothing;
  exception when others then
    raise warning 'forge_push_queue: %', sqlerrm;
  end;

  return null;
end;
$$;

drop trigger if exists forge_push_queue on public.forge_notification_deliveries;
create trigger forge_push_queue
after insert on public.forge_notification_deliveries
referencing new table as added
for each statement execute function public.forge_push_queue();

create index if not exists forge_notification_deliveries_push_idx
  on public.forge_notification_deliveries (created_at) where channel = 'push' and status = 'pending';

-- Takes the next push notices to send, emergencies first, after closing those that no longer make sense: too old, already
-- read in the app, or an emergency message with a newer one for the same alert (never "evacuate" after "all clear").
-- A taken row is held for two minutes; `attempts` is the claim, so a sender that took too long can't record a result
-- over a later one. p_event_id takes one event's notices only. p_limit 0 only closes.
create or replace function public.forge_push_claim(p_limit integer, p_event_id uuid default null)
returns table (
  id uuid, organization_id uuid, user_id uuid, attempts integer, event_id uuid, source_module text, event_type text,
  resource_id uuid, by_person boolean, is_drill boolean, event_at timestamptz, expires_at timestamptz
)
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.forge_notification_deliveries d
  set status = case when d.attempts >= 5 then 'failed' else 'skipped' end, updated_at = now(),
    last_error = case
      when d.attempts >= 5 then coalesce(d.last_error, 'Not sent after 5 tries.')
      when d.created_at < now() - case when e.source_module = 'emergency_alerts' then interval '2 hours' else interval '24 hours' end then 'Too late to send.'
      when exists (select 1 from public.forge_notification_deliveries i where i.event_id = d.event_id and i.recipient_user_id = d.recipient_user_id and i.channel = 'in_app' and i.read_at is not null) then 'Already read in the app.'
      else 'Replaced by a newer message.'
    end
  from public.forge_notification_events e
  where e.id = d.event_id and d.channel = 'push' and d.status = 'pending'
    and (p_event_id is null or d.event_id = p_event_id)
    and (d.attempts = 0 or d.updated_at < now() - interval '2 minutes')
    and (
      d.attempts >= 5
      or d.created_at < now() - case when e.source_module = 'emergency_alerts' then interval '2 hours' else interval '24 hours' end
      or exists (select 1 from public.forge_notification_deliveries i where i.event_id = d.event_id and i.recipient_user_id = d.recipient_user_id and i.channel = 'in_app' and i.read_at is not null)
      or (e.source_module = 'emergency_alerts' and e.event_type in ('emergency_alert_issued', 'emergency_alert_update') and exists (
        select 1 from public.forge_notification_events n
        where n.resource_type = e.resource_type and n.resource_id = e.resource_id and n.source_module = e.source_module
          and n.event_type in ('emergency_alert_update', 'emergency_alert_all_clear') and n.created_at > e.created_at
      ))
    );

  return query
  with picked as (
    select d.id
    from public.forge_notification_deliveries d
    join public.forge_notification_events e on e.id = d.event_id
    where d.channel = 'push' and d.status = 'pending' and (p_event_id is null or d.event_id = p_event_id)
      and (d.attempts = 0 or d.updated_at < now() - interval '2 minutes')
    order by (e.source_module = 'emergency_alerts') desc, d.created_at, d.id
    limit greatest(p_limit, 0)
    for update of d skip locked
  ), taken as (
    update public.forge_notification_deliveries d
    set attempts = d.attempts + 1, updated_at = now()
    from picked where d.id = picked.id
    returning d.*
  )
  select t.id, t.organization_id, t.recipient_user_id, t.attempts, t.event_id, e.source_module, e.event_type, e.resource_id,
    e.actor_user_id is not null, coalesce((e.payload->>'is_drill')::boolean, false), e.created_at,
    t.created_at + case when e.source_module = 'emergency_alerts' then interval '2 hours' else interval '24 hours' end
  from taken t join public.forge_notification_events e on e.id = t.event_id
  order by (e.source_module = 'emergency_alerts') desc, t.created_at, t.id;
end;
$$;

revoke all on function public.forge_push_subscribe(uuid, uuid, text, text, text, text, text) from public, anon, authenticated;
revoke all on function public.forge_push_queue() from public, anon, authenticated;
revoke all on function public.forge_push_claim(integer, uuid) from public, anon, authenticated;
grant execute on function public.forge_push_subscribe(uuid, uuid, text, text, text, text, text) to service_role;
grant execute on function public.forge_push_claim(integer, uuid) to service_role;
