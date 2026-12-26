-- Forge Admin: a company's plan, billing status and term, feature overrides and limit overrides.
--
-- Run with the service role, as the staff member (p_actor): an active forge_owner, forge_creator or forge_billing.
-- Every change needs a reason and is written to forge_creator_audit_log (Forge's staff log and the company's activity
-- log). The rows are the same ones 2.0's Creator Console edits:
--   - plan, status, term, limits: the company's latest forge_subscriptions row (usage_limits holds limit overrides:
--     {"users": n, "locations": n}; 2.0 doesn't enforce them yet, they are recorded for billing)
--   - features: forge_tenant_entitlement_overrides (enabled true/false wins over the plan; no row or null = the plan),
--     the same rule lib/forgeFeatureAvailability.ts applies.
-- A company's own status (active, suspended, archived) is a lifecycle decision (forge_tenant_set_status); billing
-- status here doesn't change it.

create or replace function public.forge_plan_staff(p_actor uuid)
returns void
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if not exists (
    select 1 from public.forge_platform_users
    where user_id = p_actor and is_active and platform_role in ('forge_owner', 'forge_creator', 'forge_billing')
  ) then
    raise exception 'Forge owner, creator or billing access is required.' using errcode = '42501';
  end if;
end;
$$;

create or replace function public.forge_plan_reason(p_reason text)
returns text
language plpgsql
immutable
as $$
begin
  if char_length(btrim(coalesce(p_reason, ''))) < 8 then
    raise exception 'Give a reason (at least 8 characters).' using errcode = '22023';
  end if;
  return left(btrim(p_reason), 500);
end;
$$;

-- The company's current subscription (the newest row, as 2.0 reads it), or null.
create or replace function public.forge_plan_subscription(p_org uuid)
returns uuid
language sql
stable
security definer
set search_path = public
as $$
  select id from public.forge_subscriptions where organization_id = p_org order by created_at desc limit 1;
$$;

create or replace function public.forge_plan_log(p_actor uuid, p_org uuid, p_action text, p_entity text, p_entity_id text, p_before jsonb, p_after jsonb, p_reason text)
returns void
language sql
security definer
set search_path = public
as $$
  insert into public.forge_creator_audit_log (actor_user_id, organization_id, action, entity_type, entity_id, before_value, after_value, reason)
  values (p_actor, p_org, p_action, p_entity, p_entity_id, p_before, p_after, p_reason);
$$;

