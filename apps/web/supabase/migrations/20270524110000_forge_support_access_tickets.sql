-- Forge Support access, tied to help desk tickets.
--
-- A support access request made from a ticket links to it (forge_support_access_grants.ticket_id). Every step of that
-- grant (requested, approved, declined, revoked, ended, expired, session opened or ended) is posted to the ticket as a
-- public forge_support_events row, so the customer and Forge both see it. Resolving or closing the ticket ends its
-- pending or open access and any open sessions.
--
-- The existing forge_support_access_* functions keep working unchanged: the ticket events come from triggers on the
-- grants and sessions tables, so every path (company page, staff console, ticket, Forge Admin, the expiry job) posts
-- them the same way.

alter table public.forge_support_access_grants
  add column if not exists ticket_id uuid references public.forge_support_tickets(id) on delete set null,
  add column if not exists end_reason text;

create index if not exists forge_support_access_grants_ticket_idx
  on public.forge_support_access_grants(ticket_id) where ticket_id is not null;

-- Staff ask from a ticket: p_ticket_id must be an open ticket of the same company. Replaces the 5-argument version.
drop function if exists public.forge_support_access_request(uuid, uuid, text, integer, text);

create or replace function public.forge_support_access_request(
  p_org uuid, p_staff uuid, p_reason text, p_hours integer, p_ticket text default null, p_ticket_id uuid default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
  v_hours integer := least(greatest(coalesce(p_hours, 24), 1), 168);
  v_ticket public.forge_support_tickets%rowtype;
begin
  if not public.forge_support_access_is_staff(p_staff) then
    raise exception 'Only Forge support staff can ask for access.' using errcode = '42501';
  end if;
  if not exists (select 1 from public.organizations where id = p_org and status = 'active') then
    raise exception 'That company does not exist.' using errcode = 'P0002';
  end if;
  if coalesce(trim(p_reason), '') = '' then
    raise exception 'Say why you need access.' using errcode = '22023';
  end if;
  if p_ticket_id is not null then
    select * into v_ticket from public.forge_support_tickets where id = p_ticket_id and organization_id = p_org;
    if v_ticket.id is null then
      raise exception 'That ticket does not belong to this company.' using errcode = '22023';
    end if;
    if v_ticket.status in ('resolved', 'closed') then
      raise exception 'That ticket is closed. Reopen it before asking for access.' using errcode = '55000';
    end if;
  end if;

  select id into v_id from public.forge_support_access_grants
   where organization_id = p_org and requested_by = p_staff and status = 'pending';
  if v_id is not null then
    return v_id;
  end if;

  insert into public.forge_support_access_grants (organization_id, reason, ticket_reference, ticket_id, requested_by, requested_hours)
  values (p_org, left(trim(p_reason), 500),
          coalesce(nullif(left(trim(coalesce(p_ticket, '')), 64), ''), v_ticket.ticket_number),
          p_ticket_id, p_staff, v_hours)
  returning id into v_id;

  perform public.forge_support_access_log(p_org, 'support.requested',
    'Forge Support asked for ' || v_hours || ' hours of read-only access: ' || left(trim(p_reason), 300), p_staff, 'support', v_id);
  return v_id;
end;
$$;

revoke all on function public.forge_support_access_request(uuid, uuid, text, integer, text, uuid) from public, anon, authenticated;
grant execute on function public.forge_support_access_request(uuid, uuid, text, integer, text, uuid) to service_role;

-- ---------------------------------------------------------------------------------------------------------------
-- Ticket events
-- ---------------------------------------------------------------------------------------------------------------

create or replace function public.forge_support_access_ticket_event(
  p_grant public.forge_support_access_grants, p_event text, p_actor uuid, p_detail text default null
)
returns void
language sql
security definer
set search_path = public
as $$
  insert into public.forge_support_events (organization_id, ticket_id, actor_user_id, event_type, to_value, detail, visibility, metadata)
  select p_grant.organization_id, p_grant.ticket_id, p_actor, 'support_access', p_event, left(p_detail, 300), 'public',
         jsonb_build_object('grant_id', p_grant.id, 'hours', p_grant.requested_hours, 'expires_at', p_grant.expires_at)
   where p_grant.ticket_id is not null;
$$;

create or replace function public.forge_support_access_grant_ticket_events()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.ticket_id is null then
    return new;
  end if;
  if tg_op = 'INSERT' then
    if new.status = 'pending' then
      perform public.forge_support_access_ticket_event(new, 'requested', new.requested_by, new.reason);
    elsif new.status = 'active' then
      perform public.forge_support_access_ticket_event(new, 'approved', new.approved_by, null);
    end if;
  elsif new.status is distinct from old.status then
    perform public.forge_support_access_ticket_event(
      new,
      case
        when new.status = 'active' then 'approved'
        when new.status = 'revoked' and new.end_reason = 'help request closed' then 'ended'
        else new.status
      end,
      case when new.status = 'active' then new.approved_by when new.status = 'expired' then null else new.ended_by end,
      new.end_reason
    );
  end if;
  return new;
end;
$$;

drop trigger if exists forge_support_access_grant_ticket_events on public.forge_support_access_grants;
create trigger forge_support_access_grant_ticket_events
after insert or update of status on public.forge_support_access_grants
for each row execute function public.forge_support_access_grant_ticket_events();

create or replace function public.forge_support_access_session_ticket_events()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_grant public.forge_support_access_grants;
begin
  select * into v_grant from public.forge_support_access_grants where id = new.grant_id;
  if v_grant.ticket_id is null then
    return new;
  end if;
  if tg_op = 'INSERT' then
    perform public.forge_support_access_ticket_event(v_grant, 'session_started', new.staff_user_id, null);
  elsif old.ended_at is null and new.ended_at is not null and coalesce(new.end_reason, '') in ('ended by staff', 'time limit') then
    -- Sessions ended by a revoke, an expiry or the ticket closing are covered by that grant event.
    perform public.forge_support_access_ticket_event(v_grant, 'session_ended', new.staff_user_id, new.end_reason);
  end if;
  return new;
end;
$$;

drop trigger if exists forge_support_access_session_ticket_events on public.forge_support_access_sessions;
create trigger forge_support_access_session_ticket_events
after insert or update of ended_at on public.forge_support_access_sessions
for each row execute function public.forge_support_access_session_ticket_events();

-- ---------------------------------------------------------------------------------------------------------------
-- Closing the ticket ends its access
-- ---------------------------------------------------------------------------------------------------------------

create or replace function public.forge_support_access_ticket_closed()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  g record;
begin
  if new.status not in ('resolved', 'closed') or old.status in ('resolved', 'closed') then
    return new;
  end if;
  for g in
    update public.forge_support_access_grants
       set status = 'revoked', end_reason = 'help request closed', ended_at = now(), updated_at = now()
     where ticket_id = new.id and status in ('active', 'pending')
    returning id, organization_id
  loop
    perform public.forge_support_access_log(g.organization_id, 'support.revoked',
      'Forge Support access ended because ticket ' || coalesce(new.ticket_number, '') || ' was closed', null, 'system', g.id);
    perform public.forge_support_access_end_sessions(g.id, null, 'help request closed', null, 'system');
  end loop;
  return new;
end;
$$;

drop trigger if exists forge_support_access_ticket_closed on public.forge_support_tickets;
create trigger forge_support_access_ticket_closed
after update of status on public.forge_support_tickets
for each row execute function public.forge_support_access_ticket_closed();

do $$
declare f text;
begin
  foreach f in array array[
    'forge_support_access_ticket_event(public.forge_support_access_grants,text,uuid,text)',
    'forge_support_access_grant_ticket_events()',
    'forge_support_access_session_ticket_events()',
    'forge_support_access_ticket_closed()'
  ] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
  end loop;
end;
$$;
