-- Port slice 48: 1.0's Help Desk tickets move into 2.0's Help Desk.
--
-- 1.0 keeps the name of whoever wrote, uploaded or asked. Some of them have no 2.0 login (people who left, Forge staff who
-- never signed in to 2.0), so those columns may now be empty when the name is kept beside them. Files stay in 1.0's storage.

-- ---- tickets ------------------------------------------------------------------------------------------------------
alter table public.forge_support_tickets alter column requester_user_id drop not null;
-- The number a ticket had in 1.0, when 2.0 had already given it to another ticket.
alter table public.forge_support_tickets add column if not exists legacy_ticket_number text;
create index if not exists forge_support_tickets_legacy_number_idx on public.forge_support_tickets (legacy_ticket_number) where legacy_ticket_number is not null;

alter table public.forge_support_tickets drop constraint if exists forge_support_tickets_requester_known;
alter table public.forge_support_tickets add constraint forge_support_tickets_requester_known check (requester_user_id is not null or requester_name is not null);

-- 1.0's limits, so nothing is cut. What people write in 2.0 is still held to 2.0's own limits when they write it.
alter table public.forge_support_tickets drop constraint if exists forge_support_tickets_subject_len;
alter table public.forge_support_tickets add constraint forge_support_tickets_subject_len check (char_length(subject) between 3 and 300);
alter table public.forge_support_tickets drop constraint if exists forge_support_tickets_description_len;
alter table public.forge_support_tickets add constraint forge_support_tickets_description_len check (char_length(description) between 10 and 20000);

-- ---- messages, history and files ----------------------------------------------------------------------------------
alter table public.forge_support_messages alter column author_user_id drop not null;
alter table public.forge_support_messages add column if not exists legacy_author_name text;
alter table public.forge_support_messages drop constraint if exists forge_support_messages_author_known;
alter table public.forge_support_messages add constraint forge_support_messages_author_known check (author_user_id is not null or legacy_author_name is not null);
alter table public.forge_support_messages drop constraint if exists forge_support_messages_body_len;
alter table public.forge_support_messages add constraint forge_support_messages_body_len check (char_length(body) between 1 and 20000);

alter table public.forge_support_events add column if not exists legacy_actor_name text;

alter table public.forge_support_attachments alter column uploaded_by drop not null;
alter table public.forge_support_attachments add column if not exists legacy_uploader_name text;
alter table public.forge_support_attachments drop constraint if exists forge_support_attachments_uploader_known;
alter table public.forge_support_attachments add constraint forge_support_attachments_uploader_known check (uploaded_by is not null or legacy_uploader_name is not null);
alter table public.forge_support_attachments add column if not exists storage_bucket text not null default 'forge-support';
alter table public.forge_support_attachments drop constraint if exists forge_support_attachments_bucket_valid;
alter table public.forge_support_attachments add constraint forge_support_attachments_bucket_valid check (storage_bucket in ('forge-support', 'forge-1x-documents'));

-- ---- rules that compared these people, now that they may be empty ---------------------------------------------------
-- "x <> y" is neither true nor false when x is empty, which would let the check pass.
do $$
declare
  v_change record;
  v_src text;
begin
  for v_change in
    select * from (values
      ('forge_support_remove_attachment', 'f.uploaded_by <> p_actor_user_id', 'f.uploaded_by is distinct from p_actor_user_id'),
      ('forge_support_submit_csat', 't.requester_user_id <> p_requester_user_id', 't.requester_user_id is distinct from p_requester_user_id'),
      ('forge_support_merge_tickets', 'w.user_id <> c.requester_user_id', 'w.user_id is distinct from c.requester_user_id'),
      ('forge_support_merge_tickets', 'if d.requester_user_id <> c.requester_user_id then', 'if d.requester_user_id is not null and d.requester_user_id is distinct from c.requester_user_id then')
    ) as t(fn, old, new)
  loop
    select pg_get_functiondef(p.oid) into strict v_src from pg_proc p where p.pronamespace = (select relnamespace from pg_class where oid = 'public.forge_support_tickets'::regclass) and p.proname = v_change.fn;
    if position(v_change.new in v_src) = 0 then
      if position(v_change.old in v_src) = 0 then
        raise exception '% has changed; update this migration to match it', v_change.fn;
      end if;
      execute replace(v_src, v_change.old, v_change.new);
    end if;
  end loop;
end;
$$;

-- ---- switching the module -------------------------------------------------------------------------------------------
-- Added to the modules the check already allows, so a module another migration added isn't dropped.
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
      select 'help_desk'
    ) m
    order by module
  ) into v_modules;

  execute format('alter table %s drop constraint if exists forge_legacy_module_cutover_module_check', v_table);
  execute format('alter table %s add constraint forge_legacy_module_cutover_module_check check (module = any (%L::text[]))', v_table, v_modules);
end;
$$;