create or replace function public.forge_tenant_set_plan(p_actor uuid, p_org uuid, p_plan uuid, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_reason text;
  v_sub uuid;
  v_before uuid;
  v_plan record;
begin
  perform public.forge_plan_staff(p_actor);
  v_reason := public.forge_plan_reason(p_reason);
  if not exists (select 1 from public.organizations where id = p_org) then
    raise exception 'Company not found.' using errcode = 'P0002';
  end if;
  select id, name, status into v_plan from public.forge_plans where id = p_plan;
  if not found then
    raise exception 'That plan doesn''t exist.' using errcode = '22023';
  end if;
  if v_plan.status <> 'active' then
    raise exception 'That plan is %, so companies can''t be moved to it.', v_plan.status using errcode = '55000';
  end if;

  v_sub := public.forge_plan_subscription(p_org);
  if v_sub is null then
    insert into public.forge_subscriptions (organization_id, plan_id, status, starts_at) values (p_org, p_plan, 'onboarding', now()) returning id into v_sub;
  else
    select plan_id into v_before from public.forge_subscriptions where id = v_sub for update;
    if v_before = p_plan then
      raise exception 'The company is already on that plan.' using errcode = '55000';
    end if;
    update public.forge_subscriptions set plan_id = p_plan, updated_at = now() where id = v_sub;
  end if;

  perform public.forge_plan_log(p_actor, p_org, 'subscription.plan_changed', 'subscription', v_sub::text,
    jsonb_build_object('plan_id', v_before), jsonb_build_object('plan_id', p_plan, 'plan_name', v_plan.name), v_reason);
  return jsonb_build_object('subscription_id', v_sub, 'plan_id', p_plan);
end;
$$;

create or replace function public.forge_tenant_set_billing(p_actor uuid, p_org uuid, p_status text, p_term_ends date, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_reason text;
  v_sub uuid;
  v_before record;
begin
  perform public.forge_plan_staff(p_actor);
  v_reason := public.forge_plan_reason(p_reason);
  if p_status not in ('trial', 'onboarding', 'active', 'past_due', 'suspended', 'canceled') then
    raise exception 'Unknown billing status.' using errcode = '22023';
  end if;
  v_sub := public.forge_plan_subscription(p_org);
  if v_sub is null then
    raise exception 'This company has no subscription yet. Choose a plan first.' using errcode = '55000';
  end if;
  select status, current_term_ends_at into v_before from public.forge_subscriptions where id = v_sub for update;

  update public.forge_subscriptions set
    status = p_status,
    current_term_ends_at = coalesce((p_term_ends + time '23:59:59') at time zone 'UTC', current_term_ends_at),
    canceled_at = case when p_status = 'canceled' and canceled_at is null then now() when p_status <> 'canceled' then null else canceled_at end,
    updated_at = now()
  where id = v_sub;

  perform public.forge_plan_log(p_actor, p_org, 'subscription.billing_changed', 'subscription', v_sub::text,
    jsonb_build_object('status', v_before.status, 'current_term_ends_at', v_before.current_term_ends_at),
    jsonb_build_object('status', p_status, 'current_term_ends_at', p_term_ends), v_reason);
  return jsonb_build_object('subscription_id', v_sub, 'status', p_status);
end;
$$;

create or replace function public.forge_tenant_set_feature(p_actor uuid, p_org uuid, p_feature uuid, p_mode text, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_reason text;
  v_feature record;
  v_before jsonb;
  v_keeps_setting boolean;
begin
  perform public.forge_plan_staff(p_actor);
  v_reason := public.forge_plan_reason(p_reason);
  if p_mode not in ('on', 'off', 'inherit') then
    raise exception 'Choose on, off or follow the plan.' using errcode = '22023';
  end if;
  if not exists (select 1 from public.organizations where id = p_org) then
    raise exception 'Company not found.' using errcode = 'P0002';
  end if;
  select id, feature_key, name, requires_entitlement into v_feature from public.forge_feature_registry where id = p_feature;
  if not found then
    raise exception 'Unknown feature.' using errcode = '22023';
  end if;
  if not v_feature.requires_entitlement then
    raise exception '% is available to every company; it has no plan setting.', v_feature.name using errcode = '55000';
  end if;

  select to_jsonb(o) into v_before from public.forge_tenant_entitlement_overrides o where organization_id = p_org and feature_id = p_feature;
  v_keeps_setting := coalesce((v_before->>'tenant_can_configure') is not null, false);

  if p_mode = 'inherit' and not v_keeps_setting then
    delete from public.forge_tenant_entitlement_overrides where organization_id = p_org and feature_id = p_feature;
  else
    insert into public.forge_tenant_entitlement_overrides (organization_id, feature_id, enabled, config, reason)
    values (p_org, p_feature, case p_mode when 'on' then true when 'off' then false end, '{}'::jsonb, v_reason)
    on conflict (organization_id, feature_id) do update set enabled = excluded.enabled, reason = excluded.reason;
  end if;

  -- Same action name the Creator Console writes, so both show up together in history.
  perform public.forge_plan_log(p_actor, p_org, 'tenant.entitlement_override_updated', 'tenant_entitlement', p_org::text || ':' || p_feature::text,
    v_before, jsonb_build_object('feature_key', v_feature.feature_key, 'mode', p_mode), v_reason);
  return jsonb_build_object('feature_id', p_feature, 'mode', p_mode);
end;
$$;

create or replace function public.forge_tenant_set_limit(p_actor uuid, p_org uuid, p_key text, p_value integer, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_reason text;
  v_sub uuid;
  v_before jsonb;
  v_after jsonb;
begin
  perform public.forge_plan_staff(p_actor);
  v_reason := public.forge_plan_reason(p_reason);
  if p_key not in ('users', 'locations') then
    raise exception 'Unknown limit.' using errcode = '22023';
  end if;
  if p_value is not null and (p_value < 0 or p_value > 100000) then
    raise exception 'A limit is a whole number from 0 (unlimited) to 100,000.' using errcode = '22023';
  end if;
  v_sub := public.forge_plan_subscription(p_org);
  if v_sub is null then
    raise exception 'This company has no subscription yet. Choose a plan first.' using errcode = '55000';
  end if;
  select usage_limits into v_before from public.forge_subscriptions where id = v_sub for update;
  v_after := case when p_value is null then coalesce(v_before, '{}'::jsonb) - p_key else coalesce(v_before, '{}'::jsonb) || jsonb_build_object(p_key, p_value) end;
  update public.forge_subscriptions set usage_limits = v_after, updated_at = now() where id = v_sub;

  perform public.forge_plan_log(p_actor, p_org, 'subscription.limit_override', 'subscription', v_sub::text,
    jsonb_build_object('usage_limits', v_before), jsonb_build_object('usage_limits', v_after), v_reason);
  return jsonb_build_object('subscription_id', v_sub, 'usage_limits', v_after);
end;
$$;

do $$
declare
  f text;
begin
  foreach f in array array[
    'forge_plan_staff(uuid)', 'forge_plan_reason(text)', 'forge_plan_subscription(uuid)',
    'forge_plan_log(uuid, uuid, text, text, text, jsonb, jsonb, text)', 'forge_tenant_set_plan(uuid, uuid, uuid, text)',
    'forge_tenant_set_billing(uuid, uuid, text, date, text)', 'forge_tenant_set_feature(uuid, uuid, uuid, text, text)',
    'forge_tenant_set_limit(uuid, uuid, text, integer, text)'
  ] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end;
$$;
