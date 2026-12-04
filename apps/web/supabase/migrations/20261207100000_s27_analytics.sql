-- Port slice 27: Analytics (1.0's Safety Intelligence Center and Performance Report).
--
-- Analytics has no tables of its own, as in 1.0: every number is computed on request from the modules' records.
-- Unlike 1.0, each module is read through its own scoped loader with the viewer's own permission for that module,
-- so a count never includes a record the viewer couldn't open (1.0 showed company-wide numbers to anyone with
-- Industrial access). analytics.view only opens the pages.

-- ---------------------------------------------------------------------------
-- Feature and menu
-- ---------------------------------------------------------------------------

insert into public.forge_feature_registry
  (feature_key, name, description, category, feature_type, platform_state, tenant_configurable, location_configurable, user_configurable, requires_entitlement, is_sensitive, sort_order)
values
  ('analytics', 'Analytics', 'Safety Intelligence Center and Performance Report: safety score, trends, drill-downs, department and employee scores, TRIR and DART, with CSV and Excel exports.', 'Analytics', 'module', 'enabled', true, false, false, true, false, 215)
on conflict (feature_key) do update
set name = excluded.name, description = excluded.description, category = excluded.category, platform_state = excluded.platform_state, updated_at = now();

insert into public.forge_plan_entitlements (plan_id, feature_id, enabled)
select p.id, f.id, true
from public.forge_plans p
cross join public.forge_feature_registry f
where p.plan_key in ('internal-demo', 'enterprise') and f.feature_key = 'analytics'
on conflict (plan_id, feature_id) do update set enabled = excluded.enabled;

insert into public.forge_experience_elements
  (element_key, feature_id, element_type, name, default_label, default_description, route, component_key, category, sort_order, platform_enabled, protection_level, tenant_edit_mode, location_edit_mode, user_edit_mode, can_hide, can_rename, can_reorder, can_duplicate, can_delete, settings)
select 'nav.analytics', f.id, 'menu', 'Analytics', 'Analytics', 'Safety score, trends and drill-downs, and the Performance Report.', '/analytics', 'analytics', 'System Tools', 258, true,
  'configurable', 'presentation', 'presentation', 'preference', true, true, true, false, false,
  '{"route_live": true, "required_permission": "analytics.view"}'::jsonb
from public.forge_feature_registry f
where f.feature_key = 'analytics'
on conflict (element_key) do update
set feature_id = excluded.feature_id, route = excluded.route, category = excluded.category,
    default_description = excluded.default_description,
    settings = coalesce(public.forge_experience_elements.settings, '{}'::jsonb) || excluded.settings,
    updated_at = now();

-- ---------------------------------------------------------------------------
-- Permission. Not scopable: the modules' own permissions decide which records are counted.
-- ---------------------------------------------------------------------------

insert into public.forge_permission_registry
  (permission_key, feature_key, name, description, permission_group, action, tenant_assignable, tenant_can_scope, default_scope, is_sensitive, requires_confirmation, audit_use, danger_level, sort_order)
values
  ('analytics.view', 'analytics', 'View Analytics', 'Open the Safety Intelligence Center and Performance Report, and export them. Each number counts only the records the person can see in that module.', 'Analytics', 'view', true, false, 'organization', false, false, false, 'normal', 10)
on conflict (permission_key) do update
set feature_key = excluded.feature_key, name = excluded.name, description = excluded.description, permission_group = excluded.permission_group,
    action = excluded.action, tenant_can_scope = excluded.tenant_can_scope, default_scope = excluded.default_scope,
    is_sensitive = excluded.is_sensitive, danger_level = excluded.danger_level, sort_order = excluded.sort_order, updated_at = now();

insert into public.forge_role_template_permissions (template_id, permission_id, allowed, scope)
select rt.id, p.id, true, 'organization'
from (values ('supervisor'), ('safety-manager'), ('company-admin'), ('read-only')) as v(template_key)
join public.forge_role_templates rt on rt.template_key = v.template_key
join public.forge_permission_registry p on p.permission_key = 'analytics.view'
on conflict (template_id, permission_id) do update set allowed = true, scope = excluded.scope;

insert into public.forge_tenant_role_permissions (role_id, permission_id, allowed, scope)
select r.id, p.id, true, 'organization'
from (values ('supervisor'), ('location-administrator'), ('company-administrator'), ('company-owner'), ('read-only')) as v(role_key)
join public.forge_tenant_roles r on r.role_key = v.role_key
join public.forge_permission_registry p on p.permission_key = 'analytics.view'
on conflict (role_id, permission_id) do update set allowed = true, scope = excluded.scope;
